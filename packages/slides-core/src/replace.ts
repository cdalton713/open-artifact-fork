/**
 * Putting copied content where an element is ("Paste to replace"). When both
 * hold the same kind of content (words, a picture, an icon, a table) only
 * that content moves over; otherwise the copy takes the element's place and
 * the parts that belong to the place: layer, rotation, link, animation, name.
 */

import { toRgba } from './css/color.ts';
import type { CssProperty } from './css/properties.ts';
import { formatTransform, parseTransform, type Transform } from './css/values.ts';
import {
  allRuns,
  altIsFileName,
  cloneSelection,
  hasHeaderRow,
  isDecorative,
  isUndescribed,
  patchStyle,
  pxValue,
  resizeTable,
  rotationOf,
  setListKind,
  updateChildren,
  updateNodeAt,
  type Rect,
  type StylePatch,
} from './edit.ts';
import { cellPictures, withoutCellPictures } from './cell-pictures.ts';
import { nodeAt, slideElementIds, type NodePath } from './ids.ts';
import { TEXT_DEFAULTS } from './limits.ts';
import { itemKind, withItems } from './list-markers.ts';
import {
  isPinned,
  isTextual,
  isUnder,
  labelContent,
  type IconNode,
  type ImageNode,
  type ListItem,
  type ListNode,
  type Marks,
  type Run,
  type Slide,
  type SlideNode,
  type StyleMap,
  type TableCell,
  type TableNode,
  type TextBlock,
  type TextBoxNode,
  type TextDirection,
  type TextNode,
} from './model.ts';
import { buildTableSpanGrid, unmergeTableCell } from './table-spans.ts';
import { normalizeRuns, wordsLooksEqual } from './text.ts';

/* -------------------------------------------------------------------------- */
/* The same kind of content                                                    */
/* -------------------------------------------------------------------------- */

type ContentKind = 'words' | 'picture' | 'icon' | 'table';

function contentOf(node: SlideNode): ContentKind | null {
  if (isTextual(node)) return 'words';
  if (node.kind === 'image') return 'picture';
  return node.kind === 'icon' || node.kind === 'table' ? node.kind : null;
}

/** A picture frame that shows something: a picture or a clip. */
export function holdsMedia(node: ImageNode): boolean {
  return Boolean(node.src || node.video);
}

/**
 * The one element at `path` or inside it that holds the same kind of content
 * as `incoming` (a shape counts as its words). Null when there is none, or
 * more than one to choose from.
 */
export function contentPlace(slide: Slide, path: NodePath, incoming: SlideNode): NodePath | null {
  const kind = contentOf(incoming);
  if (!kind || (incoming.kind === 'image' && !holdsMedia(incoming))) return null;
  const found: NodePath[] = [];
  const visit = (node: SlideNode, at: NodePath): void => {
    if (contentOf(node.kind === 'shape' && node.label ? node.label : node) === kind) found.push(at);
    else if (node.kind === 'box') node.children.forEach((child, i) => visit(child, [...at, i]));
  };
  const root = nodeAt(slide, path);
  if (root) visit(root, path);
  return found.length === 1 ? found[0]! : null;
}

/** `node` with the content of `incoming`: its place, box and look stay. `dir` is the slide's text direction. */
export function withContentOf(node: SlideNode, incoming: SlideNode, dir: TextDirection = 'ltr'): SlideNode {
  if (node.kind === 'shape' && node.label && isTextual(incoming)) {
    const label = wordsInto(node.label, incoming, dir, true);
    return label.kind === 'textbox' ? node : labelContent(node, label);
  }
  if (isTextual(node) && isTextual(incoming)) return wordsInto(node, incoming, dir);
  if (node.kind === 'image' && incoming.kind === 'image') return pictureInto(node, incoming);
  if (node.kind === 'icon' && incoming.kind === 'icon') return withIcon(node, incoming.name, incoming.ariaLabel);
  if (node.kind === 'table' && incoming.kind === 'table') return cellsInto(node, incoming);
  return node;
}

