/**
 * How a comment finds its element again after the slide was written anew. An element without an `id` is named by its
 * place (ids.ts), and the place says nothing once elements were added, moved or taken out. So a comment also keeps a
 * print of its element: what the element holds, what stands on both sides of it, what else is on the slide, and which
 * of the elements holding the same it is.
 *
 * Elements are told apart within their room: the slide's layout with the pinned elements that have no `id`, or one
 * pinned element that has one.
 */

import { chartTextStrings } from './charts/model.ts';
import { contextKind, fnv1a, nodeAt, positionedElements, resolveContextId, samePath, type ContextKind, type NodePath } from './ids.ts';
import { itemMarkers } from './list-markers.ts';
import { isPinned, nodeText, runsText, type Slide, type SlideNode, type TextBlock } from './model.ts';

/** What a comment keeps of the element it is on. */
export interface ElementPrint {
  /** One letter for the kind of element. */
  kind: string;
  /** Hash of what it holds. */
  own: string;
  /** Hashes of the content right before it and right after it. */
  prev: string;
  next: string;
  /** Hashes of the first and the last words elsewhere in the room, those of `prev` and `next` left out. */
  edges: [string, string];
  /** How many pieces of content are elsewhere in the room. */
  others: number;
  /** It is number `nth`, from 1, of the `of` elements that hold the same. */
  nth: number;
  of: number;
  /** Its room is a pinned element with an id of its own. */
  inside?: true;
}

/** Where the element of a comment is now: where it was, elsewhere on the slide, or nowhere. */
export type FoundElement = { state: 'ok' | 'moved'; path: NodePath } | { state: 'slide' | 'gone'; path: null };

/** With more elements alike than this, no print is kept. */
const MOST_ALIKE = 99;
/** An element holding fewer characters is not followed on the strength of them alone. */
const TELLING_LENGTH = 8;
/** With no other words on the slide to go by, this many other pieces still leave no doubt. */
const FEW_OTHERS = 2;
const NOTHING = '000';
const LETTERS: Partial<Record<ContextKind, string>> = {
  text: 't', img: 'i', icon: 'n', shape: 's', table: 'b', chart: 'g', html: 'h', overlay: 'o', spacer: 'p',
};
/** The letters of the boxes: `c` is a stack or a grid. */
const BOXES = 'co';

/** One text, picture, table… of a slide. */
interface Piece {
  hash: string;
  short: string;
  length: number;
  words: boolean;
}

interface Part {
  path: NodePath;
  kind: string;
  /** Everything it holds, in reading order. */
  pieces: Piece[];
  parts: Part[];
  /** How many boxes around a single content it is. */
  wraps: number;
  own: string;
}

interface Mark extends Omit<ElementPrint, 'edges' | 'inside'> {
  path: NodePath;
  pieces: Piece[];
}

interface Room {
  inside: boolean;
  pieces: Piece[];
  marks: Mark[];
}

const digest = (text: string, length: number): string => fnv1a(text).toString(36).padStart(length, '0').slice(-length);
const pieceHash = (kind: string, text: string): string => digest(kind + text, 7);
const holding = (kind: string, wraps: number, hashes: readonly string[]): string => digest(`${kind}${wraps}${hashes.join('')}`, 7);
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
const letterOf = (node: SlideNode): string => LETTERS[contextKind(node)] ?? 'c';

/** What an element says or shows by itself: `''` for a box, a line, an empty text. */
function contentOf(node: SlideNode): string {
  switch (node.kind) {
    case 'text':
    case 'list':
    case 'textbox':
      return oneLine(nodeText(node));
    case 'shape':
      return node.label ? oneLine(nodeText(node.label)) : '';
    case 'table':
      return node.rows.flatMap((row) => row.cells.map((cell) => runsText(cell.runs))).join('\n');
    case 'chart':
      return chartTextStrings(node.chart).join('\n');
    case 'image':
      return node.src ?? node.video?.src ?? node.video?.link?.id ?? '';
    case 'svg':
      return node.markup;
    case 'icon':
      return node.name;
    case 'embed':
      return node.html;
    default:
      return '';
  }
}

