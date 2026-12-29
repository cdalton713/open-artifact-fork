/**
 * A rendered document measured for a tagged PDF: its words, links and pictures, each with the
 * block of the document it belongs to (heading, paragraph, list item, figure), in reading order
 * through shadow roots and slots. Coordinates are client px of an unscrolled frame.
 */

import { formulaBox, styledTurn, visibleBox, type DrawnBox } from './drawn-box.ts';
import { itemNumber, listMarker, listNumbering, markerWord, type DrawnMarker } from './list-marker.ts';
import { hasRoom, wordsOfText } from './measure.ts';
import type { PdfBlockRole, TaggedBlock } from './pdf-text.ts';
import { fillTables, type MeasuredTable, type TableCell } from './table-text.ts';
import { hasRightToLeft, isWebLink, turnedWordOn, turnOf, wordOn, type LinkArea, type TextTags, type Turn, type Word } from './text-layer.ts';

export interface TaggedDocument {
  words: Word[];
  blocks: TaggedBlock[];
  links: LinkArea[];
  /** The numbers the next document starts from. */
  nextBlock: number;
  nextLink: number;
}

/** What a picture says to those who do not see it. */
export interface PictureReading {
  /** Its description; empty when it has none. */
  alt: string;
  /** Which parts of it are read on their own, after the description. */
  reads?: (part: Element) => boolean;
}

/** Where a click on an element goes: an address, or a page of the PDF (0 is the first). */
export interface LinkReading {
  href?: string;
  page?: number;
  title?: string;
}

/** A line of text that is an item of a list. */
export interface DrawnItem {
  /** The first line of the list, which stands for the list. */
  list: Element;
  marker: Element;
  /** The marker's style, as a `list-style-type`. */
  style: string;
}

export interface TaggedOptions {
  /** The first block and link numbers, so the documents of one PDF do not share any. */
  firstBlock: number;
  firstLink: number;
  /** The alternate text of an image nothing names (outside a link). */
  unnamedImage: string;
  /** The element drawn on the page, for one that is not alone in its frame: coordinates start at its corner. */
  page?: Element;
  /** Writes out the marker of each list item, and tags a list inside a list as one. */
  listMarkers?: boolean;
  /** Read superscripts and subscripts from inline styles as well as tags, keeping the source spacing. */
  inlineScripts?: boolean;
  /** Puts a blank in empty table cells, and what the pictures of a cell show among its words. */
  tables?: boolean;
  /** The text of an element that is a formula. */
  formula?: (element: Element) => string | undefined;
  /** What the document knows of an element that is a picture: null for decoration, undefined to go by its markup. */
  picture?: (element: Element) => PictureReading | null | undefined;
  /** What the document knows of an element that is a link: null for none, undefined to go by its markup. */
  link?: (element: Element) => LinkReading | null | undefined;
  /** The list item a line of text is, for one whose marker is drawn as text in it. */
  drawnItem?: (line: Element) => DrawnItem | undefined;
}

const NO_TEXT = /^(script|style|template|noscript|textarea|title|iframe)$/i;
const HEADING_TAG = /^h([1-6])$/;
const NAME_LIMIT = 2000;
const ALT_LIMIT = 1000;
/** A PDF viewer nests lists no deeper in what it reads out. */
const LIST_DEPTH = 8;
/** How much the pictures in a page's tables may add to its text. */
const CELL_PICTURE_TEXT = 50_000;

interface OpenList {
  element: Element;
  item?: Element;
  /** The style of its markers, where they are drawn as text. */
  style?: string;
  /** The list around it, where nested lists are kept apart. */
  outer?: OpenList;
  depth: number;
}

/** Where the walk is: what encloses the node at hand. */
interface Scope {
  heading?: { element: Element; level: number };
  list?: OpenList;
  cell?: TableCell;
  table?: MeasuredTable;
  /** The nearest element laid out as a box of its own. */
  container: Element;
  link?: number;
  /** Inside something hidden from assistive technology, or drawn as one picture. */
  artifact: boolean;
  hidden: boolean;
  /** Inside a picture, which parts of it are read on their own. */
  reads?: (part: Element) => boolean;
  /** The marker drawn in the line around. */
  marker?: Element;
  inMarker?: boolean;
  shift?: 'sup' | 'sub';
}