/* Words -------------------------------------------------------------------- */

const isBlank = (run: Run): boolean => run.text.trim() === '';

/** The marks all written words share, without the ones that are part of the words themselves. */
function sharedStyle(runs: readonly Run[]): Marks {
  const styles = runs.filter((run) => !isBlank(run)).map(({ marks }): Marks => {
    const { href: _href, plainLink: _plain, sup: _sup, sub: _sub, math: _math, ...style } = marks ?? {};
    return style;
  });
  const shared: Marks = { ...styles[0] };
  for (const { look, ...style } of styles) {
    if (!wordsLooksEqual(look, shared.look)) delete shared.look;
    for (const key of Object.keys(shared) as (keyof Marks)[]) if (key !== 'look' && style[key] !== shared[key]) delete shared[key];
  }
  return shared;
}

/** Words put in the place of others: the style the old ones share, with their own emphasis, scripts, formulas and links. */
function wordsInPlaceOf(old: readonly Run[], incoming: readonly Run[]): Run[] {
  const shared = sharedStyle(old);
  return normalizeRuns(incoming.map((run) => {
    const { color: _color, look: _look, ...own } = run.marks ?? {};
    const marks: Marks = { ...shared, ...own };
    if (own.b) delete marks.regular;
    else if (own.regular) delete marks.b;
    return { text: run.text, marks };
  }));
}

/** A paragraph as a list of its lines, or a list as the other kind. */
function asList(block: TextBlock, tag: ListNode['tag'], dir?: TextDirection): ListNode {
  const list = setListKind(block, tag, dir);
  return list.kind === 'list' ? list : { kind: 'list', tag, style: list.style, items: [{ runs: list.runs }] };
}

/** Nested items with their kind of list written on each. */
const withKinds = (list: ListNode, items: readonly ListItem[]): ListItem[] =>
  items.map((item) => (item.level ? { ...item, tag: itemKind(list, item) } : item));

/** `list` with the lines and nesting of `from`, in its kinds of list. Its own markers keep their look, and a numbered one its first number. */
function linesInto(list: ListNode, from: ListNode, items: readonly ListItem[]): ListNode {
  const { levelTags: _tags, ...kept } = asList(list, from.tag);
  return withItems({
    ...kept,
    ...(list.levels ? { levels: list.levels } : {}),
    ...(list.levelMarkerKinds ? { levelMarkerKinds: list.levelMarkerKinds } : {}),
    ...(from.levelTags ? { levelTags: from.levelTags } : {}),
    items: withKinds(list, list.items),
  }, withKinds(from, items));
}

/** A heading's type written out, for words that go on in an element without the tag. */
function typeOf(node: TextNode): StyleMap {
  if (node.tag === 'p') return node.style;
  const { fontSize, fontWeight, lineHeight } = TEXT_DEFAULTS[node.tag];
  return { 'font-size': pxValue(fontSize), 'font-weight': String(fontWeight), 'line-height': String(lineHeight), ...node.style };
}

/** `node` without the settings that belong to the lines it had. */
function withoutLines(node: TextBlock | TextBoxNode, lang: string | undefined): TextBlock | TextBoxNode {
  const next = { ...node };
  delete next.lang;
  delete next.lineLooks;
  delete next.lineSpaces;
  if (next.kind !== 'textbox') delete next.starter;
  if (lang !== undefined) next.lang = lang;
  return next;
}

/**
 * The words of `incoming` in `old`. A copied list stays a list; other words
 * become paragraphs, or items when `old` is a list.
 */