function partOf(node: SlideNode, path: NodePath): Part {
  const kind = letterOf(node);
  const content = contentOf(node);
  if (content) {
    const hash = pieceHash(kind, content);
    const pieces = [{ hash, short: digest(hash, 3), length: content.length, words: 'tbs'.includes(kind) && /\p{L}/u.test(content) }];
    return { path, kind, pieces, parts: [], wraps: 0, own: holding(kind, 0, [hash]) };
  }
  const parts = node.kind === 'box' ? node.children.map((child, i) => partOf(child, [...path, i])) : [];
  const [single, more] = parts.filter((part) => part.pieces.length > 0);
  const wraps = single && !more ? single.wraps + 1 : 0;
  const pieces = parts.flatMap((part) => part.pieces);
  return { path, kind, pieces, parts, wraps, own: holding(kind, wraps, pieces.map((piece) => piece.hash)) };
}

function readRoom(parts: readonly Part[], inside: boolean): Room {
  const marks: Mark[] = [];
  const read = (siblings: readonly Part[], around?: Pick<Mark, 'prev' | 'next'>): void => {
    siblings.forEach((part, at) => {
      // An empty element tells nothing about its neighbors, and neither does one that holds the same.
      const tells = (other: Part): boolean => other.pieces.length > 0 && other.own !== part.own;
      const [before, after] = [siblings.slice(0, at).findLast(tells), siblings.slice(at + 1).find(tells)];
      const sides = !before && !after && around ? around : { prev: before?.pieces.at(-1)?.short ?? NOTHING, next: after?.pieces[0]?.short ?? NOTHING };
      marks.push({ path: part.path, kind: part.kind, own: part.own, pieces: part.pieces, ...sides, others: 0, nth: 0, of: 0 });
      read(part.parts, sides);
    });
  };
  read(parts);
  const pieces = parts.flatMap((part) => part.pieces);
  const counts = new Map<string, number>();
  for (const mark of marks) {
    mark.nth = (counts.get(mark.own) ?? 0) + 1;
    mark.others = pieces.length - mark.pieces.length;
    counts.set(mark.own, mark.nth);
  }
  for (const mark of marks) mark.of = counts.get(mark.own)!;
  // The layout itself only stands beside the pinned elements.
  return { inside, pieces, marks: marks.filter((mark) => mark.path.length > 0) };
}

const roomsOf = new WeakMap<Slide, Map<number | null, Room>>();

/** The rooms of a slide: the shared one under null, those of pinned elements with an id under their index. */
function rooms(slide: Slide): Map<number | null, Room> {
  const known = roomsOf.get(slide);
  if (known) return known;
  const shared: Part[] = [];
  const read = new Map<number | null, Room>();
  const layout: Part = { path: [], kind: 'c', pieces: [], parts: [], wraps: 0, own: 'layout' };
  slide.children.forEach((node, i) => {
    const part = partOf(node, [i]);
    if (!isPinned(node)) layout.parts.push(part);
    else if (node.id) read.set(i, readRoom([part], true));
    else shared.push(part);
  });
  layout.pieces = layout.parts.flatMap((part) => part.pieces);
  read.set(null, readRoom([layout, ...shared], false));
  roomsOf.set(slide, read);
  return read;
}

/** The room of the element at `path`; the shared one without a path. */
function roomAt(slide: Slide, path: NodePath | undefined): Room {
  const all = rooms(slide);
  return all.get(path?.[0] ?? null) ?? all.get(null)!;
}

const markAt = (room: Room, path: NodePath | undefined): Mark | undefined => (path ? room.marks.find((mark) => samePath(mark.path, path)) : undefined);

/** The print a new comment keeps of the element at `path`; undefined when its own id names it, or too many are alike. */
export function elementPrint(slide: Slide, path: NodePath): ElementPrint | undefined {
  const node = nodeAt(slide, path);
  if (!node || node.id) return undefined;
  const room = roomAt(slide, path);
  const mark = markAt(room, path);
  if (!mark || mark.of > MOST_ALIKE) return undefined;
  const { kind, own, prev, next, others, nth, of } = mark;
  const held = new Set(mark.pieces);
  const words = room.pieces.filter((piece) => piece.words && !held.has(piece) && piece.short !== prev && piece.short !== next);
  return { kind, own, prev, next, edges: [words[0]?.short ?? NOTHING, words.at(-1)?.short ?? NOTHING], others, nth, of, ...(room.inside && { inside: true }) };
}

