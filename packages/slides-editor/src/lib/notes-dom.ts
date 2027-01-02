/** The speaker notes as they are drawn for editing, and read back from what editing left there. */

import {
  MAX_NOTE_LEVEL,
  groupNoteLines,
  noteLineText,
  parseNoteLines,
  type NoteBlock,
  type NoteLine,
  type NoteRow,
  type NoteRun,
  type NoteSpan,
} from '@openartifactsai/slides-core';

/** The part of a DOM node that reading needs. */
export interface NoteNode<N> {
  readonly nodeType: number;
  readonly nodeName: string;
  readonly nodeValue: string | null;
  readonly childNodes: ArrayLike<N>;
  readonly nextSibling: N | null;
  readonly parentNode: N | null;
  readonly getAttribute?: (name: string) => string | null;
  readonly style?: { readonly fontWeight: string; readonly fontStyle: string };
}

const HTML_CHARS: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };

function runMarkup(run: NoteRun): string {
  const words = run.text.replace(/[&<>]/g, (char) => HTML_CHARS[char]!);
  const slanted = run.italic ? `<em>${words}</em>` : words;
  return run.bold ? `<strong>${slanted}</strong>` : slanted;
}

/** An empty line needs a break to have a height and to hold the caret. */
const lineMarkup = (line: NoteLine): string => line.runs.map(runMarkup).join('') || '<br>';

function blockMarkup(block: NoteBlock, nested: boolean): string {
  const direction = nested ? '' : ' dir="auto"';
  if (block.kind === 'paragraph') return `<div${direction}>${lineMarkup(block.line)}</div>`;
  const items = block.items.map((item) => {
    const value = item.value === null ? '' : ` value="${item.value}"`;
    return `<li${value}>${lineMarkup(item.line)}${item.nested.map((list) => blockMarkup(list, true)).join('')}</li>`;
  });
  const tag = block.kind === 'bullet' ? 'ul' : 'ol';
  const start = block.kind === 'number' && block.start !== 1 ? ` start="${block.start}"` : '';
  return `<${tag}${direction}${start}>${items.join('')}</${tag}>`;
}

/** Stored notes as the markup the field shows: a block for each line, and real nested lists. */
export function notesMarkup(raw: string): string {
  return groupNoteLines(parseNoteLines(raw))
    .map((block) => blockMarkup(block, false))
    .join('');
}

const TEXT = 3;
const ELEMENT = 1;
const UNREAD = new Set(['STYLE', 'SCRIPT', 'TEMPLATE', 'NOSCRIPT', 'IFRAME', 'OBJECT', 'META', 'LINK', 'TITLE', 'SVG', 'CANVAS']);
const BLOCKS = new Set(['DIV', 'P', 'UL', 'OL', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'SECTION', 'ARTICLE', 'TABLE', 'TR', 'HR']);
const MAX_NUMBER = 999;

export type ItemMark = Pick<NoteRow, 'list' | 'level' | 'n'>;

/** How words look, from the elements they are in. */
export interface NoteLook {
  bold: boolean;
  italic: boolean;
  /** The address of the link they are in. */
  href: string | null;
  heading: boolean;
  /** Spaces and line breaks count as written. */
  verbatim: boolean;
  /** An office document's list marker, written as words. */
  marker: boolean;
}

export type NoteToken<N> =
  | { kind: 'words'; node: N; text: string; look: NoteLook }
  | { kind: 'break'; node: N; ends: boolean }
  | { kind: 'edge'; table: boolean }
  | { kind: 'item'; mark: ItemMark }
  | { kind: 'itemEnd'; node: N }
  | { kind: 'point'; point: number };

/** A place in the drawn notes, as the DOM has it: a node, and an offset in its text or its children. */
export type NotePoint<N> = readonly [node: N, offset: number];

const nameOf = (node: { nodeName: string }): string => node.nodeName.toUpperCase();
const isList = (name: string): boolean => name === 'UL' || name === 'OL';