function wordsInto(old: TextBlock | TextBoxNode, incoming: TextBlock | TextBoxNode, dir: TextDirection, oneBlock = false): TextBlock | TextBoxNode {
  const blocks: readonly TextBlock[] = incoming.kind === 'textbox' ? incoming.blocks : [incoming];
  const was = allRuns(old);
  const items = blocks
    .flatMap((block) => asList(block, block.kind === 'list' ? block.tag : 'ul').items)
    .map((item) => ({ ...item, runs: wordsInPlaceOf(was, item.runs) }));
  const list = blocks.find((block) => block.kind === 'list');
  const kept = withoutLines(old, incoming.lang ?? (blocks.length === 1 ? blocks[0]!.lang : undefined));

  if (kept.kind === 'list') return list ? linesInto(kept, list, items) : { ...kept, items };
  if (kept.kind === 'text') {
    if (list && blocks.length === 1) return linesInto(asList({ ...kept, style: typeOf(kept) }, list.tag, dir), list, items);
    if (!list || oneBlock) return { ...kept, runs: normalizeRuns(items.flatMap((item, i) => (i === 0 ? item.runs : [{ text: '\n' }, ...item.runs]))) };
    const { tag: _tag, runs: _runs, ...box } = kept;
    return { ...box, kind: 'textbox', style: typeOf(kept), blocks: boxBlocks(blocks, was) };
  }
  const paragraphs = kept.blocks.filter((block) => block.kind === 'text');
  const first = kept.blocks[0];
  if (!list && first?.kind === 'list' && paragraphs.length === 0) return { ...kept, blocks: [{ ...first, items }] };
  const lead = paragraphs[0];
  const alike = lead !== undefined && paragraphs.every((block) => block.tag === lead.tag && JSON.stringify(block.style) === JSON.stringify(lead.style));
  return { ...kept, blocks: boxBlocks(blocks, was, alike ? lead : undefined, kept.blocks.find((block) => block.kind === 'list')) };
}

/** Blocks for a text box whose words were `was`, with paragraphs like `lead` and markers like those of `rack`. */
function boxBlocks(blocks: readonly TextBlock[], was: readonly Run[], lead?: TextNode, rack?: ListNode): TextBlock[] {
  const { start: _start, reversed: _reversed, ...markers }: ListNode = rack ?? { kind: 'list', tag: 'ul', style: {}, items: [] };
  return blocks.map((block): TextBlock => {
    if (block.kind === 'text') return { kind: 'text', tag: lead?.tag ?? 'p', style: lead?.style ?? {}, runs: wordsInPlaceOf(was, block.runs) };
    const items = block.items.map((item) => ({ ...item, runs: wordsInPlaceOf(was, item.runs) }));
    return linesInto(markers, block, items);
  });
}

/* Pictures ----------------------------------------------------------------- */

/**
 * The picture or clip of `from` in the frame `old`. A copy that says what it
 * shows (or is marked as decoration) brings its description; one that only
 * names its file takes over the description already there.
 */
function pictureInto(old: ImageNode, from: ImageNode): ImageNode {
  const {
    src: _src, crop: _crop, video: _video, flip: _flip, unloaded: _unloaded, notShown: _notShown,
    alt: oldAlt, decorative: _decorative, altKept: _altKept, ...frame
  } = old;
  const next: ImageNode = {
    ...frame,
    style: old.style['object-fit'] === 'fill' ? { ...old.style, 'object-fit': 'cover' } : old.style,
    ...(from.src === undefined ? {} : { src: from.src }),
    ...(from.video ? { video: from.video } : {}),
    ...(from.flip ? { flip: from.flip } : {}),
    ...(from.unloaded === undefined ? {} : { unloaded: from.unloaded }),
    ...(from.notShown === undefined ? {} : { notShown: from.notShown }),
    ...(from.decorative ? { decorative: from.decorative } : {}),
    ...(from.altKept === undefined ? {} : { altKept: from.altKept }),
  };
  const described = isDecorative(from) || (Boolean(from.alt?.trim()) && !isUndescribed(from));
  const alt = described || !oldAlt || altIsFileName(oldAlt) ? from.alt : oldAlt;
  return alt === undefined ? next : { ...next, alt };
}

/** Another glyph in an icon. A description belongs to its glyph: choosing a different one drops it. */
export function withIcon(node: IconNode, name: IconNode['name'], described?: string): IconNode {
  const { ariaLabel, ...rest } = node;
  const label = described ?? (name === node.name ? ariaLabel : undefined);
  return { ...rest, name, ...(label ? { ariaLabel: label } : {}) };
}