/** True for a print as {@link elementPrint} writes it. */
export function isElementPrint(value: unknown): value is ElementPrint {
  if (typeof value !== 'object' || value === null) return false;
  const print = value as Partial<Record<keyof ElementPrint, unknown>>;
  const words = [print.kind, print.own, print.prev, print.next, ...(Array.isArray(print.edges) && print.edges.length === 2 ? print.edges : [undefined])];
  return words.every((word) => typeof word === 'string') && [print.others, print.nth, print.of].every((n) => Number.isInteger(n)) && (print.inside === undefined || print.inside === true);
}

/* -------------------------------------------------------------------------- */
/* Finding it again                                                            */
/* -------------------------------------------------------------------------- */

/** The same content stands on both sides. */
const betweenSame = (mark: Mark, print: ElementPrint): boolean => mark.prev === print.prev && mark.next === print.next;
const holdsPiece = (mark: Mark, short: string): boolean => mark.pieces.some((piece) => piece.short === short);

/** Which of the elements that hold what the comment's held is the comment's; `here` is the one now in its old place. */
function pickAlike(print: ElementPrint, alike: readonly Mark[], here: Mark | undefined): Mark | undefined {
  // One of them was taken out or written over, and it may have been this one.
  if (alike.length < print.of) return undefined;
  const counted = alike.length === print.of ? alike[print.nth - 1] : undefined;
  // Lines and empty boxes are all alike: only their place and number tell them apart.
  if (alike[0]!.pieces.length === 0) return counted === here ? counted : undefined;
  const stayed = here !== undefined && alike.includes(here);
  if (here && !stayed && here.kind === print.kind) {
    // The comment's own element was written over: what holds its words now is another one.
    const emptied = BOXES.includes(here.kind) && here.pieces.length === 0;
    if (emptied || betweenSame(here, print)) return undefined;
  }
  if (counted && print.of === 1) {
    const telling = counted.pieces.reduce((sum, piece) => sum + piece.length, 0) >= TELLING_LENGTH;
    return telling || counted === here || betweenSame(counted, print) ? counted : undefined;
  }
  const settled = here && stayed && betweenSame(here, print) ? here : undefined;
  if (counted && betweenSame(counted, print)) return settled && settled !== counted ? undefined : counted;
  if (settled && print.of === 1) return settled;
  const [between, second] = alike.filter((mark) => betweenSame(mark, print));
  return between && !second && (between === here || !stayed) ? between : undefined;
}

/** The slide has nothing left of what the comment's element held: is `here` that element with other words, or another? */
function wasRewritten(print: ElementPrint, room: Room, here: Mark): boolean {
  if (here.kind !== print.kind || here.pieces.length === 0) return false;
  const around = [print.prev, print.next];
  if (around.some((short) => holdsPiece(here, short))) return false;
  const sameCount = here.others === print.others;
  if (betweenSame(here, print) && (sameCount || BOXES.includes(here.kind))) return true;
  if (!sameCount) return false;
  // Its neighbors were rewritten as well. With every other word new too, the slide was reworded in place.
  const remains = (short: string): boolean => room.pieces.some((piece) => piece.short === short);
  if (print.edges.every((short) => short === NOTHING) ? print.others > FEW_OTHERS : print.edges.some(remains)) return false;
  const reworded = (was: string, now: string): boolean => was === now || (was !== NOTHING && now !== NOTHING && !remains(was));
  return reworded(print.prev, here.prev) && reworded(print.next, here.next);
}

/** `here` is a drawing after the same content as the comment's picture was: the picture drawn anew. */
function wasRedrawn(print: ElementPrint, here: Mark, node: SlideNode | undefined): boolean {
  if (print.kind !== 'i' || here.prev !== print.prev || holdsPiece(here, print.next)) return false;
  const picture = node?.kind === 'box' && node.group ? node.children[0] : node;
  return picture?.kind === 'svg' && picture.markup !== '';
}

/* -------------------------------------------------------------------------- */
/* Lists that typed their markers                                              */
/* -------------------------------------------------------------------------- */

/** A list that comes in by steps may have been a stack of lines with typed markers; longer ones are not searched. */
const MOST_LINES = 40;
/** Markers people and other applications type, whatever the list draws. */
const TYPED_MARKERS = ['', '\u25cf ', '\u25a0 ', '\u25cb ', '\u25a1 ', '\u25aa'];
/** How deep in boxes the lines may have been. */
const MOST_WRAPS = 3;

