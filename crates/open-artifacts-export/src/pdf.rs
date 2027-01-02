//! A PDF writer for picture exports (Design artboards, slides, notes pages).
//!
//! Every page is one JPEG picture filling the page. Over it may lie an
//! invisible text layer (text render mode 3) so the words can be selected,
//! searched and copied, drawn in an embedded glyphless TrueType font (see
//! [`crate::font`]): every character maps to one empty glyph, and a
//! `ToUnicode` map carries the real characters. Each run is stretched (`Tz`)
//! to the width it was measured at, so selections line up with the picture.
//! Links become link annotations, and pages may carry an outline entry.
//! A page that says which blocks its content belongs to is tagged: its
//! content is marked and joined into a structure tree (see [`crate::tags`]).
//!
//! Pages are written as they are added, so a picture is held once: the
//! document's own bytes. Coordinates are in points with the origin at the
//! top left of the page (as measured in the DOM); the writer flips them.
//! Streams other than the pictures are deflated.

use std::collections::BTreeMap;
use std::fmt::Write as _;

use crate::deflate;
use crate::font;
use crate::tags::{Block, Blocks, Kid, Owner, Role, Tags};

/// Name of the text layer's font.
const FONT_NAME: &str = "OAGlyphless";
/// Deflate level of content streams, maps and the font.
const LEVEL: u8 = 6;
/// The binary comment after the header: marks the file as binary.
const BINARY: [u8; 6] = [0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a];

/// Which way a run of text reads.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Turn {
    #[default]
    Level,
    /// Bottom to top.
    Up,
    /// Top to bottom.
    Down,
}

/// A run of invisible text: one line of words as rendered.
#[derive(Clone, Debug, Default)]
pub struct TextRun {
    pub text: String,
    /// Left edge (of turned text, where its baseline starts), pt from the page's left.
    pub x: f64,
    /// Baseline, pt from the page's top.
    pub baseline: f64,
    /// Font size, pt.
    pub size: f64,
    /// Rendered length along the reading direction, pt (the run is stretched to it).
    pub width: f64,
    pub turn: Turn,
    /// The block (and list item, and link) the run belongs to, on a tagged page.
    pub block: Option<u32>,
    pub item: Option<u32>,
    pub link: Option<u32>,
    /// The figure or nested list the run follows inside its block (0 for none).
    pub after: u32,
    /// The run is the marker of its list item.
    pub label: bool,
}

/// A clickable area that opens a web address, or a page of the document.
#[derive(Clone, Debug, Default)]
pub struct Link {
    pub uri: String,
    /// The page to go to (0 is the first), in place of an address.
    pub page: Option<usize>,
    /// Top-left corner and size, pt from the page's top left.
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    /// The link of the document this is an area of, on a tagged page.
    pub id: Option<u32>,
    /// What the link says (empty for its address).
    pub title: String,
}

/// One page: a JPEG, the page size in points, and what lies over it.
pub struct Page<'a> {
    pub jpeg: &'a [u8],
    /// Pixel size of the JPEG.
    pub pixel_width: u32,
    pub pixel_height: u32,
    /// Page size in points (1/72 inch).
    pub width: f64,
    pub height: f64,
    pub text: Vec<TextRun>,
    pub links: Vec<Link>,
    /// Title of the page's entry in the document outline.
    pub bookmark: Option<String>,
    /// The blocks the page shows; `None` leaves the page untagged.
    pub blocks: Option<Vec<Block>>,
}

/// A number as JavaScript prints `Math.round(value * 100) / 100`.
pub fn num(value: f64) -> String {
    if !value.is_finite() {
        return "0".into();
    }
    let hundredths = (value * 100.0 + 0.5).floor();
    if hundredths == 0.0 {
        return "0".into();
    }
    let negative = hundredths < 0.0;
    let all = hundredths.abs() as u64;
    let (whole, frac) = (all / 100, all % 100);
    let mut out = String::new();
    if negative {
        out.push('-');
    }
    let _ = write!(out, "{whole}");
    if frac != 0 {
        if frac % 10 == 0 {
            let _ = write!(out, ".{}", frac / 10);
        } else {
            let _ = write!(out, ".{frac:02}");
        }
    }
    out
}

/// A PDF text string: UTF-16BE with a byte order mark, as hex.
pub fn text_string(text: &str) -> String {
    let mut hex = String::from("<FEFF");
    for unit in text.encode_utf16() {
        let _ = write!(hex, "{unit:04X}");
    }
    hex.push('>');
    hex
}

/// An ASCII PDF string literal (URIs): `\`, `(` and `)` escaped, anything
/// outside printable ASCII dropped.
pub fn ascii_string(text: &str) -> String {
    let mut out = String::from("(");
    for c in text.chars() {
        match c {
            '\\' | '(' | ')' => {
                out.push('\\');
                out.push(c);
            }
            ' '..='~' => out.push(c),
            _ => {}
        }
    }
    out.push(')');
    out
}

/// `(D:YYYYMMDDHHmmSSZ)` of a time in milliseconds since 1970 (UTC).
pub fn date_string(ms: f64) -> String {
    let seconds = (ms / 1000.0).floor() as i64;
    let days = seconds.div_euclid(86_400);
    let rest = seconds.rem_euclid(86_400);
    // Civil date from days since 1970-01-01 (H. Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + if month <= 2 { 1 } else { 0 };
    format!("(D:{year:04}{month:02}{day:02}{:02}{:02}{:02}Z)", rest / 3600, rest / 60 % 60, rest % 60)
}

/// True for the addresses a link annotation may open.
fn linkable(uri: &str) -> bool {
    let lower: String = uri.chars().take(7).collect::<String>().to_ascii_lowercase();
    lower.starts_with("http:") || lower.starts_with("https:") || lower.starts_with("mailto:")
}

/// A link to a page, written once every page is known.
struct Jump {
    object: u32,
    page: usize,
    /// The annotation up to and after its destination.
    front: String,
    back: String,
}