function lookOf<N extends NoteNode<N>>(node: N, name: string, around: NoteLook): NoteLook {
  const { fontWeight = '', fontStyle = '' } = node.style ?? {};
  return {
    href: name === 'A' ? (node.getAttribute?.('href') ?? null) : around.href,
    heading: around.heading || /^H[1-6]$/.test(name),
    verbatim: around.verbatim || name === 'PRE',
    marker: around.marker || Boolean(node.getAttribute?.('style')?.includes('mso-list:Ignore')),
    bold: fontWeight ? fontWeight === 'bold' || Number(fontWeight) >= 600 : around.bold || name === 'STRONG' || name === 'B',
    italic: fontStyle ? fontStyle === 'italic' : around.italic || name === 'EM' || name === 'I',
  };
}

const PLAIN_LOOK: NoteLook = { bold: false, italic: false, href: null, heading: false, verbatim: false, marker: false };

/** The number an attribute gives an item, 1 when it is not one a list can start at. */
function numberIn(value: string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const n = Number.parseInt(value, 10);
  return n >= 0 ? n : 1;
}

/** Office documents write list items as paragraphs, their level in the style and their marker in the words. */
function officeItem<N extends NoteNode<N>>(node: N): ItemMark | null {
  const level = /mso-list:\s*l\d+ level([1-9])/.exec(node.getAttribute?.('style') ?? '')?.[1];
  return level === undefined ? null : { list: 'bullet', level: Math.min(MAX_NOTE_LEVEL, Number(level) - 1), n: 0 };
}

/** Walks the drawn notes in reading order. The points asked for come out where they are. */
export function* noteTokens<N extends NoteNode<N>>(root: N, points: readonly NotePoint<N>[] = []): Generator<NoteToken<N>> {
  function* pointsAt(node: N, matches: (offset: number) => boolean): Generator<NoteToken<N>> {
    for (const [point, [at, offset]] of points.entries()) {
      if (at === node && matches(offset)) yield { kind: 'point', point };
    }
  }

  function* visit(node: N, depth: number, look: NoteLook, mark: ItemMark | null): Generator<NoteToken<N>> {
    const name = nameOf(node);
    if (node.nodeType === TEXT) {
      const parent = node.parentNode;
      const text = node.nodeValue ?? '';
      const layout = parent !== null && isList(nameOf(parent)) && text.trim() === '';
      if (!layout) yield { kind: 'words', node, text, look };
      else yield* pointsAt(node, () => true);
      return;
    }
    if (node.nodeType !== ELEMENT || UNREAD.has(name)) return;
    if (name === 'BR') {
      yield* pointsAt(node, () => true);
      const parent = node.parentNode;
      const inline = parent !== null && parent !== root && !BLOCKS.has(nameOf(parent));
      yield { kind: 'break', node, ends: node.nextSibling !== null || inline };
      return;
    }

    const block = node !== root && BLOCKS.has(name);
    if (block) yield { kind: 'edge', table: name === 'TABLE' };
    if (mark) yield { kind: 'item', mark };
    const inner = node === root ? look : lookOf(node, name, look);
    const inList = isList(name) && node !== root;
    const level = Math.min(depth, MAX_NOTE_LEVEL);
    let next = numberIn(name === 'OL' ? node.getAttribute?.('start') : null) ?? 1;
    const children = Array.from(node.childNodes);
    for (const [index, child] of children.entries()) {
      yield* pointsAt(node, (offset) => offset === index);
      let item = officeItem(child);
      if (nameOf(child) === 'LI') {
        const own = numberIn(child.getAttribute?.('value'));
        if (inList && (name === 'OL' || own !== null)) {
          const n = own ?? next;
          next = n + 1;
          item = { list: 'number', level, n: Math.min(MAX_NUMBER, n) };
        } else {
          item = { list: 'bullet', level: inList ? level : 0, n: 0 };
        }
      }
      yield* visit(child, inList ? depth + 1 : depth, inner, item);
    }
    yield* pointsAt(node, (offset) => offset >= children.length);
    if (mark) yield { kind: 'itemEnd', node };
    if (block) yield { kind: 'edge', table: name === 'TABLE' };
  }

  yield* visit(root, 0, PLAIN_LOOK, null);
}

/** Editing leaves no-break spaces beside other spaces and at the edges of text; those stand for plain ones. */
function editedSpaces(text: string): string {
  return text.replace(/\s+/g, (run, at: number) => {
    const lone = run.length === 1 && at > 0 && at + 1 < text.length;
    return lone ? run : run.replaceAll('\u00a0', ' ');
  });
}