interface ListLine {
  text: string;
  nested: boolean;
  marker: string;
}

function linesOf(block: TextBlock): ListLine[] {
  if (block.kind === 'text') return runsText(block.runs).split('\n').map((text) => ({ text, nested: false, marker: '' }));
  const markers = itemMarkers(block);
  return block.items.map((item, i) => ({ text: runsText(item.runs), nested: (item.level ?? 0) > 0, marker: markers[i]! }));
}

/** The lines as texts of their own, or with each run of nested ones as one text without markers. */
function asTexts(lines: readonly ListLine[], markerFor: (line: ListLine) => string): string[][] {
  const joined: string[] = [];
  lines.forEach((line, i) => {
    if (line.nested && lines[i - 1]?.nested) joined.push(`${joined.pop()!} ${line.text}`);
    else joined.push(line.nested ? line.text : markerFor(line) + line.text);
  });
  return [lines.map((line) => markerFor(line) + line.text), joined];
}

/** True when lines of the list at `path` that follow one another are what the comment's element held, their markers typed out. */
function wasTypedOut(print: ElementPrint, node: SlideNode | undefined): boolean {
  if (node?.kind !== 'list' && node?.kind !== 'textbox') return false;
  const stepped = node.buildIn !== undefined || (node.timing !== undefined && node.timing !== 'none');
  const blocks = node.kind === 'list' ? [node] : node.blocks;
  const lines = blocks.flatMap(linesOf);
  if (!stepped || lines.length > MOST_LINES || !blocks.some((block) => block.kind === 'list')) return false;
  const markers = [(line: ListLine) => line.marker, ...TYPED_MARKERS.map((typed) => () => typed)];
  return markers.flatMap((markerFor) => asTexts(lines, markerFor)).some((texts) => {
    const hashes = texts.map((text) => pieceHash('t', oneLine(text)));
    return hashes.some((_, from) =>
      hashes.slice(from).some((_hash, more) =>
        Array.from({ length: MOST_WRAPS + 1 }, (_wrap, wraps) => holding(print.kind, wraps, hashes.slice(from, from + more + 1))).includes(print.own)));
  });
}

/* -------------------------------------------------------------------------- */
/* The element of a comment                                                    */
/* -------------------------------------------------------------------------- */

const GONE: FoundElement = { state: 'gone', path: null };

function follow(slide: Slide, el: string, print: ElementPrint, named: NodePath | undefined): FoundElement {
  // The element of that name, or the deepest one left on the way to it.
  let nearest = named;
  for (let name = el; !nearest && name.includes('/');) {
    name = name.slice(0, name.lastIndexOf('/'));
    nearest = resolveContextId(slide, name)?.path;
  }
  const room = roomAt(slide, nearest);
  const here = markAt(room, named);
  if (room.inside !== Boolean(print.inside)) return here?.own === print.own ? { state: 'ok', path: here.path } : GONE;
  const alike = room.marks.filter((mark) => mark.own === print.own);
  let found: Mark | undefined;
  if (alike.length > 0) found = pickAlike(print, alike, here);
  else if (here && (wasRewritten(print, room, here) || wasRedrawn(print, here, nodeAt(slide, here.path)))) found = here;
  if (found) return { state: found === here ? 'ok' : 'moved', path: found.path };
  return nearest && wasTypedOut(print, nodeAt(slide, nearest)) ? { state: named ? 'ok' : 'moved', path: nearest } : GONE;
}

const lastFound = new WeakMap<ElementPrint, { slide: Slide; el: string; found: FoundElement }>();

/**
 * Where the element a comment was put on is now. `el` is the context id it had then, and `print` what the comment
 * kept of it ({@link elementPrint}); without one, the element is whichever has that name now. A comment on the slide's
 * own layout stays on the slide.
 */
export function findCommented(slide: Slide, el: string, print?: ElementPrint): FoundElement {
  if (el === positionedElements(slide)[0]?.name) return { state: 'slide', path: null };
  const known = print && lastFound.get(print);
  if (known?.slide === slide && known.el === el) return known.found;
  const named = resolveContextId(slide, el)?.path;
  if (!print) return named ? { state: 'ok', path: named } : GONE;
  const found = follow(slide, el, print, named);
  lastFound.set(print, { slide, el, found });
  return found;
}