/* Tables ------------------------------------------------------------------- */

const hasWords = (cell: TableCell | undefined): boolean => Boolean(cell?.runs.some((run) => !isBlank(run)));
const isMarked = (cell: TableCell, key: 'b' | 'i'): boolean => cell.runs.every((run) => isBlank(run) || run.marks?.[key] === true);
const cellStyles = (cell: TableCell, key: 'b' | 'i'): boolean => cell.style[key === 'b' ? 'font-weight' : 'font-style'] !== undefined;

/** Splits the merges of `table` that reach over a place where words arrive. */
function splitUnder(table: TableNode, arrives: (row: number, column: number) => boolean): TableNode {
  const grid = buildTableSpanGrid(table);
  for (const [r, slots] of grid.slots.entries()) {
    for (const [c, slot] of slots.entries()) {
      if (slot && !slot.origin && arrives(r, c)) return splitUnder(unmergeTableCell(table, slot.ownerRow, slot.ownerCol), arrives);
    }
  }
  return table;
}

/** `table` at `rows` × `cols` with every place of the grid written out. */
function wholeGrid(table: TableNode, rows: number, cols: number): TableNode {
  const sized = resizeTable(table, rows, cols);
  const grid = buildTableSpanGrid(sized);
  return {
    ...sized,
    rows: sized.rows.map((row, r) => ({
      ...row,
      cells: Array.from({ length: grid.cols }, (_, c): TableCell => {
        const slot = grid.slots[r]?.[c];
        if (!slot) return { tag: row.cells.at(-1)?.tag ?? 'td', runs: [], style: {} };
        const owner = sized.rows[slot.ownerRow]!.cells[slot.ownerCol]!;
        return slot.origin ? owner : { tag: owner.tag, runs: [], style: owner.style, covered: true };
      }),
    })),
  };
}

/** The type plain words take in a cell: what its old words were set in, or what its column goes by when it was empty. */
function cellType(table: TableNode, row: number, column: number): Marks {
  const cell = table.rows[row]!.cells[column]!;
  const header = hasHeaderRow(table);
  const written = hasWords(cell);
  const body = table.rows.filter((line, r) => r !== row && !(header && r === 0) && line.cells.some(hasWords));
  const above = body.filter((line) => hasWords(line.cells[column]));
  const marks: Marks = {};
  for (const key of ['b', 'i'] as const) {
    if (cellStyles(cell, key)) continue;
    const columnStyled =
      !(header && row === 0) &&
      above.length * 2 >= body.length &&
      above.every((line) => isMarked(line.cells[column]!, key)) &&
      above.some((line) => line.cells.some((other) => hasWords(other) && !cellStyles(other, key) && !isMarked(other, key)));
    if (written ? isMarked(cell, key) : columnStyled) marks[key] = true;
  }
  const like = written ? [cell] : header && row === 0 ? table.rows[0]!.cells.filter(hasWords) : above.map((line) => line.cells[column]!);
  const { look } = sharedStyle(like.flatMap((other) => other.runs));
  return look ? { ...marks, look } : marks;
}

/**
 * The cells of `from` written into `table` from its first cell on, after the
 * table takes their number of rows and columns. Words come with their own
 * formatting and pictures; merges, fills and the type set on a row or the
 * whole table do not. Everything else of `table` stays.
 */