/** Where a stretch of a row's words is in the DOM. */
interface Piece<N> {
  node: N;
  /** Its first letter, in the row and in the node. */
  col: number;
  from: number;
  length: number;
}

interface OpenRow<N> extends NoteRow {
  runs: NoteRun[];
  length: number;
  pieces: Piece<N>[];
  /** Where the caret goes in a row with no words. */
  box: NotePoint<N>;
}

export interface DrawnNotes<N> {
  rows: NoteRow[];
  /** The offset in the drawn text of each point asked for. */
  at: number[];
  /** The DOM place of an offset of the drawn text. */
  place: (offset: number) => NotePoint<N>;
}

const PLAIN: ItemMark = { list: null, level: 0, n: 0 };

const childIndex = <N extends NoteNode<N>>(node: N): number => (node.parentNode ? Array.from(node.parentNode.childNodes).indexOf(node) : 0);

/** Reads the drawn notes as lines, in whatever state editing left their markup. */
export function readNotes<N extends NoteNode<N>>(root: N, points: readonly NotePoint<N>[] = []): DrawnNotes<N> {
  const rows: OpenRow<N>[] = [];
  const found: { row: number; col: number }[] = [];
  const waiting: number[] = [];
  const items: { mark: ItemMark; rows: number }[] = [];
  let open: OpenRow<N> | null = null;

  const openRow = (box: NotePoint<N>): OpenRow<N> => {
    const row: OpenRow<N> = { runs: [], length: 0, pieces: [], box, ...(items.at(-1)?.mark ?? PLAIN) };
    for (const point of waiting.splice(0)) found[point] = { row: rows.length, col: 0 };
    rows.push(row);
    return row;
  };

  for (const token of noteTokens(root, points)) {
    switch (token.kind) {
      case 'words': {
        const { node, look } = token;
        const text = editedSpaces(token.text);
        let from = 0;
        for (const [i, line] of text.split('\n').entries()) {
          if (i > 0) open = null;
          if (i > 0 || line !== '') {
            open ??= openRow([node, from]);
            const piece: Piece<N> = { node, col: open.length, from, length: line.length };
            open.pieces.push(piece);
            if (line) open.runs.push({ text: line, ...(look.bold ? { bold: true } : {}), ...(look.italic ? { italic: true } : {}) });
            open.length += line.length;
          }
          for (const [point, [at, offset]] of points.entries()) {
            if (at !== node || offset < from || offset > from + line.length) continue;
            if (open) found[point] = { row: rows.length - 1, col: open.length - line.length + offset - from };
            else waiting.push(point);
          }
          from += line.length + 1;
        }
        break;
      }
      case 'break':
        open ??= openRow([token.node.parentNode ?? root, childIndex(token.node)]);
        if (token.ends) open = null;
        break;
      case 'edge':
        open = null;
        break;
      case 'item':
        items.push({ mark: token.mark, rows: rows.length });
        break;
      case 'itemEnd':
        if (items.at(-1)?.rows === rows.length) openRow([token.node, 0]);
        items.pop();
        break;
      case 'point':
        if (open) found[token.point] = { row: rows.length - 1, col: open.length };
        else waiting.push(token.point);
        break;
    }
  }
  if (rows.length === 0) openRow([root, 0]);

  const starts: number[] = [];
  let length = -1;
  for (const row of rows) {
    starts.push(length + 1);
    length += row.length + 1;
  }
  const at = points.map((_, point) => {
    const place = found[point];
    return place ? starts[place.row]! + place.col : length;
  });
  const place = (offset: number): NotePoint<N> => {
    const index = Math.max(0, starts.findLastIndex((start) => start <= offset));
    const row = rows[index]!;
    const col = offset - starts[index]!;
    const piece = row.pieces.find((each) => col <= each.col + each.length) ?? row.pieces.at(-1);
    return piece ? [piece.node, piece.from + Math.min(piece.length, col - piece.col)] : row.box;
  };
  return { rows: rows.map(({ runs, list, level, n }) => ({ runs, list, level, n })), at, place };
}

const drawnLength = (rows: readonly NoteRow[]): number => rows.reduce((total, row) => total + noteLineText(row).length + 1, -1);