const roleOf = (element: Element): string => (element.getAttribute('role') ?? '').trim().split(/\s+/)[0]!.toLowerCase();

function headingLevel(element: Element): number | undefined {
  const tag = HEADING_TAG.exec(element.localName)?.[1];
  if (!tag && roleOf(element) !== 'heading') return undefined;
  const level = parseInt(element.getAttribute('aria-level') ?? '', 10);
  return Math.min(6, Math.max(1, level || Number(tag ?? 2)));
}

/** The child nodes as laid out: a shadow root in place of the children, what is assigned in place of a slot. */
function composedChildren(element: Element): Node[] {
  if (element.shadowRoot) return Array.from(element.shadowRoot.childNodes);
  if (element.localName === 'slot') {
    const assigned = (element as HTMLSlotElement).assignedNodes();
    if (assigned.length) return assigned;
  }
  return Array.from(element.childNodes);
}

/** The name of a picture: its labels, its alt text, its title, in that order. */
function pictureName(element: Element): string {
  const root = element.getRootNode() as Document | ShadowRoot;
  const labelled = (element.getAttribute('aria-labelledby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => root.getElementById(id)?.textContent?.trim() ?? '')
    .filter(Boolean)
    .join(' ')
    .slice(0, NAME_LIMIT);
  const image = element.localName === 'img';
  const names = [
    labelled,
    // An image the renderer labelled itself has no name of its own.
    image && element.hasAttribute('data-dc-no-alt') ? '' : element.getAttribute('aria-label'),
    image ? element.getAttribute('alt') : Array.from(element.children).find((child) => child.localName === 'title')?.textContent,
    element.getAttribute('title'),
  ];
  return (names.map((name) => name?.trim() ?? '').find(Boolean) ?? '').slice(0, ALT_LIMIT);
}

/** A description cut to what a PDF takes, at the end of a word when one ends close by. */
export function shortenedAlt(alt: string): string {
  const text = alt.replace(/\s+/g, ' ').trim();
  if (text.length <= ALT_LIMIT) return text;
  const cut = text.slice(0, ALT_LIMIT - 1).replace(/[\ud800-\udbff]$/, '');
  const whole = /\s/.test(text[cut.length]!) ? cut : cut.replace(/\s\S{0,40}$/, '');
  return `${whole.trimEnd()}\u2026`;
}

const boxOf = ({ left, right, top, bottom }: DrawnBox): DrawnBox => ({ left, right, top, bottom });

/** Whether a computed color lets nothing be seen. */
const isTransparent = (color: string): boolean => /^rgba\(.*,\s*0\)$|\/\s*0\)$/.test(color);

/** The marker drawn before an item of a list, as its style has it; undefined for none. */
function drawnMarkerOf(item: Element, pen: CanvasRenderingContext2D | null): DrawnMarker | undefined {
  const view = item.ownerDocument.defaultView!;
  const style = view.getComputedStyle(item);
  if (style.display !== 'list-item' || style.listStyleType === 'none' || roleOf(item) === 'none') return undefined;
  const look = view.getComputedStyle(item, '::marker');
  if (isTransparent(look.color)) return undefined;
  const list = item.parentElement!;
  const items = Array.from(list.children).filter((child) => child.localName === 'li');
  const own = (name: string, element: Element): number | undefined => (element.hasAttribute(name) ? parseInt(element.getAttribute(name)!, 10) || 0 : undefined);
  const number = itemNumber(items.map((other) => own('value', other)), items.indexOf(item), { start: own('start', list), reversed: list.hasAttribute('reversed') });
  const text = listMarker(style.listStyleType, number, look.fontFamily);
  if (!text) return undefined;
  const size = parseFloat(look.fontSize) || 16;
  if (pen) pen.font = `${look.fontWeight} ${size}px ${look.fontFamily}`;
  return { text, size, width: pen?.measureText(`${text} `).width || (size * (text.length + 1)) / 2, rightToLeft: style.direction === 'rtl' };
}

export function measureTagged(body: Element, options: TaggedOptions): TaggedDocument {
  const doc = body.ownerDocument;
  const view = doc.defaultView!;
  const range = doc.createRange();
  const words: Word[] = [];
  let hardBreak = false;
  let spaceBefore = false;
  const blocks: TaggedBlock[] = [];
  const links: LinkArea[] = [];
  const { page } = options;
  const { left: originX, top: originY, width: pageWidth, height: pageHeight } = page?.getBoundingClientRect() ?? { left: 0, top: 0, width: 0, height: 0 };
  let nextBlock = options.firstBlock;
  let nextLink = options.firstLink;
  /** The block text last went into: the same source going on extends it. */
  let open: { key: Element; block: TaggedBlock } | null = null;
  let artifact: TaggedBlock | undefined;
  const placed = <T extends { left: number; right: number; top: number; bottom: number }>(box: T): T => ({ ...box, left: box.left - originX, right: box.right - originX, top: box.top - originY, bottom: box.bottom - originY });
  /** The last figure or nested list inside each block: the text after it is read after it. */
  const inner = new Map<number, number>();
  /** The block of each list, where nested lists are kept apart. */
  const lists = new Map<Element, TaggedBlock>();
  const tables: MeasuredTable[] = [];
  let cellPictureText = 0;
  /** `starts`: where each item's words start. `turns`: which way each box's text reads, for the characters too few to tell by. */
  const [items, starts, turns] = [new Map<number, Map<Element, number>>(), new Map<Element, number>(), new Map<Element, Turn | undefined>()];

  const add = (role: PdfBlockRole, more: Partial<TaggedBlock> = {}): TaggedBlock => {
    const block: TaggedBlock = { id: nextBlock++, role, ...more };
    blocks.push(block);
    return block;
  };

  const itemIn = (block: number, item: Element): number => {
    let places = items.get(block);
    if (!places) items.set(block, (places = new Map()));
    let place = places.get(item);
    if (place === undefined) places.set(item, (place = places.size));
    return place;
  };

  const listBlock = ({ element, outer, style }: OpenList): TaggedBlock => {
    const known = lists.get(element);
    if (known) return known;
    const around = outer?.item && listBlock(outer);
    const numbering = options.listMarkers ? listNumbering(style ?? view.getComputedStyle(element).listStyleType) : undefined;
    const block = add('L', { ...(around ? { parent: { block: around.id, item: itemIn(around.id, outer!.item!) } } : {}), ...(numbering ? { numbering } : {}) });
    if (around) inner.set(around.id, block.id);
    if (options.listMarkers) lists.set(element, block);
    return block;
  };

  /** The block (and list item) the content of this scope goes into. */
  const blockFor = (scope: Scope): { block: number; item?: number } => {
    // Decoration does not break the paragraph around it.
    if (scope.artifact) return { block: (artifact ??= add('Artifact')).id };
    const list = !scope.heading && scope.list?.item ? scope.list : undefined;
    const key = scope.heading?.element ?? list?.element ?? scope.container;
    if (open?.key !== key) {
      open = { key, block: list ? listBlock(list) : add(scope.heading ? (`H${scope.heading.level}` as PdfBlockRole) : 'P') };
    }
    return list ? { block: open.block.id, item: itemIn(open.block.id, list.item!) } : { block: open.block.id };
  };

  const tagsFor = (scope: Scope): TextTags => {
    const place = blockFor(scope);
    const after = inner.get(place.block);
    return { ...place, ...(after === undefined ? {} : { after }), ...(scope.link === undefined ? {} : { link: scope.link }), ...(scope.inMarker ? { label: true } : {}) };
  };

  const turnFor = (node: Text, value: string, scope: Scope, size: number): Turn | undefined => {
    if ([...value].length > 1) {
      const turn = turnIn(node, range, size);
      if (!turns.has(scope.container) || turn) turns.set(scope.container, turn);
      return turn;
    }
    // One character has no first and last to go by.
    if (!turns.has(scope.container)) turns.set(scope.container, styledTurn(node.parentElement ?? scope.container));
    return hasRightToLeft(value) ? undefined : turns.get(scope.container);
  };

  /** Notes that the next word may be the first of its list item. */
  const startItem = (scope: Scope, tags: TextTags): void => {
    const item = scope.list?.item;
    if (options.listMarkers && item && tags.item !== undefined && !starts.has(item)) starts.set(item, words.length);
  };

  const text = (node: Text, scope: Scope, style: CSSStyleDeclaration): void => {
    const value = node.nodeValue ?? '';
    if (options.inlineScripts && /^\s/.test(value)) spaceBefore = true;
    const trimmed = value.trim();
    if (!trimmed) return;
    const size = parseFloat(style.fontSize) || 16;
    const turn = turnFor(node, trimmed, scope, size);
    let found = wordsOfText(node, range, { size, upper: style.textTransform === 'uppercase' }, 'extent', turn !== undefined);
    if (!found.length) return;
    if (turn) found = found.map((word) => ({ ...word, size: Math.min(size, word.right - word.left), turn }));
    const tags = tagsFor(scope);
    startItem(scope, tags);
    if (scope.inMarker) found = found.map((word) => ({ ...word, text: `${word.text} ` }));
    for (const word of found) {
      const next: Word = { ...placed(word), ...tags };
      if (scope.shift) next.shift = scope.shift;
      if (hardBreak) next.breakBefore = true;
      const previous = words.at(-1);
      if (options.inlineScripts && previous && (scope.shift || previous.shift)) {
        next.joinsPrevious = !spaceBefore && !previous.space && !hardBreak;
      }
      words.push(next);
      hardBreak = false;
      spaceBefore = false;
    }
  };

  const formula = (element: Element, said: string, scope: Scope, style: CSSStyleDeclaration): void => {
    const box = formulaBox(element);
    if (!box) return;
    const size = parseFloat(style.fontSize) || 16;
    const turn = styledTurn(element);
    const { left, right, top, bottom, x, y } = placed({ ...box, x: box.x - originX, y: box.y - originY });
    const tags = tagsFor(scope);
    startItem(scope, tags);
    words.push(turn ? turnedWordOn(x, { text: said, top, bottom, size, turn, ...tags }) : wordOn(y + size / 4, { text: said, left, right, size, ...tags }));
  };

  const picture = (element: Element, scope: Scope, reading: PictureReading | undefined): void => {
    const image = element.localName === 'img';
    const role = roleOf(element);
    if (!reading && ((image && element.getAttribute('alt') === '') || role === 'presentation' || role === 'none')) return;
    const rect = element.getBoundingClientRect();
    const seen = page ? visibleBox(element, page) : hasRoom(rect) ? rect : undefined;
    if (!seen) return;
    const box = placed(boxOf(seen));
    const name = reading ? shortenedAlt(reading.alt) : pictureName(element);
    if (scope.cell && scope.table) {
      const left = Math.max(0, box.left);
      const right = Math.min(pageWidth, box.right);
      const top = Math.max(0, box.top);
      const bottom = Math.min(pageHeight, box.bottom);
      if (name && right > left && bottom > top && (cellPictureText += name.length) <= CELL_PICTURE_TEXT) {
        scope.cell.pictures.push({ text: name, tags: tagsFor(scope), at: words.length, left, right, top, bottom });
        return;
      }
      scope.table.figures = true;
    }
    const alt = name || (reading || (image && scope.link === undefined) ? options.unnamedImage : '');
    // A picture inside a paragraph, heading or list item belongs to it rather than breaking it.
    const inside = open && (open.key === scope.heading?.element || open.key === scope.container || (scope.list?.item !== undefined && open.key === scope.list.element));
    const parent = inside || scope.heading || scope.list?.item || scope.cell ? blockFor(scope) : undefined;
    if (!parent) open = null;
    const figure = add('Figure', {
      box: { x: box.left, y: box.top, w: box.right - box.left, h: box.bottom - box.top },
      ...(alt ? { alt } : {}),
      ...(parent ? { parent } : {}),
      ...(scope.link === undefined ? {} : { link: scope.link }),
      ...(scope.cell ? { inline: true } : {}),
    });
    if (parent) inner.set(parent.block, figure.id);
  };

  /** Takes note of a link, and answers its number. */
  const linkTo = (element: Element, { href = '', page: to, title }: LinkReading): number => {
    const id = nextLink++;
    for (const rect of Array.from(element.getClientRects())) {
      if (rect.width > 0 && rect.height > 0) links.push({ id, href, ...(to === undefined ? {} : { page: to }), x: rect.left - originX, y: rect.top - originY, w: rect.width, h: rect.height, ...(title ? { title } : {}) });
    }
    return id;
  };

  const linkOf = (element: Element): LinkReading | null => {
    const known = options.link?.(element);
    if (known !== undefined) return known;
    const href = element.localName === 'a' ? (element.getAttribute('href') ?? '') : '';
    return isWebLink(href) ? { href, title: (element.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, ALT_LIMIT) } : null;
  };

  /** Opens the list or list item an element is. */
  const enterList = (element: Element, next: Scope): void => {
    const role = roleOf(element);
    const { list } = next;
    if (/^(ul|ol|menu)$/.test(element.localName) || role === 'list') {
      const depth = (list?.depth ?? 0) + 1;
      if (!list || (options.listMarkers && depth <= LIST_DEPTH)) next.list = { element, depth, ...(list ? { outer: list } : {}) };
      else next.list = { ...list, item: options.listMarkers ? list.item : undefined };
    } else if (list && (element.localName === 'li' || role === 'listitem')) next.list = { ...list, item: element };
  };

  const enter = (element: Element, scope: Scope): void => {
    if (NO_TEXT.test(element.localName)) return;
    const style = view.getComputedStyle(element);
    if (style.display === 'none' || style.opacity === '0') return;
    const next: Scope = { ...scope, hidden: style.visibility === 'hidden' };
    const inline = (style.display === 'inline' || style.display === 'contents') && !(element.localName === 'text' && element.namespaceURI === 'http://www.w3.org/2000/svg');
    if (!inline) next.container = element;
    if (scope.reads?.(element)) {
      next.artifact = false;
      delete next.reads;
    }
    if (element === next.marker) next.inMarker = true;
    if (element.localName === 'br' && !next.hidden) hardBreak = true;
    const tag = element.localName;
    if (options.inlineScripts && !inline && !style.display.startsWith('ruby')) delete next.shift;
    else if (tag === 'sup' || tag === 'sub') next.shift = tag;
    else if (options.inlineScripts && style.verticalAlign === 'super') next.shift = 'sup';
    else if (options.inlineScripts && style.verticalAlign === 'sub') next.shift = 'sub';
    const link = next.hidden ? null : linkOf(element);
    if (link) next.link = linkTo(element, link);
    if (element.getAttribute('aria-hidden') === 'true' && !next.inMarker) next.artifact = true;
    else if (!next.artifact) {
      const reading = options.picture?.(element);
      if (reading === null) next.artifact = true;
      else if (reading || element.localName === 'img' || roleOf(element) === 'img') {
        if (!next.hidden) picture(element, next, reading);
        next.artifact = true;
        if (reading?.reads) next.reads = reading.reads;
      }
      const level = headingLevel(element);
      if (level !== undefined) next.heading = { element, level };
      enterList(element, next);
      const line = options.drawnItem?.(element);
      if (line) {
        next.marker = line.marker;
        next.list = { element: line.list, item: element, style: line.style, depth: (next.list?.depth ?? 0) + 1, ...(next.list ? { outer: next.list } : {}) };
      }
    }
    const said = next.hidden ? undefined : options.formula?.(element);
    if (said !== undefined) {
      // A formula in a line of text is part of its paragraph.
      if (!style.display.startsWith('block')) next.container = scope.container;
      return said ? formula(element, said, next, style) : undefined;
    }
    if (options.tables && !next.artifact) {
      if (element.localName === 'table') tables.push((next.table = { cells: [], figures: false }));
      else if (next.table && (element.localName === 'td' || element.localName === 'th')) return enterCell(element, next, style);
    }
    enterChildren(element, next, style);
  };

  const enterChildren = (element: Element, scope: Scope, style: CSSStyleDeclaration): void => {
    for (const child of composedChildren(element)) {
      if (child.nodeType === 1) enter(child as Element, scope);
      else if (child.nodeType === 3 && !scope.hidden) text(child as Text, scope, style);
    }
  };

  const enterCell = (element: Element, scope: Scope, style: CSSStyleDeclaration): void => {
    const { rowIndex } = element.parentElement as HTMLTableRowElement;
    const cell: TableCell = { ...placed(boxOf(element.getBoundingClientRect())), row: rowIndex, size: parseFloat(style.fontSize), from: words.length, to: words.length, pictures: [] };
    scope.table!.cells.push(cell);
    enterChildren(element, { ...scope, cell }, style);
    cell.to = words.length;
    if (cell.from === cell.to && !cell.pictures.length && !scope.hidden) cell.blank = blockFor(scope);
  };

  /** The words with the markers of the items they start. */
  const marked = (all: readonly Word[]): Word[] => {
    if (!starts.size) return [...all];
    const markers = new Map<Word, Word>();
    const pen = doc.createElement('canvas').getContext('2d');
    for (const [item, at] of starts) {
      const marker = drawnMarkerOf(item, pen);
      const word = marker && markerWord(marker, words, at);
      if (word) markers.set(words[at]!, word);
    }
    return all.flatMap((word) => (markers.has(word) ? [markers.get(word)!, word] : [word]));
  };

  enter(body, { container: body, artifact: false, hidden: false });
  return { words: marked(tables.length ? fillTables(words, tables, { width: pageWidth, height: pageHeight }) : words), blocks, links, nextBlock, nextLink };
}

/**
 * Whether a text node reads up or down the page, by the ends of its first line: a narrow column of level lines is
 * taller than it is wide too, and a turned word of two letters of `size` is wider than it is tall.
 */
export function turnIn(node: Text, range: Range, size = 0): Turn | undefined {
  const value = node.nodeValue ?? '';
  const between = (from: number, to: number): Range => {
    range.setStart(node, from);
    range.setEnd(node, to);
    return range;
  };
  const linesTo = (to: number): number => Array.from(between(start, to).getClientRects()).filter(hasRoom).length;
  const start = value.length - value.trimStart().length;
  const end = value.trimEnd().length;
  const line = Array.from(between(start, end).getClientRects()).find(hasRoom);
  if (!line || (line.height <= line.width && line.width >= 2 * size)) return undefined;

  let lineEnd = end;
  if (linesTo(end) > 1) {
    let past = end;
    lineEnd = start;
    while (past - lineEnd > 1) {
      const middle = (past + lineEnd) >> 1;
      if (linesTo(middle) > 1) past = middle;
      else lineEnd = middle;
    }
  }
  let first: DOMRect | undefined;
  for (let at = start; at < lineEnd && !first; ) {
    const length = value.codePointAt(at)! > 0xffff ? 2 : 1;
    const rect = between(at, at + length).getBoundingClientRect();
    if (hasRoom(rect)) first = rect;
    at += length;
  }
  let last: DOMRect | undefined;
  for (let at = lineEnd; at > start && !last; ) {
    const length = at - 2 >= start && value.codePointAt(at - 2)! > 0xffff ? 2 : 1;
    const rect = between(at - length, at).getBoundingClientRect();
    if (hasRoom(rect)) last = rect;
    at -= length;
  }
  return first && last && turnOf(value, first, last);
}