export function cellsInto(table: TableNode, from: TableNode): TableNode {
  const source = buildTableSpanGrid(from);
  const incoming = (r: number, c: number): TableCell | undefined => {
    const slot = source.slots[r]?.[c];
    return slot?.origin ? from.rows[slot.ownerRow]!.cells[slot.ownerCol] : undefined;
  };
  const sized = wholeGrid(splitUnder(table, (r, c) => {
    const copy = incoming(r, c);
    return copy !== undefined && (copy.runs.length > 0 || cellPictures(copy).length > 0);
  }), source.rows, source.cols);
  const fill = (cell: TableCell, r: number, c: number): TableCell => {
    const { lineLooks: _looks, lineSpaces: _spaces, ...kept } = withoutCellPictures(cell);
    const copy = incoming(r, c);
    if (!copy) return { ...kept, runs: [] };
    const { 'font-weight': weight, 'font-style': slant } = copy.style;
    const plain: Marks = copy.runs.some((run) => run.marks) ? {} : cellType(sized, r, c);
    if (!table.ownCells) {
      if (Number(weight ?? 400) >= 600) plain.b = true;
      if (slant === 'italic') plain.i = true;
    }
    const runs = normalizeRuns(copy.runs.map((run) => ({ text: run.text, marks: run.marks?.regular ? run.marks : { ...plain, ...run.marks } })));
    const pictures = {
      ...(copy.before ? { before: copy.before } : {}),
      ...(copy.after ? { after: copy.after } : {}),
      ...(copy.stacked ? { stacked: true as const } : {}),
    };
    if (!table.ownCells) return { ...kept, runs, ...pictures };
    return {
      ...kept,
      runs,
      ...pictures,
      style: patchStyle(cell.style, { ...(weight ? { 'font-weight': weight } : {}), ...(slant ? { 'font-style': slant } : {}) }),
      ...(copy.lineLooks ? { lineLooks: copy.lineLooks } : {}),
      ...(copy.lineSpaces ? { lineSpaces: copy.lineSpaces } : {}),
    };
  };
  return {
    ...sized,
    rows: sized.rows.map((row, r) => ({ ...row, cells: row.cells.flatMap((cell, c) => (cell.covered ? [] : [fill(cell, r, c)])) })),
  };
}

/* -------------------------------------------------------------------------- */
/* A picture's box                                                             */
/* -------------------------------------------------------------------------- */

/** A loaded picture as it is on the slide, in slide px: the size of its box and the size of its file. */
export interface ShownPicture {
  w: number;
  h: number;
  natural: { w: number; h: number };
}

/** Something drawn around or behind an element, so its edges can be seen. */
function hasFace(style: StyleMap): boolean {
  const fill = style.background;
  const filled = Boolean(fill && fill !== 'none' && toRgba(fill)?.a !== 0);
  const line = (['border', 'border-top', 'border-right', 'border-bottom', 'border-left'] as const).some((side) => /^(?!0(?:px)?\b|none\b)./.test(style[side] ?? ''));
  return filled || line;
}

const px = (value: string | undefined): number | undefined => {
  const match = /^(-?[\d.]+)px$/.exec(value ?? '');
  return match ? Number(match[1]) : undefined;
};

/**
 * Before a frame takes another file, the sides it leaves to the picture are
 * written down as they show, so the next picture fits that box instead of
 * changing it. A frame that has a size, stretches, or is laid out at another
 * size than the picture alone would take stays as it is.
 */
export function keepPictureBox(slide: Slide, path: NodePath, shown: ShownPicture): Slide {
  const parent = path.length > 1 ? nodeAt(slide, path.slice(0, -1)) : undefined;
  return updateNodeAt(slide, path, (node) => {
    if (node.kind !== 'image') return node;
    const { style } = node;
    const sides = isPinned(node) ? openLayerSides(style, shown) : openFlowSides(style, parent?.style ?? slide.style, shown);
    if (!sides) return node;
    const framed = hasFace(style) || !/^(?:0(?:px)?)?$/.test(style['border-radius'] ?? '') || node.outline !== undefined;
    return {
      ...node,
      style: patchStyle(style, {
        ...(sides.w ? { width: pxValue(shown.w) } : {}),
        ...(sides.h ? { height: pxValue(shown.h) } : {}),
        ...(style['object-fit'] === 'contain' ? {} : { 'object-fit': framed ? 'cover' : 'contain' }),
      }),
    };
  });
}

type OpenSides = { w: boolean; h: boolean } | null;

const differs = (written: number | undefined, shown: number): boolean => written !== undefined && Math.abs(written - shown) >= 1;