/// A PDF being written.
pub struct Pdf {
    out: Vec<u8>,
    /// Byte offset of each object (index = id - 1), `None` until written.
    offsets: Vec<Option<usize>>,
    catalog: u32,
    pages_id: u32,
    info: u32,
    pages: Vec<u32>,
    bookmarks: Vec<(String, u32)>,
    jumps: Vec<Jump>,
    /// CID of each character of the text layer (CID n is the n-th character seen).
    cids: BTreeMap<char, u16>,
    characters: Vec<char>,
    /// The Type 0 font, once a page has text.
    font: Option<u32>,
    /// The structure tree, once a page is tagged.
    tags: Option<Tags>,
    language: Option<String>,
}

/// A run ready to be written.
struct Laid<'a> {
    run: &'a TextRun,
    operators: String,
}

impl Default for Pdf {
    fn default() -> Self {
        Pdf::new()
    }
}

impl Pdf {
    pub fn new() -> Pdf {
        let mut pdf = Pdf {
            out: Vec::new(),
            offsets: Vec::new(),
            catalog: 0,
            pages_id: 0,
            info: 0,
            pages: Vec::new(),
            bookmarks: Vec::new(),
            jumps: Vec::new(),
            cids: BTreeMap::new(),
            characters: Vec::new(),
            font: None,
            tags: None,
            language: None,
        };
        pdf.out.extend_from_slice(b"%PDF-1.7\n");
        pdf.out.extend_from_slice(&BINARY);
        pdf.catalog = pdf.alloc();
        pdf.pages_id = pdf.alloc();
        pdf.info = pdf.alloc();
        pdf
    }

    /// The language of the document's text, a BCP 47 tag.
    pub fn set_language(&mut self, language: &str) {
        self.language = Some(language.to_string()).filter(|tag| !tag.is_empty());
    }

    /// Pages added so far.
    pub fn page_count(&self) -> usize {
        self.pages.len()
    }

    fn alloc(&mut self) -> u32 {
        self.offsets.push(None);
        self.offsets.len() as u32
    }

    fn begin(&mut self, id: u32) {
        self.offsets[id as usize - 1] = Some(self.out.len());
        self.out.extend_from_slice(format!("{id} 0 obj\n").as_bytes());
    }

    fn end(&mut self) {
        self.out.extend_from_slice(b"\nendobj\n");
    }

    fn object(&mut self, id: u32, body: &str) {
        self.begin(id);
        self.out.extend_from_slice(body.as_bytes());
        self.end();
    }

    /// A stream object; `deflate` packs the data with `FlateDecode`.
    fn stream(&mut self, id: u32, dict: &str, data: &[u8], deflate: bool) {
        let packed;
        let (filter, body) = if deflate {
            packed = deflate::zlib(data, LEVEL);
            ("/Filter /FlateDecode ", packed.as_slice())
        } else {
            ("", data)
        };
        self.begin(id);
        let space = if dict.is_empty() { "" } else { " " };
        self.out.extend_from_slice(format!("<< {dict}{space}{filter}/Length {} >>\nstream\n", body.len()).as_bytes());
        self.out.extend_from_slice(body);
        self.out.extend_from_slice(b"\nendstream");
        self.end();
    }

    /// The CID of a character, assigning the next one on first sight;
    /// `None` for control characters (and past 65,535 characters).
    fn cid(&mut self, c: char) -> Option<u16> {
        if (c as u32) < 0x20 {
            return None;
        }
        if let Some(&cid) = self.cids.get(&c) {
            return Some(cid);
        }
        if self.characters.len() >= 0xfffe {
            return None;
        }
        self.characters.push(c);
        let cid = self.characters.len() as u16;
        self.cids.insert(c, cid);
        Some(cid)
    }

