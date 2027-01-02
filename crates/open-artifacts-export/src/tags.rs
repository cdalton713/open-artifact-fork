//! The structure tree of a tagged PDF: which heading, paragraph, list item,
//! link or figure each piece of marked content belongs to.
//!
//! Elements are made as pages are added, in the order of the block numbers
//! (document order), and written once the last page is in.

use std::collections::BTreeMap;

/// What a block of a page is.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Role {
    #[default]
    Paragraph,
    /// A heading of level 1–6.
    Heading(u8),
    List,
    Figure,
    /// Drawn, but not part of the document (hidden from assistive technology).
    Artifact,
}

/// How the items of a list are marked, as PDF names it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Numbering {
    None,
    Disc,
    Circle,
    Square,
    Decimal,
    UpperRoman,
    LowerRoman,
    UpperAlpha,
    LowerAlpha,
}

impl Numbering {
    /// Every kind, in the order the page numbers them.
    pub const ALL: [Numbering; 9] = [
        Numbering::None,
        Numbering::Disc,
        Numbering::Circle,
        Numbering::Square,
        Numbering::Decimal,
        Numbering::UpperRoman,
        Numbering::LowerRoman,
        Numbering::UpperAlpha,
        Numbering::LowerAlpha,
    ];

    fn attributes(self) -> String {
        format!(" /A << /O /List /ListNumbering /{self:?} >>")
    }
}

/// The blocks of a page by number.
pub(crate) type Blocks<'a> = BTreeMap<u32, &'a Block>;

/// A block of the document as one page shows it.
#[derive(Clone, Debug, Default)]
pub struct Block {
    /// Number through the document; blocks read in this order.
    pub id: u32,
    pub role: Role,
    /// The block, and list item, a figure or a nested list sits in.
    pub parent: Option<(u32, Option<u32>)>,
    /// The link a figure is part of.
    pub link: Option<u32>,
    /// A figure's alternate text (empty for none).
    pub alt: String,
    /// A figure's box on this page: x, y, width, height, pt from the top left.
    pub bbox: Option<[f64; 4]>,
    /// A figure among the text of a table cell, which is where reading stops for it.
    pub inline: bool,
    /// How a list marks its items, when that is known.
    pub numbering: Option<Numbering>,
}

#[derive(Debug)]
pub(crate) enum Kid {
    Element(usize),
    Content { page: u32, mcid: usize },
    Object { page: u32, object: u32 },
}

#[derive(Debug)]
pub(crate) struct Element {
    pub object: u32,
    pub tag: String,
    /// `None` for a child of the document element.
    pub parent: Option<usize>,
    /// Page object the element starts on.
    pub page: Option<u32>,
    pub attributes: String,
    /// Kids with the key they are read by.
    pub kids: Vec<(u32, Kid)>,
}

#[derive(Debug)]
pub(crate) enum Owner {
    /// The elements of a page's marked content, by MCID.
    Page(Vec<usize>),
    /// The element an annotation belongs to.
    Annotation(usize),
}

#[derive(Default)]
pub(crate) struct Tags {
    pub elements: Vec<Element>,
    /// Children of the document element by block number; links with no content come last.
    pub top: BTreeMap<(u32, u32), usize>,
    pub parents: Vec<Owner>,
    blocks: BTreeMap<u32, usize>,
    items: BTreeMap<(u32, u32), usize>,
    /// The marker of a list item, by the item's body.
    labels: BTreeMap<usize, usize>,
    /// The link element inside an element, by (element or none, link).
    links: BTreeMap<(Option<usize>, u32), usize>,
    first_link: BTreeMap<u32, usize>,
    /// Levels of the headings the current one is nested under.
    headings: Vec<u8>,
}

impl Tags {
    fn element(&mut self, object: u32, tag: &str, parent: Option<usize>) -> usize {
        self.elements.push(Element { object, tag: tag.to_string(), parent, page: None, attributes: String::new(), kids: Vec::new() });
        self.elements.len() - 1
    }

    fn child(&mut self, alloc: &mut dyn FnMut() -> u32, tag: &str, parent: usize, key: u32) -> usize {
        let index = self.element(alloc(), tag, Some(parent));
        self.elements[parent].kids.push((key, Kid::Element(index)));
        index
    }