/** The selection in the field, as offsets of its drawn text. Null when it is elsewhere. */
export function noteSpan(root: HTMLElement): NoteSpan | null {
  const selection = root.ownerDocument.getSelection();
  if (!selection?.anchorNode || !selection.focusNode) return null;
  if (!root.contains(selection.anchorNode) || !root.contains(selection.focusNode)) return null;
  const { at } = readNotes<Node>(root, [
    [selection.anchorNode, selection.anchorOffset],
    [selection.focusNode, selection.focusOffset],
  ]);
  return [at[0]!, at[1]!];
}

/** Selects a stretch of the drawn text; a span past the end stops there. */
export function selectNotes(root: HTMLElement, [anchor, focus]: NoteSpan): void {
  const drawn = readNotes<Node>(root);
  const length = drawnLength(drawn.rows);
  const from = drawn.place(Math.min(anchor, length));
  const to = drawn.place(Math.min(focus, length));
  root.ownerDocument.getSelection()?.setBaseAndExtent(from[0], from[1], to[0], to[1]);
}

/** A stretch of the drawn text as a range, for painting over it. */
export function noteRange(root: HTMLElement, from: number, to: number): Range {
  const drawn = readNotes<Node>(root);
  const range = root.ownerDocument.createRange();
  range.setStart(...drawn.place(from));
  range.setEnd(...drawn.place(to));
  return range;
}

/** The offset of the drawn text nearest a place in the window. Null off the field. */
export function noteOffsetAt(root: HTMLElement, x: number, y: number): number | null {
  const doc = root.ownerDocument;
  const position = doc.caretPositionFromPoint?.(x, y);
  const range = position ? null : doc.caretRangeFromPoint?.(x, y);
  const node = position?.offsetNode ?? range?.startContainer;
  if (!node || !root.contains(node)) return null;
  return readNotes<Node>(root, [[node, position?.offset ?? range?.startOffset ?? 0]]).at[0]!;
}

/** The box of the caret, or of the letter at the moving end of a selection. Null when nothing there has a size. */
export function noteCaretBox(root: HTMLElement): DOMRect | null {
  const doc = root.ownerDocument;
  const selection = doc.getSelection();
  let node = selection?.focusNode ?? null;
  let offset = selection?.focusOffset ?? 0;
  if (!node || !root.contains(node)) return null;
  while (node.nodeType !== TEXT && node.childNodes.length > 0) {
    const past: boolean = offset >= node.childNodes.length;
    node = node.childNodes[past ? node.childNodes.length - 1 : offset]!;
    offset = past ? (node.nodeType === TEXT ? (node.nodeValue ?? '').length : node.childNodes.length) : 0;
  }
  const range = doc.createRange();
  const lastBox = (): DOMRect | undefined => Array.from(range.getClientRects()).findLast((box) => box.height > 0);
  range.setStart(node, offset);
  const caret = lastBox();
  if (caret) return caret;
  if (node.nodeType === TEXT && node.nodeValue) {
    range.setStart(node, Math.max(0, offset - 1));
    range.setEnd(node, Math.max(1, offset));
  } else {
    range.selectNode(node);
  }
  return lastBox() ?? null;
}

const CARET_ROOM = 8;

/** Scrolls a list just far enough for a stretch of the window to be in its frame, clear of the bar floating over its top padding. */
export function scrollIntoFrame(scroller: HTMLElement, top: number, bottom: number): void {
  const frame = scroller.getBoundingClientRect();
  const covered = parseFloat(scroller.ownerDocument.defaultView?.getComputedStyle(scroller).paddingTop ?? '') || 0;
  const above = frame.top + covered - top;
  const below = bottom - frame.bottom;
  if (above > 0) scroller.scrollTop -= above;
  else if (below > 0) scroller.scrollTop += below;
}

/** Scrolls whatever the notes scroll in just far enough to show the caret. */
export function showNoteCaret(root: HTMLElement): void {
  const caret = noteCaretBox(root);
  const view = root.ownerDocument.defaultView;
  if (!caret || !view) return;
  let scroller: HTMLElement | null = root;
  while (scroller && (scroller.scrollHeight <= scroller.clientHeight || !/auto|scroll/.test(view.getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
  if (scroller) scrollIntoFrame(scroller, caret.top - CARET_ROOM, caret.bottom + CARET_ROOM);
}