    /// The text operators of a page's runs. Turned lines that sit side by side start a step
    /// apart, so that a reader does not join them across into level lines.
    fn lay<'a>(&mut self, runs: &'a [TextRun], height: f64) -> Vec<Laid<'a>> {
        let mut laid = Vec::new();
        // The turned run just written: its direction, x, start (PDF y) and glyph width.
        let mut before: Option<(Turn, f64, f64, f64)> = None;
        for run in runs {
            // A no-break space stands for an empty table cell.
            let blank = run.text.chars().all(|c| c.is_whitespace() && c != '\u{a0}');
            if blank || !(run.size > 0.0) || !(run.width > 0.0) {
                continue;
            }
            let mut natural = 0.0;
            let mut hex = String::new();
            let mut characters = 0usize;
            for c in run.text.chars() {
                let Some(cid) = self.cid(c) else { continue };
                natural += f64::from(font::advance(c)) / 1000.0;
                characters += 1;
                let _ = write!(hex, "{cid:04x}");
            }
            if hex.is_empty() || natural <= 0.0 {
                continue;
            }
            let mut y = height - run.baseline;
            let mut length = run.width;
            let matrix = match run.turn {
                Turn::Level => {
                    before = None;
                    "1 0 0 1"
                }
                Turn::Up | Turn::Down => {
                    let glyph = run.width / characters as f64;
                    let forward = if run.turn == Turn::Up { 1.0 } else { -1.0 };
                    if let Some((turn, x, start, width)) = before {
                        let wider = glyph.max(width);
                        if turn == run.turn && x - run.x > run.size / 2.0 && (y - start).abs() < 0.55 * wider {
                            let lead = 0.75 * wider - forward * (y - start);
                            y -= forward * lead;
                            length += lead;
                        }
                    }
                    before = Some((run.turn, run.x, y, glyph));
                    if run.turn == Turn::Up {
                        "0 1 -1 0"
                    } else {
                        "0 -1 1 0"
                    }
                }
            };
            let scale = (100.0 * length / (natural * run.size)).clamp(1.0, 2000.0);
            let operators = format!("\n/F1 {} Tf {} Tz {matrix} {} {} Tm <{hex}> Tj", num(run.size), num(scale), num(run.x), num(y));
            laid.push(Laid { run, operators });
        }
        laid
    }

    /// Marks a tagged page's figures and runs, and returns its content after the picture,
    /// with the element of each piece of marked content.
    fn mark(&mut self, page_id: u32, blocks: &[Block], laid: &[Laid], height: f64) -> (String, Vec<usize>) {
        let tags = self.tags.get_or_insert_with(Tags::default);
        let offsets = &mut self.offsets;
        let mut alloc = || {
            offsets.push(None);
            offsets.len() as u32
        };
        let by_id: Blocks = blocks.iter().map(|block| (block.id, block)).collect();
        let mut marked: Vec<usize> = Vec::new();
        let mut ops = String::new();
        // Heading levels close up in reading order, so headings come before what else makes one.
        for block in blocks.iter().filter(|block| matches!(block.role, Role::Heading(_))) {
            tags.container(&mut alloc, &by_id, block, None);
        }
        for block in blocks {
            let (Role::Figure, Some([x, y, width, box_height])) = (block.role, block.bbox) else { continue };
            let parent = block.parent.and_then(|(id, item)| by_id.get(&id).map(|around| tags.container(&mut alloc, &by_id, around, item)));
            let element = tags.figure(&mut alloc, block, parent);
            let bottom = height - y - box_height;
            if tags.elements[element].attributes.is_empty() {
                let alt = if block.alt.is_empty() { String::new() } else { format!(" /Alt {}", text_string(&block.alt)) };
                tags.elements[element].attributes =
                    format!("{alt} /A << /O /Layout /BBox [{} {} {} {}] /Placement /Block >>", num(x), num(bottom), num(x + width), num(bottom + box_height));
            }
            let mcid = marked.len();
            marked.push(element);
            tags.put(element, block.id, Kid::Content { page: page_id, mcid });
            let _ = write!(ops, "\n/Figure <</MCID {mcid}>> BDC");
            if block.alt.is_empty() || block.inline {
                let _ = write!(ops, "\n{} {} {} {} re n", num(x), num(bottom), num(width), num(box_height));
            } else {
                // An image mask whose one sample paints nothing: it gives assistive technology a place to find.
                let side = 3f64.min(width / 2.0).min(box_height / 2.0);
                let _ = write!(
                    ops,
                    "\nq {s} 0 0 {s} {} {} cm BI /W 1 /H 1 /IM true /F /AHx ID 80> EI Q",
                    num(x + (width - side) / 2.0),
                    num(bottom + (box_height - side) / 2.0),
                    s = num(side)
                );
            }
            ops.push_str("\nEMC");
        }
        if laid.is_empty() {
            return (ops, marked);
        }
        ops.push_str("\nBT 3 Tr");
        // The element the open sequence belongs to (`Some(None)` for an artifact).
        let mut open: Option<(Option<usize>, u32)> = None;
        for Laid { run, operators } in laid {
            let element = run.block.and_then(|id| by_id.get(&id)).filter(|block| block.role != Role::Artifact).map(|block| {
                if run.label {
                    return tags.label(&mut alloc, &by_id, block, run.item);
                }
                let container = tags.container(&mut alloc, &by_id, block, run.item);
                match run.link {
                    Some(link) => tags.link(&mut alloc, Some(container), link, (block.id, run.after)),
                    None => container,
                }
            });
            if open != Some((element, run.after)) {
                if open.is_some() {
                    ops.push_str("\nEMC");
                }
                open = Some((element, run.after));
                match element {
                    Some(element) => {
                        let mcid = marked.len();
                        marked.push(element);
                        tags.put(element, run.after, Kid::Content { page: page_id, mcid });
                        let _ = write!(ops, "\n/{} <</MCID {mcid}>> BDC", tags.elements[element].tag);
                    }
                    None => ops.push_str("\n/Artifact BMC"),
                }
            }
            ops.push_str(operators);
        }
        ops.push_str("\nEMC\nET");
        (ops, marked)
    }

    /// Writes a page (its picture, links, text layer and the page itself).
    pub fn add_page(&mut self, page: &Page) {
        let page_id = self.alloc();
        let image_id = self.alloc();
        let content_id = self.alloc();
        self.pages.push(page_id);
        let width = num(page.width);
        let height_value = (page.height * 100.0 + 0.5).floor() / 100.0;
        let height = num(page.height);

        let laid = self.lay(&page.text, height_value);
        let has_text = !laid.is_empty();
        let picture = format!("q {width} 0 0 {height} 0 0 cm /Im0 Do Q");
        let mut struct_parents = String::new();
        let ops = match &page.blocks {
            Some(blocks) => {
                let (marks, marked) = self.mark(page_id, blocks, &laid, height_value);
                let tags = self.tags.as_mut().expect("marking a page makes the tree");
                struct_parents = format!(" /StructParents {} /Tabs /S", tags.parents.len());
                tags.parents.push(Owner::Page(marked));
                format!("/Artifact BMC\n{picture}\nEMC{marks}")
            }
            None if has_text => format!("{picture}\nBT 3 Tr{}\nET", laid.iter().map(|run| run.operators.as_str()).collect::<String>()),
            None => picture,
        };

        let mut annots = Vec::new();
        for link in &page.links {
            if link.page.is_none() && !linkable(&link.uri) {
                continue;
            }
            let id = self.alloc();
            let mut described = String::new();
            if page.blocks.is_some() {
                let tags = self.tags.as_mut().expect("marking a page makes the tree");
                let offsets = &mut self.offsets;
                let mut alloc = || {
                    offsets.push(None);
                    offsets.len() as u32
                };
                let element = tags.link_for_annotation(&mut alloc, link.id.unwrap_or(u32::MAX - id));
                let title = if link.title.is_empty() { &link.uri } else { &link.title };
                described = format!(" /StructParent {}", tags.parents.len());
                if !title.is_empty() {
                    let _ = write!(described, " /Contents {}", text_string(title));
                }
                tags.parents.push(Owner::Annotation(element));
                tags.put(element, u32::MAX, Kid::Object { page: page_id, object: id });
            }
            let front = format!(
                "<< /Type /Annot /Subtype /Link /Rect [{} {} {} {}] /Border [0 0 0] /F 4",
                num(link.x),
                num(height_value - link.y - link.height),
                num(link.x + link.width),
                num(height_value - link.y)
            );
            let back = format!("{described} >>");
            match link.page {
                Some(page) => self.jumps.push(Jump { object: id, page, front, back }),
                None => self.object(id, &format!("{front} /A << /Type /Action /S /URI /URI {} >>{back}", ascii_string(&link.uri))),
            }
            annots.push(id);
        }

        self.stream(
            image_id,
            &format!(
                "/Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode",
                page.pixel_width, page.pixel_height
            ),
            page.jpeg,
            false,
        );
        self.stream(content_id, "", ops.as_bytes(), true);

        let font = if has_text {
            let id = match self.font {
                Some(id) => id,
                None => {
                    let id = self.alloc();
                    self.font = Some(id);
                    id
                }
            };
            format!(" /Font << /F1 {id} 0 R >>")
        } else {
            String::new()
        };
        let annots = if annots.is_empty() {
            String::new()
        } else {
            format!(" /Annots [{}]", annots.iter().map(|id| format!("{id} 0 R")).collect::<Vec<_>>().join(" "))
        };
        let body = format!(
            "<< /Type /Page /Parent {} 0 R /MediaBox [0 0 {width} {height}] /Resources << /XObject << /Im0 {image_id} 0 R >>{font} >> /Contents {content_id} 0 R{annots}{struct_parents} >>",
            self.pages_id
        );
        self.object(page_id, &body);
        if let Some(title) = page.bookmark.as_ref().filter(|t| !t.is_empty()) {
            self.bookmarks.push((title.clone(), page_id));
        }
    }

    /// The structure tree's objects; returns its root.
    fn write_tags(&mut self, tags: Tags) -> u32 {
        let root = self.alloc();
        let parent_tree = self.alloc();
        let document = self.alloc();
        let reference = |id: u32| format!("{id} 0 R");
        let element_ref = |index: usize| reference(tags.elements[index].object);
        self.object(
            root,
            &format!(
                "<< /Type /StructTreeRoot /K [{document} 0 R] /ParentTree {parent_tree} 0 R /ParentTreeNextKey {} >>",
                tags.parents.len()
            ),
        );
        let numbers = tags
            .parents
            .iter()
            .enumerate()
            .map(|(key, owner)| match owner {
                Owner::Page(marked) => format!("{key} [{}]", marked.iter().map(|&index| element_ref(index)).collect::<Vec<_>>().join(" ")),
                Owner::Annotation(index) => format!("{key} {}", element_ref(*index)),
            })
            .collect::<Vec<_>>()
            .join(" ");
        self.object(parent_tree, &format!("<< /Nums [{numbers}] >>"));
        let top = tags.top.values().map(|&index| element_ref(index)).collect::<Vec<_>>().join(" ");
        self.object(document, &format!("<< /Type /StructElem /S /Document /P {root} 0 R /K [{top}] >>"));
        for element in &tags.elements {
            let parent = element.parent.map_or_else(|| reference(document), element_ref);
            let mut kids: Vec<&(u32, Kid)> = element.kids.iter().collect();
            kids.sort_by_key(|(key, _)| *key);
            let kids = kids
                .iter()
                .map(|(_, kid)| match *kid {
                    Kid::Element(index) => element_ref(index),
                    Kid::Content { page, mcid } if Some(page) == element.page => mcid.to_string(),
                    Kid::Content { page, mcid } => format!("<< /Type /MCR /Pg {page} 0 R /MCID {mcid} >>"),
                    Kid::Object { page, object } => format!("<< /Type /OBJR /Pg {page} 0 R /Obj {object} 0 R >>"),
                })
                .collect::<Vec<_>>()
                .join(" ");
            let page = element.page.map_or_else(String::new, |page| format!(" /Pg {page} 0 R"));
            self.object(
                element.object,
                &format!("<< /Type /StructElem /S /{} /P {parent}{page}{} /K [{kids}] >>", element.tag, element.attributes),
            );
        }
        root
    }

    /// The text layer's font objects.
    fn write_font(&mut self, font_id: u32) {
        let cid_font = self.alloc();
        let descriptor = self.alloc();
        let file = self.alloc();
        let map = self.alloc();
        let unicode = self.alloc();
        let narrow = font::NARROW;
        self.object(
            font_id,
            &format!("<< /Type /Font /Subtype /Type0 /BaseFont /{FONT_NAME} /Encoding /Identity-H /DescendantFonts [{cid_font} 0 R] /ToUnicode {unicode} 0 R >>"),
        );
        let widths = self.characters.iter().map(|&c| font::advance(c).to_string()).collect::<Vec<_>>().join(" ");
        self.object(
            cid_font,
            &format!(
                "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /{FONT_NAME} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor {descriptor} 0 R /DW {narrow} /W [1 [{widths}]] /CIDToGIDMap {map} 0 R >>"
            ),
        );
        self.object(
            descriptor,
            &format!("<< /Type /FontDescriptor /FontName /{FONT_NAME} /Flags 4 /FontBBox [0 -207 1000 718] /ItalicAngle 0 /Ascent 718 /Descent -207 /CapHeight 718 /StemV 80 /FontFile2 {file} 0 R >>"),
        );
        let glyphless = font::glyphless();
        self.stream(file, &format!("/Length1 {}", glyphless.len()), &glyphless, true);
        // Every CID but 0 draws glyph 1 (blank).
        let count = self.characters.len();
        let mut gids = vec![0u8; (count + 1) * 2];
        for cid in 1..=count {
            gids[cid * 2 + 1] = 1;
        }
        self.stream(map, "", &gids, true);
        let mut cmap = String::from(
            "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange",
        );
        for (start, chunk) in self.characters.chunks(100).enumerate() {
            let _ = write!(cmap, "\n{} beginbfchar", chunk.len());
            for (i, &c) in chunk.iter().enumerate() {
                let cid = start * 100 + i + 1;
                let _ = write!(cmap, "\n<{cid:04X}> <");
                let mut units = [0u16; 2];
                for unit in c.encode_utf16(&mut units) {
                    let _ = write!(cmap, "{unit:04X}");
                }
                cmap.push('>');
            }
            cmap.push_str("\nendbfchar");
        }
        cmap.push_str("\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend");
        self.stream(unicode, "", cmap.as_bytes(), true);
    }

    /// The document's bytes. `title` names it; `date_ms` is its creation time.
    pub fn finish(mut self, title: Option<&str>, date_ms: f64) -> Vec<u8> {
        if let Some(font_id) = self.font {
            self.write_font(font_id);
        }
        for Jump { object, page, front, back } in std::mem::take(&mut self.jumps) {
            let target = self.pages.get(page).map_or_else(String::new, |id| format!(" /Dest [{id} 0 R /Fit]"));
            self.object(object, &format!("{front}{target}{back}"));
        }
        let kids = self.pages.iter().map(|id| format!("{id} 0 R")).collect::<Vec<_>>().join(" ");
        let body = format!("<< /Type /Pages /Kids [{kids}] /Count {} >>", self.pages.len());
        self.object(self.pages_id, &body);

        let mut outline = 0;
        if !self.bookmarks.is_empty() {
            outline = self.alloc();
            let n = self.bookmarks.len();
            let items: Vec<u32> = (0..n).map(|_| self.alloc()).collect();
            let marks = std::mem::take(&mut self.bookmarks);
            for (i, (title, page)) in marks.iter().enumerate() {
                let mut links = vec![format!("/Parent {outline} 0 R")];
                if i > 0 {
                    links.push(format!("/Prev {} 0 R", items[i - 1]));
                }
                if i + 1 < items.len() {
                    links.push(format!("/Next {} 0 R", items[i + 1]));
                }
                let body = format!("<< /Title {} {} /Dest [{page} 0 R /Fit] >>", text_string(title), links.join(" "));
                self.object(items[i], &body);
            }
            let body = format!("<< /Type /Outlines /First {} 0 R /Last {} 0 R /Count {} >>", items[0], items[items.len() - 1], items.len());
            self.object(outline, &body);
        }

        let tagged = match self.tags.take() {
            Some(tags) => format!(" /MarkInfo << /Marked true >> /StructTreeRoot {} 0 R", self.write_tags(tags)),
            None => String::new(),
        };
        let language = self.language.take().map_or_else(String::new, |tag| format!(" /Lang {}", ascii_string(&tag)));
        let title = title.filter(|t| !t.is_empty());
        let body = format!(
            "<< /Type /Catalog /Pages {} 0 R{}{}{tagged}{language} >>",
            self.pages_id,
            if outline != 0 { format!(" /Outlines {outline} 0 R /PageMode /UseOutlines") } else { String::new() },
            if title.is_some() { " /ViewerPreferences << /DisplayDocTitle true >>" } else { "" }
        );
        self.object(self.catalog, &body);
        let body = format!(
            "<< /Producer (Open Artifacts) /CreationDate {}{} >>",
            date_string(date_ms),
            title.map(|t| format!(" /Title {}", text_string(t))).unwrap_or_default()
        );
        self.object(self.info, &body);

        let count = self.offsets.len() + 1;
        let xref = self.out.len();
        let mut table = format!("xref\n0 {count}\n0000000000 65535 f \n");
        for offset in &self.offsets {
            let _ = write!(table, "{:010} 00000 n \n", offset.expect("every object is written"));
        }
        let _ = write!(table, "trailer\n<< /Size {count} /Root {} 0 R /Info {} 0 R >>\nstartxref\n{xref}\n%%EOF\n", self.catalog, self.info);
        self.out.extend_from_slice(table.as_bytes());
        self.out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tags::Numbering;

    fn latin1(bytes: &[u8]) -> String {
        bytes.iter().map(|&b| b as char).collect()
    }

    fn find(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
        haystack[from..].windows(needle.len()).position(|w| w == needle).map(|i| i + from)
    }

    /// A minimal reader: checks the xref table against the objects (byte
    /// offsets exact, every object a balanced dictionary, stream lengths
    /// right) and returns every object's text, streams inflated, by id.
    fn parse(bytes: &[u8]) -> BTreeMap<u32, String> {
        assert!(bytes.starts_with(b"%PDF-1.7\n"));
        assert!(bytes.ends_with(b"%%EOF\n"));
        let tail = latin1(&bytes[bytes.len() - 32..]);
        let start: usize = tail.rsplit("startxref\n").next().unwrap().trim_end_matches("\n%%EOF\n").parse().unwrap();
        let table = latin1(&bytes[start..]);
        assert!(table.starts_with("xref\n0 "));
        let mut lines = table.lines();
        lines.next();
        let count: usize = lines.next().unwrap()[2..].parse().unwrap();
        assert_eq!(lines.next().unwrap(), "0000000000 65535 f ");
        assert!(table.contains(&format!("/Size {count} ")));
        let mut objects = BTreeMap::new();
        for id in 1..count as u32 {
            let line = lines.next().unwrap();
            assert_eq!(line.len(), 19, "xref rows are 20 bytes with the newline");
            assert!(line.ends_with(" 00000 n "));
            let offset: usize = line[..10].parse().unwrap();
            let head = format!("{id} 0 obj\n");
            assert!(bytes[offset..].starts_with(head.as_bytes()), "object {id} at {offset}");
            let body_at = offset + head.len();
            let (dict, text) = match (find(bytes, b">>\nstream\n", body_at), find(bytes, b"\nendobj\n", body_at)) {
                (Some(dict_end), Some(end)) if dict_end < end => {
                    let dict = latin1(&bytes[body_at..dict_end + 2]);
                    let length: usize = dict.rsplit("/Length ").next().unwrap().split(' ').next().unwrap().parse().unwrap();
                    let data_at = dict_end + ">>\nstream\n".len();
                    assert!(bytes[data_at + length..].starts_with(b"\nendstream\nendobj\n"), "stream {id} length");
                    let data = &bytes[data_at..data_at + length];
                    let data = if dict.contains("/FlateDecode") { miniz_oxide::inflate::decompress_to_vec_zlib(data).unwrap() } else { data.to_vec() };
                    let text = format!("{dict}\n{}", latin1(&data));
                    (dict, text)
                }
                (_, Some(end)) => {
                    let text = latin1(&bytes[body_at..end]);
                    (text.clone(), text)
                }
                _ => panic!("object {id} has no end"),
            };
            assert!(dict.starts_with("<<") && dict.ends_with(">>"), "object {id} is a dictionary: {dict}");
            assert_eq!(dict.matches("<<").count(), dict.matches(">>").count(), "object {id} is balanced: {dict}");
            objects.insert(id, text);
        }
        assert!(lines.next().unwrap().starts_with("trailer"));
        objects
    }

    fn sample(text: Vec<TextRun>, links: Vec<Link>, bookmark: Option<&str>) -> Page<'static> {
        Page {
            jpeg: &[0xff, 0xd8, 0xff, 0xd9],
            pixel_width: 1920,
            pixel_height: 1080,
            width: 1440.0,
            height: 810.0,
            text,
            links,
            bookmark: bookmark.map(String::from),
            blocks: None,
        }
    }

    #[test]
    fn numbers_print_as_javascript_does() {
        assert_eq!(num(75.0), "75");
        assert_eq!(num(37.5), "37.5");
        assert_eq!(num(0.125), "0.13");
        assert_eq!(num(0.1), "0.1");
        assert_eq!(num(-3.25), "-3.25");
        assert_eq!(num(-0.001), "0");
        assert_eq!(num(1e-9), "0");
        assert_eq!(num(f64::NAN), "0");
        assert_eq!(num(1234.05), "1234.05");
    }

    #[test]
    fn strings_and_dates() {
        assert_eq!(text_string("Hi"), "<FEFF00480069>");
        assert_eq!(text_string("é"), "<FEFF00E9>");
        assert_eq!(text_string("😀"), "<FEFFD83DDE00>");
        assert_eq!(ascii_string("a(b)\\c é"), "(a\\(b\\)\\\\c )");
        assert_eq!(date_string(1_767_323_045_000.0), "(D:20260102030405Z)");
        assert_eq!(date_string(951_782_400_000.0), "(D:20000229000000Z)");
    }

    #[test]
    fn writes_pages_with_text_links_outline_and_an_exact_xref() {
        let mut pdf = Pdf::new();
        pdf.add_page(&sample(
            vec![
                TextRun { text: "Hello 世界".into(), x: 72.0, baseline: 100.0, size: 24.0, width: 140.0, ..Default::default() },
                TextRun { text: "   ".into(), x: 0.0, baseline: 0.0, size: 24.0, width: 10.0, ..Default::default() },
            ],
            vec![
                Link { uri: "https://example.com/a%20b".into(), x: 10.0, y: 10.0, width: 100.0, height: 20.0, ..Default::default() },
                Link { uri: "javascript:alert(1)".into(), x: 0.0, y: 0.0, width: 1.0, height: 1.0, ..Default::default() },
            ],
            Some("1. Intro"),
        ));
        pdf.add_page(&sample(vec![], vec![], None));
        assert_eq!(pdf.page_count(), 2);
        let bytes = pdf.finish(Some("Deck"), 1_767_323_045_000.0);
        let objects = parse(&bytes);
        let all = objects.values().cloned().collect::<Vec<_>>().join("\n");
        assert!(all.contains("/Type /Pages /Kids [4 0 R 9 0 R] /Count 2"), "{all}");
        assert!(all.contains("BT 3 Tr\n/F1 24 Tf"));
        // 6 narrow + 2 wide advances = 5 em at 24pt = 120pt; stretched to 140.
        assert!(all.contains("/F1 24 Tf 116.67 Tz 1 0 0 1 72 710 Tm <00010002000300030004000500060007> Tj"), "{all}");
        assert!(all.contains("/W [1 [500 500 500 500 500 1000 1000]]"));
        assert!(all.contains("<0007> <754C>"));
        assert!(all.contains("/ToUnicode"));
        assert!(all.contains("/Rect [10 780 110 800]"));
        assert!(all.contains("/URI (https://example.com/a%20b)"));
        assert!(!all.contains("javascript"));
        assert!(all.contains(&format!("/Title {} /Parent", text_string("1. Intro"))));
        assert!(all.contains("/Outlines"));
        assert!(all.contains("/CreationDate (D:20260102030405Z) /Title <FEFF004400650063006B>"));
        assert!(all.contains("/DisplayDocTitle true"));
        // The second page has no text: no font resource.
        let second = &objects[&9];
        assert!(!second.contains("/Font"), "{second}");
        assert!(objects[&4].contains("/Font << /F1 "));
    }

    #[test]
    fn writes_plain_picture_pages() {
        let mut pdf = Pdf::new();
        pdf.add_page(&Page { jpeg: &[1, 2, 3], pixel_width: 200, pixel_height: 100, width: 75.0, height: 37.5, text: vec![], links: vec![], bookmark: None, blocks: None });
        let bytes = pdf.finish(None, 0.0);
        let objects = parse(&bytes);
        let all = objects.values().cloned().collect::<Vec<_>>().join("\n");
        assert!(all.contains("/MediaBox [0 0 75 37.5]"));
        assert!(all.contains("/Width 200 /Height 100"));
        assert!(all.contains("q 75 0 0 37.5 0 0 cm /Im0 Do Q"));
        assert!(!all.contains("/Font"));
        assert!(!all.contains("/Outlines"));
        assert!(!all.contains("/Title"));
        assert_eq!(objects.len(), 6);
    }

    fn run(text: &str, block: u32) -> TextRun {
        TextRun { text: text.into(), x: 10.0, baseline: 20.0, size: 10.0, width: 40.0, block: Some(block), ..Default::default() }
    }

    fn block(id: u32, role: Role) -> Block {
        Block { id, role, ..Default::default() }
    }

    /// The dictionaries of every structure element of one type.
    fn elements<'a>(objects: &'a BTreeMap<u32, String>, tag: &str) -> Vec<(u32, &'a String)> {
        let wanted = format!("/Type /StructElem /S /{tag} ");
        objects.iter().filter(|(_, body)| body.contains(&wanted)).map(|(&id, body)| (id, body)).collect()
    }

    fn content(objects: &BTreeMap<u32, String>) -> String {
        objects.values().filter(|body| body.contains("/Im0 Do")).cloned().collect()
    }

    #[test]
    fn turned_runs_read_along_their_direction_and_neighbours_start_apart() {
        let column = |x: f64| TextRun { text: "abcd".into(), x, baseline: 30.0, size: 10.0, width: 20.0, turn: Turn::Down, ..Default::default() };
        let mut pdf = Pdf::new();
        let up = TextRun { text: "ab".into(), x: 40.0, baseline: 500.0, size: 10.0, width: 10.0, turn: Turn::Up, ..Default::default() };
        pdf.add_page(&sample(vec![up, column(200.0), column(180.0)], vec![], None));
        let all = content(&parse(&pdf.finish(None, 0.0)));
        assert!(all.contains("100 Tz 0 1 -1 0 40 310 Tm"), "{all}");
        assert!(all.contains("100 Tz 0 -1 1 0 200 780 Tm"), "{all}");
        // The second column starts three quarters of a 5 pt glyph earlier and ends where it did.
        assert!(all.contains("118.75 Tz 0 -1 1 0 180 783.75 Tm"), "{all}");
    }

    #[test]
    fn tags_headings_paragraphs_and_links() {
        let mut pdf = Pdf::new();
        let mut page = sample(
            vec![run("Title", 1), run("First", 2), run("Read", 3), TextRun { link: Some(7), ..run("more", 3) }, run("★", 4), run("Sub", 5), run("Third", 6)],
            vec![Link { uri: "https://x.test/".into(), x: 1.0, y: 1.0, width: 9.0, height: 9.0, id: Some(7), title: "more".into(), ..Default::default() }],
            None,
        );
        page.blocks = Some(vec![
            block(1, Role::Heading(1)),
            block(2, Role::Paragraph),
            block(3, Role::Paragraph),
            block(4, Role::Artifact),
            block(5, Role::Heading(3)),
            block(6, Role::Heading(3)),
        ]);
        pdf.add_page(&page);
        pdf.set_language("en");
        let objects = parse(&pdf.finish(None, 0.0));
        let all = objects.values().cloned().collect::<Vec<_>>().join("\n");
        assert!(all.contains("/MarkInfo << /Marked true >> /StructTreeRoot"));
        assert!(all.contains("/Lang (en)"));
        assert!(all.contains("/StructParents 0 /Tabs /S"));
        assert!(all.contains("/Artifact BMC\nq 1440 0 0 810 0 0 cm /Im0 Do Q\nEMC\nBT 3 Tr\n/H1 <</MCID 0>> BDC"), "{all}");
        let document = elements(&objects, "Document")[0].1;
        assert_eq!(document.matches(" 0 R").count() - 1, 5, "{document}");
        assert_eq!(elements(&objects, "H1").len(), 1);
        // h1, h3, h3 closes up to H1, H2, H2.
        assert_eq!(elements(&objects, "H2").len(), 2);
        assert_eq!(elements(&objects, "P").len(), 2);
        let (link_id, link) = elements(&objects, "Link")[0];
        assert!(link.contains("/Type /OBJR"), "{link}");
        assert!(elements(&objects, "P")[1].1.contains(&format!("{link_id} 0 R")));
        assert!(all.contains("/StructParent 1 /Contents <FEFF006D006F00720065>"), "{all}");
        assert!(all.contains(&format!("1 {link_id} 0 R]")), "{all}");
    }

    #[test]
    fn heading_levels_close_up_in_reading_order() {
        let mut pdf = Pdf::new();
        let mut page = sample(vec![run("One", 1), run("Two", 2), run("Three", 3), run("Four", 4)], vec![], None);
        page.blocks = Some(vec![
            block(1, Role::Heading(1)),
            block(2, Role::Heading(3)),
            block(3, Role::Heading(3)),
            block(4, Role::Heading(2)),
            // A picture in the second heading is made before any of the text.
            Block { id: 5, role: Role::Figure, parent: Some((2, None)), bbox: Some([0.0, 0.0, 10.0, 10.0]), ..Default::default() },
        ]);
        pdf.add_page(&page);
        let objects = parse(&pdf.finish(None, 0.0));
        assert_eq!(elements(&objects, "H1").len(), 1);
        assert_eq!(elements(&objects, "H2").len(), 3);
    }

    #[test]
    fn a_list_holds_items_and_a_block_over_two_pages_is_one_element() {
        let mut pdf = Pdf::new();
        for item in 0..2 {
            let mut page = sample(vec![TextRun { item: Some(item), ..run("entry", 1) }], vec![], None);
            page.blocks = Some(vec![block(1, Role::List)]);
            pdf.add_page(&page);
        }
        let objects = parse(&pdf.finish(None, 0.0));
        assert_eq!(elements(&objects, "L").len(), 1);
        assert_eq!(elements(&objects, "LI").len(), 2);
        assert_eq!(elements(&objects, "LBody").len(), 2);
    }

    /// The first number in `body` after `name`.
    fn number_after(body: &str, name: &str) -> u32 {
        let from = body.find(name).expect(name) + name.len();
        body[from..].split(|c: char| !c.is_ascii_digit()).find(|part| !part.is_empty()).expect(name).parse().expect(name)
    }

    #[test]
    fn a_list_names_its_markers_and_a_nested_one_sits_in_the_item() {
        let mut pdf = Pdf::new();
        let entry = |text: &str, block: u32, item: u32, after: u32, label: bool| TextRun { item: Some(item), after, label, ..run(text, block) };
        let mut page = sample(
            vec![
                entry("1. ", 1, 0, 0, true),
                entry("outer", 1, 0, 0, false),
                entry("a. ", 2, 0, 0, true),
                entry("inner", 2, 0, 0, false),
                entry("rest", 1, 0, 2, false),
            ],
            vec![],
            None,
        );
        page.blocks = Some(vec![
            Block { numbering: Some(Numbering::Decimal), ..block(1, Role::List) },
            Block { numbering: Some(Numbering::LowerAlpha), parent: Some((1, Some(0))), ..block(2, Role::List) },
        ]);
        pdf.add_page(&page);
        let objects = parse(&pdf.finish(None, 0.0));
        let lists = elements(&objects, "L");
        assert_eq!(lists.len(), 2);
        assert!(lists[0].1.contains("/A << /O /List /ListNumbering /Decimal >>"), "{}", lists[0].1);
        assert!(lists[1].1.contains("/A << /O /List /ListNumbering /LowerAlpha >>"), "{}", lists[1].1);
        assert_eq!(elements(&objects, "Document")[0].1.matches(" 0 R").count() - 1, 1);
        let bodies = elements(&objects, "LBody");
        assert_eq!(number_after(lists[1].1, "/P "), bodies[0].0);
        // The outer item reads: its words, the nested list, the words after it.
        assert!(bodies[0].1.contains(&format!("/K [1 {} 0 R 4]", lists[1].0)), "{}", bodies[0].1);
        let labels = elements(&objects, "Lbl");
        assert_eq!(labels.len(), 2);
        let entries = elements(&objects, "LI");
        assert!(entries[0].1.contains(&format!("/K [{} 0 R {} 0 R]", labels[0].0, bodies[0].0)), "{}", entries[0].1);
        assert!(content(&objects).contains("/Lbl <</MCID 0>> BDC"));
    }

    #[test]
    fn a_link_goes_to_a_page_of_the_document() {
        let mut pdf = Pdf::new();
        let jump = |page: usize| Link { page: Some(page), x: 1.0, y: 1.0, width: 9.0, height: 9.0, title: "Results".into(), id: Some(1), ..Default::default() };
        let mut first = sample(vec![], vec![jump(1), jump(7)], None);
        first.blocks = Some(vec![]);
        pdf.add_page(&first);
        pdf.add_page(&sample(vec![], vec![], None));
        let objects = parse(&pdf.finish(None, 0.0));
        let second = objects.iter().filter(|(_, body)| body.contains("/Type /Page ")).map(|(&id, _)| id).nth(1).expect("two pages");
        let links: Vec<&String> = objects.values().filter(|body| body.contains("/Subtype /Link")).collect();
        assert!(links[0].contains(&format!("/F 4 /Dest [{second} 0 R /Fit] /StructParent 1 /Contents {}", text_string("Results"))), "{}", links[0]);
        assert!(!links[0].contains("/URI"));
        assert!(!links[1].contains("/Dest"), "{}", links[1]);
    }

    #[test]
    fn no_break_spaces_are_written_and_plain_ones_are_not() {
        let mut pdf = Pdf::new();
        pdf.add_page(&sample(vec![run("\u{a0}\u{a0}", 1), run("  ", 1)], vec![], None));
        let all = content(&parse(&pdf.finish(None, 0.0)));
        assert_eq!(all.matches(" Tj").count(), 1, "{all}");
    }

    #[test]
    fn figures_carry_their_text_and_box() {
        let mut pdf = Pdf::new();
        let mut page = sample(vec![], vec![], None);
        let figure = |id, alt: &str| Block { id, role: Role::Figure, alt: alt.into(), bbox: Some([10.0, 20.0, 100.0, 50.0]), ..Default::default() };
        page.blocks = Some(vec![figure(1, "Logo"), figure(2, ""), Block { link: Some(3), ..figure(3, "Home") }, Block { inline: true, ..figure(4, "Flag") }]);
        pdf.add_page(&page);
        let objects = parse(&pdf.finish(None, 0.0));
        let figures = elements(&objects, "Figure");
        assert_eq!(figures.len(), 4);
        assert!(figures[0].1.contains(&format!("/Alt {} /A << /O /Layout /BBox [10 740 110 790] /Placement /Block >>", text_string("Logo"))), "{}", figures[0].1);
        assert!(!figures[1].1.contains("/Alt"));
        let all = content(&objects);
        assert!(all.contains("/Figure <</MCID 0>> BDC\nq 3 0 0 3 58.5 763.5 cm BI /W 1 /H 1 /IM true /F /AHx ID 80> EI Q\nEMC"), "{all}");
        assert!(all.contains("/Figure <</MCID 1>> BDC\n10 740 100 50 re n\nEMC"), "{all}");
        assert!(all.contains("/Figure <</MCID 3>> BDC\n10 740 100 50 re n\nEMC"), "{all}");
        assert!(figures[3].1.contains(&format!("/Alt {}", text_string("Flag"))), "{}", figures[3].1);
        let (link_id, _) = elements(&objects, "Link")[0];
        assert!(figures[2].1.contains(&format!("/P {link_id} 0 R")));
    }
}