    /// The element of a block. Heading levels are closed up so that none is skipped; a list
    /// inside another's item goes into that item.
    fn block(&mut self, alloc: &mut dyn FnMut() -> u32, blocks: &Blocks, block: &Block) -> usize {
        if let Some(&index) = self.blocks.get(&block.id) {
            return index;
        }
        let tag = match block.role {
            Role::Heading(level) => {
                while self.headings.last().is_some_and(|&above| above >= level) {
                    self.headings.pop();
                }
                self.headings.push(level);
                format!("H{}", self.headings.len().min(6))
            }
            Role::List => "L".to_string(),
            _ => "P".to_string(),
        };
        // A list is numbered after the one around it, which also keeps this from going round.
        let around = block.parent.filter(|&(id, _)| block.role == Role::List && id < block.id);
        let around = around.and_then(|(id, item)| blocks.get(&id).filter(|outer| outer.role == Role::List).map(|outer| (*outer, item)));
        let index = match around {
            Some((outer, item)) => {
                let body = self.container(alloc, blocks, outer, item);
                self.child(alloc, &tag, body, block.id)
            }
            None => {
                let index = self.element(alloc(), &tag, None);
                self.top.insert((block.id, 0), index);
                index
            }
        };
        if let Some(numbering) = block.numbering {
            self.elements[index].attributes = numbering.attributes();
        }
        self.blocks.insert(block.id, index);
        index
    }

    /// Where the content of a block (and list item) goes.
    pub fn container(&mut self, alloc: &mut dyn FnMut() -> u32, blocks: &Blocks, block: &Block, item: Option<u32>) -> usize {
        let index = self.block(alloc, blocks, block);
        if block.role != Role::List {
            return index;
        }
        let item = item.unwrap_or(0);
        if let Some(&body) = self.items.get(&(block.id, item)) {
            return body;
        }
        let entry = self.child(alloc, "LI", index, item + 1);
        let body = self.child(alloc, "LBody", entry, 1);
        self.items.insert((block.id, item), body);
        body
    }

    /// Where the marker of a list item goes; the block itself when it is no list.
    pub fn label(&mut self, alloc: &mut dyn FnMut() -> u32, blocks: &Blocks, block: &Block, item: Option<u32>) -> usize {
        let body = self.container(alloc, blocks, block, item);
        if let Some(&label) = self.labels.get(&body) {
            return label;
        }
        let Some(entry) = self.elements[body].parent.filter(|_| block.role == Role::List) else { return body };
        let label = self.child(alloc, "Lbl", entry, 0);
        self.labels.insert(body, label);
        label
    }

    /// The element of `link` inside `parent` (the document element for `None`); `at` places a new one.
    pub fn link(&mut self, alloc: &mut dyn FnMut() -> u32, parent: Option<usize>, link: u32, at: (u32, u32)) -> usize {
        if let Some(&index) = self.links.get(&(parent, link)) {
            return index;
        }
        let index = match parent {
            Some(parent) => self.child(alloc, "Link", parent, at.1),
            None => {
                let index = self.element(alloc(), "Link", None);
                self.top.insert(at, index);
                index
            }
        };
        self.links.insert((parent, link), index);
        self.first_link.entry(link).or_insert(index);
        index
    }

    /// The element an annotation of `link` belongs to: the first made for it, else a new one at the end.
    pub fn link_for_annotation(&mut self, alloc: &mut dyn FnMut() -> u32, link: u32) -> usize {
        match self.first_link.get(&link) {
            Some(&index) => index,
            None => self.link(alloc, None, link, (u32::MAX, link)),
        }
    }

    /// The element of a figure.
    pub fn figure(&mut self, alloc: &mut dyn FnMut() -> u32, block: &Block, parent: Option<usize>) -> usize {
        if let Some(&index) = self.blocks.get(&block.id) {
            return index;
        }
        let parent = match block.link {
            Some(link) => Some(self.link(alloc, parent, link, (block.id, if parent.is_some() { block.id } else { 0 }))),
            None => parent,
        };
        let index = match parent {
            Some(parent) => self.child(alloc, "Figure", parent, block.id),
            None => {
                let index = self.element(alloc(), "Figure", None);
                self.top.insert((block.id, 0), index);
                index
            }
        };
        self.blocks.insert(block.id, index);
        index
    }

    pub fn put(&mut self, element: usize, key: u32, kid: Kid) {
        let page = match kid {
            Kid::Content { page, .. } | Kid::Object { page, .. } => Some(page),
            Kid::Element(_) => None,
        };
        // Elements around this one start on the same page.
        let mut at = Some(element);
        while let Some(index) = at {
            if self.elements[index].page.is_some() {
                break;
            }
            self.elements[index].page = page;
            at = self.elements[index].parent;
        }
        self.elements[element].kids.push((key, kid));
    }
}