function openLayerSides(style: StyleMap, shown: ShownPicture): OpenSides {
  if (differs(px(style.width), shown.w) || differs(px(style.height), shown.h)) return null;
  const w = style.width === undefined && !(style.left && style.right);
  const h = style.height === undefined && !(style.top && style.bottom);
  return w || h ? { w, h } : null;
}

function openFlowSides(style: StyleMap, parent: StyleMap, shown: ShownPicture): OpenSides {
  const grid = parent.display === 'grid';
  const row = parent['flex-direction']?.startsWith('row') ?? false;
  const grows = !grid && (Number(style['flex-grow'] ?? 0) > 0 || /^(?:auto|[\d.]*[1-9])/.test(style.flex ?? ''));
  const across = style['align-self'] ?? parent['align-items'] ?? 'stretch';
  const wide = px(style.width);
  const high = px(style.height);
  const fillsWidth = style.width === undefined ? (grid ? (style['justify-self'] ?? parent['justify-items'] ?? 'stretch') === 'stretch' : row ? grows : across === 'stretch') : wide === undefined;
  const fillsHeight = style.height === undefined ? (grid || row ? across === 'stretch' : grows) : high === undefined;
  if (fillsWidth || fillsHeight || style['aspect-ratio'] !== undefined) return null;
  const { natural } = shown;
  const w = wide ?? (high === undefined ? natural.w : (high * natural.w) / natural.h);
  const h = high ?? ((wide ?? natural.w) * natural.h) / natural.w;
  if (differs(w, shown.w) || differs(h, shown.h)) return null;
  return wide === undefined || high === undefined ? { w: wide === undefined, h: high === undefined } : null;
}

/* -------------------------------------------------------------------------- */
/* Taking an element's place                                                   */
/* -------------------------------------------------------------------------- */

/**
 * The corner radius a picture gets when it covers `box` in place of `node`,
 * or null when it does not cover it: only rectangles, circles and elements
 * with a visible fill or border are covered.
 */
export function coverRadius(node: SlideNode, box: Pick<Rect, 'w' | 'h'>): number | null {
  const radius = node.style['border-radius'];
  if (node.kind !== 'shape') return hasFace(node.style) ? px(radius) ?? 0 : null;
  if (node.outline) return null;
  if (node.shape === 'ellipse') return Math.abs(box.w - box.h) < 1 ? box.w / 2 : null;
  if (node.shape === 'rounded' && radius === undefined) return 24;
  return node.shape === 'rect' || node.shape === 'rounded' ? px(radius) ?? 0 : null;
}

/** `picture` filling a box edge to edge, cut to rounded corners. */
export function coveringPicture(picture: ImageNode, radius: number): ImageNode {
  const frame: ImageNode = { kind: 'image', style: { 'object-fit': 'cover', ...(radius ? { 'border-radius': pxValue(radius) } : {}) } };
  return pictureInto(frame, picture);
}

/** A copied element and the box it goes into, in the coordinates of the replaced element's parent. */
export interface StandIn {
  node: SlideNode;
  /** A side left out follows the content. */
  rect: Pick<Rect, 'x' | 'y'> & Partial<Pick<Rect, 'w' | 'h'>>;
}

/** Where the replaced element is laid out in its parent, and how large that parent is, in slide px. */
export interface ReplacedPlace {
  box: Rect;
  parent: { w: number; h: number };
}

const OFFSETS = ['position', 'left', 'top', 'right', 'bottom'] as const satisfies readonly CssProperty[];
const SLOT = [
  'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height', 'aspect-ratio',
  'align-self', 'justify-self', 'flex', 'flex-grow', 'flex-shrink', 'flex-basis', 'grid-column', 'grid-row', 'margin',
] as const satisfies readonly CssProperty[];
/** What a slot still says about an element that has a size of its own. */
const SLOT_OF_SIZED = ['align-self', 'justify-self', 'flex-shrink', 'grid-column', 'grid-row', 'margin'] as const satisfies readonly CssProperty[];

function pick(style: StyleMap, properties: readonly CssProperty[]): StyleMap {
  const out: StyleMap = {};
  for (const property of properties) if (style[property] !== undefined) out[property] = style[property];
  return out;
}

function omit(style: StyleMap, properties: readonly CssProperty[]): StyleMap {
  const out: StyleMap = { ...style };
  for (const property of properties) delete out[property];
  return out;
}

/** Words, tables and boxes that lay out their content find their size in the flow; everything else needs one written. */
function flows(node: SlideNode): boolean {
  if (node.kind === 'box') return !node.artifact && node.children.some((child) => !isPinned(child));
  return isTextual(node) || node.kind === 'table';
}

/** The four sides of a `margin`, `auto` kept. */
function marginSides(margin: string | undefined): (number | 'auto')[] {
  const parts = (margin ?? '0px').trim().split(/\s+/).map((part) => (part === 'auto' ? 'auto' : px(part) ?? 0));
  const [top = 0, right = top, bottom = top, left = right] = parts;
  return [top, right, bottom, left];
}

/** Styles of `node` in the flow slot of `old`: sharing the slot as it is, or at its own size in the middle of it. */
function slotStyle(node: SlideNode, rect: StandIn['rect'], old: SlideNode, box: Rect): StyleMap {
  const own = omit(node.style, [...OFFSETS, ...SLOT]);
  if (node.kind === 'box' && node.children.some(isPinned)) own.position = 'relative';
  if (flows(node) && flows(old)) return { ...own, ...pick(old.style, SLOT) };
  const slot = pick(old.style, SLOT_OF_SIZED);
  if (slot['align-self'] === 'stretch') delete slot['align-self'];
  const dx = Math.round((box.w - (rect.w ?? box.w)) / 2);
  const dy = Math.round((box.h - (rect.h ?? box.h)) / 2);
  if (dx || dy) {
    const sides = marginSides(slot.margin).map((side, i) => (side === 'auto' ? side : side + (i % 2 ? dx : dy)));
    const [t, r, b, l] = sides.map((side) => (side === 'auto' ? side : pxValue(side)));
    slot.margin = r !== l ? `${t} ${r} ${b} ${l}` : t !== b ? `${t} ${r} ${b}` : t !== r ? `${t} ${r}` : t;
  }
  return {
    ...own,
    ...slot,
    ...(rect.w === undefined ? {} : { width: pxValue(Math.round(rect.w)) }),
    ...(rect.h === undefined ? {} : { height: pxValue(Math.round(rect.h)) }),
  };
}

/** One axis of a pinned element: it stays tied to the edge the old one was tied to. */
function layerSide(old: StyleMap, near: 'left' | 'top', far: 'right' | 'bottom', side: 'width' | 'height', start: number, length: number | undefined, was: number, room: number): StylePatch {
  if (old[near] && old[far] && length !== undefined && Math.abs(length - was) < 1) return { [near]: old[near], [far]: old[far], [side]: undefined };
  const size = length === undefined ? undefined : pxValue(length);
  if (old[far] && !old[near]) return { [near]: undefined, [far]: pxValue(room - start - (length ?? was)), [side]: size };
  return { [near]: pxValue(start), [far]: undefined, [side]: size };
}

function layerStyle(node: SlideNode, rect: StandIn['rect'], edges: StyleMap, place: ReplacedPlace): StyleMap {
  if (node.kind === 'connector') return node.style;
  const { box, parent } = place;
  return patchStyle(omit(node.style, SLOT), {
    position: 'absolute',
    ...layerSide(edges, 'left', 'right', 'width', rect.x, rect.w, box.w, parent.w),
    ...layerSide(edges, 'top', 'bottom', 'height', rect.y, rect.h, box.h, parent.h),
  });
}

function readTransform(node: SlideNode): Transform {
  const read = parseTransform(node.style.transform ?? 'none');
  return read.ok ? read.value : {};
}

/** The rotation of the old element goes to the new one, and in the flow so does the offset it was dragged by. */
function turned(node: SlideNode, old: SlideNode, single: boolean, layer: boolean): string | undefined {
  if (node.kind === 'connector') return node.style.transform;
  const { translateX: _x, translateY: _y, ...own } = readTransform(node);
  const { translateX, translateY } = readTransform(old);
  const rotate = single ? rotationOf(old) : 0;
  const moved = layer || node.kind === 'shape' ? {} : { ...(translateX === undefined ? {} : { translateX }), ...(translateY === undefined ? {} : { translateY }) };
  return formatTransform({ ...moved, ...own, ...(rotate ? { rotate } : {}) }) || undefined;
}

/** The old element's animation and its place in the order; when it had none, the copy keeps its own. */
function animated(node: SlideNode, old: SlideNode, onSlide: boolean): SlideNode {
  const timing = old.timing === 'none' ? undefined : old.timing;
  const next: SlideNode = { ...node };
  if (old.buildIn || old.buildOut || timing?.effect || timing?.step !== undefined) {
    delete next.buildIn;
    delete next.buildOut;
    delete next.timing;
    if (old.buildIn) next.buildIn = old.buildIn;
    if (old.buildOut) next.buildOut = old.buildOut;
    if (timing) next.timing = timing.effect || old.buildIn || old.buildOut ? timing : { ...timing, effect: 'fade' };
  } else if (!onSlide) {
    delete next.buildIn;
    delete next.buildOut;
  }
  return next;
}

/** Gives the first element the id `id`, with the connectors of the group still tied to it. */
function renamedFirst(nodes: readonly SlideNode[], id: string | undefined): SlideNode[] {
  const [first, ...rest] = nodes;
  if (!first || id === undefined || first.id === id) return [...nodes];
  const old = first.id;
  const follow = (node: SlideNode): SlideNode => {
    if (node.kind === 'box') return { ...node, children: node.children.map(follow) };
    if (node.kind !== 'connector' || old === undefined) return node;
    const next = { ...node };
    for (const end of ['startTarget', 'endTarget'] as const) if (next[end]?.id === old) next[end] = { ...next[end], id };
    return next;
  };
  return [{ ...follow(first), id }, ...rest.map(follow)];
}

/**
 * Puts copies in the place of the element at `path`. The first one keeps its
 * name, so what points at it still does. Several copies go in only where the
 * old element was pinned to the slide. Null when they cannot go there.
 */
export function replaceWith(slide: Slide, path: NodePath, standIns: readonly StandIn[], place: ReplacedPlace): { slide: Slide; paths: NodePath[] } | null {
  const old = nodeAt(slide, path);
  if (!old || standIns.length === 0) return null;
  const top = path.length === 1;
  const layer = isPinned(old);
  if (!(top && layer)) {
    const { node } = standIns[0]!;
    if (standIns.length > 1 || node.kind === 'embed' || (!layer && node.kind === 'connector' && node.points)) return null;
  }
  const single = standIns.length === 1;
  const onSlide = top && layer;
  const dressed = standIns.map(({ node, rect }): SlideNode => {
    const style = layer ? layerStyle(node, rect, onSlide ? {} : old.style, place) : slotStyle(node, rect, old, place.box);
    const placed: SlideNode = { ...node, style: patchStyle(style, { transform: turned(node, old, single, layer) }) };
    delete placed.origin;
    delete placed.under;
    if (isUnder(old)) placed.under = true;
    if (!placed.link && old.link) placed.link = old.link;
    return animated(placed, old, onSlide);
  });
  const index = path.at(-1)!;
  const without = updateChildren(slide, path.slice(0, -1), (children) => children.filter((_, i) => i !== index));
  const copies = cloneSelection(renamedFirst(dressed, old.id), slideElementIds(without), false);
  return {
    slide: updateChildren(without, path.slice(0, -1), (children) => [...children.slice(0, index), ...copies, ...children.slice(index)]),
    paths: copies.map((_, i) => [...path.slice(0, -1), index + i]),
  };
}
