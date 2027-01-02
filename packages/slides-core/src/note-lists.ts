/** Lists in the speaker notes: how their lines group for drawing, and the commands that change them. */

import {
  MAX_NOTE_LEVEL,
  displayedNotes,
  noteLineText,
  parseNoteLines,
  serializeNoteLines,
  type NoteLine,
  type NoteRow,
  type NoteSpan,
} from './notes.ts';

const MAX_NUMBER = 999;

export type NoteListKind = 'bullet' | 'number';

export interface NoteParagraphBlock {
  kind: 'paragraph';
  line: NoteLine;
  row: number;
}

export interface NoteListItem {
  line: NoteLine;
  row: number;
  /** The item's own number, when it does not follow from the item before it. */
  value: number | null;
  nested: NoteListBlock[];
}

export interface NoteListBlock {
  kind: NoteListKind;
  start: number;
  items: NoteListItem[];
}

export type NoteBlock = NoteParagraphBlock | NoteListBlock;

/** For each line, whether it is an item numbered 1 or one more than the item before it at its level. */
function countingOn(lines: readonly NoteRow[]): boolean[] {
  let expected: (number | null)[] = [];
  return lines.map(({ list, level, n }) => {
    if (list === null) return false;
    expected = expected.slice(0, level + 1);
    if (list === 'bullet') return false;
    const counts = n === 1 || expected[level] === n;
    expected[level] = counts ? n + 1 : null;
    return counts;
  });
}

/** The notes as paragraphs and nested lists. Items of one kind that touch at a level share a list. */
export function groupNoteLines(lines: readonly NoteLine[]): NoteBlock[] {
  const counts = countingOn(lines);
  const blocks: NoteBlock[] = [];
  let open: NoteListBlock[] = [];
  lines.forEach((line, row) => {
    if (line.list === null) {
      open = [];
      blocks.push({ kind: 'paragraph', line, row });
      return;
    }
    const level = Math.min(line.level, open.length);
    open = open.slice(0, level + 1);
    let list = open[level];
    if (list?.kind !== line.list) {
      list = { kind: line.list, start: line.n, items: [] };
      (open[level - 1]?.items.at(-1)?.nested ?? blocks).push(list);
      open[level] = list;
    }
    const before = list.items.at(-1);
    const follows = counts[row] && (!before || line.n === before.line.n + 1);
    list.items.push({ line, row, value: line.list === 'bullet' || follows ? null : line.n, nested: [] });
  });
  return blocks;
}

/** A selection's two offsets, the first in the text first. */
export function noteEdges([anchor, focus]: NoteSpan): [from: number, to: number] {
  return anchor <= focus ? [anchor, focus] : [focus, anchor];
}

/** The line a drawn offset is on, and the offset its words start at. */
export function noteRowAt(rows: readonly Pick<NoteRow, 'runs'>[], at: number): { row: number; start: number } {
  let start = 0;
  for (const [row, line] of rows.entries()) {
    const next = start + noteLineText(line).length + 1;
    if (at < next || row === rows.length - 1) return { row, start };
    start = next;
  }
  return { row: 0, start: 0 };
}

/** The lines a selection reaches, those it only touches the start of included. */
export function touchedNoteRows(rows: readonly Pick<NoteRow, 'runs'>[], span: NoteSpan): number[] {
  const [from, to] = noteEdges(span);
  const first = noteRowAt(rows, from).row;
  const last = noteRowAt(rows, to).row;
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}

/** The lines a list command acts on: not one the selection only reaches the start of and, of several, not the blank ones. */
export function pickedNoteRows(rows: readonly Pick<NoteRow, 'runs'>[], span: NoteSpan): number[] {
  const [from, to] = noteEdges(span);
  const end = noteRowAt(rows, to);
  const last = to > from && to === end.start ? to - 1 : to;
  const picked = touchedNoteRows(rows, [from, last]);
  return picked.length === 1 ? picked : picked.filter((row) => noteLineText(rows[row]!).trim() !== '');
}

/** The kind of list all the picked lines share, null for plain lines, undefined when they differ. */
export function pickedNoteList(raw: string, span: NoteSpan): NoteListKind | null | undefined {
  const lines = parseNoteLines(raw);
  const [first, ...others] = pickedNoteRows(lines, span).map((row) => lines[row]!.list);
  return others.every((list) => list === first) ? first : undefined;
}

function withoutLeadingSpace(row: NoteRow): NoteRow['runs'] {
  return row.runs.map((run, i) => (i === 0 ? { ...run, text: run.text.trimStart() } : run));
}

/**
 * Makes the picked lines items of a list, or plain lines again. From the first picked line to the
 * end of its list the numbers go on from the item above, or from an item's own where none is above.
 */
export function setNoteList(raw: string, span: NoteSpan, kind: NoteListKind | null): string {
  const lines = parseNoteLines(raw);
  const picked = new Set(pickedNoteRows(lines, span));
  let next: number[] = [];
  let recount = false;
  const rows = lines.map((line, i): NoteRow => {
    const list = picked.has(i) ? kind : line.list;
    recount = picked.has(i) || (recount && list !== null);
    if (list === null) {
      next = [];
      return { runs: line.runs, list, level: 0, n: 0 };
    }
    const { level } = line;
    const own = line.list === 'number' ? line.n : 1;
    const n = recount ? (next[level] ?? own) : line.n;
    next = next.slice(0, level);
    if (list === 'number') next[level] = n + 1;
    return { runs: withoutLeadingSpace(line), list, level, n: list === 'number' ? Math.min(MAX_NUMBER, n) : 0 };
  });
  return serializeNoteLines(rows);
}

/** The first line after `row` that is not deeper than it: the lines between go where it goes. */
function endOfItem(rows: readonly NoteRow[], row: number): number {
  let end = row + 1;
  while (end < rows.length && rows[end]!.level > rows[row]!.level) end++;
  return end;
}

/** Moves the items a selection reaches, with those under the last, a level in (1) or out (-1); out of the first level they leave the list. */
export function shiftNoteItems(raw: string, span: NoteSpan, by: 1 | -1): string {
  const rows: NoteRow[] = parseNoteLines(raw);
  const touched = touchedNoteRows(rows, span);
  const first = touched[0]!;
  const head = rows[first]!;
  const above = rows[first - 1];
  const hasParent = above !== undefined && above.list !== null && above.level >= head.level;
  if (head.list === null || (by === 1 && !hasParent)) return raw;
  const end = endOfItem(rows, touched.at(-1)!);
  return serializeNoteLines(
    rows.map((row, i) => {
      if (i < first || i >= end || row.list === null) return row;
      if (row.level + by < 0) return { ...row, list: null };
      return { ...row, level: Math.min(MAX_NOTE_LEVEL, row.level + by) };
    }),
  );
}

export interface NoteIndent {
  /** The same notes when no item could move. */
  notes: string;
  moved: boolean;
  /** The level the first item is at now, from 1. */
  level: number;
  /** How many items under the selected ones moved with them. */
  carried: number;
}

/**
 * Indents by key: an item never leaves its list, and none moves while one of those that would move
 * is as far as it goes. Null when the selection reaches no list item.
 */
export function indentNoteItems(raw: string, span: NoteSpan, by: 1 | -1): NoteIndent | null {
  const lines = parseNoteLines(raw);
  const touched = touchedNoteRows(lines, span);
  const items = touched.filter((row) => lines[row]!.list !== null);
  if (items.length === 0) return null;
  const last = touched.at(-1)!;
  const level = lines[items[0]!]!.level + 1;
  const under = Array.from({ length: endOfItem(lines, last) - last - 1 }, (_, i) => last + 1 + i);
  const stuck =
    by === 1
      ? [...items, ...under].some((row) => lines[row]!.level >= MAX_NOTE_LEVEL)
      : items.some((row) => lines[row]!.level === 0);
  const notes = stuck ? raw : shiftNoteItems(raw, span, by);
  if (notes === raw) return { notes, moved: false, level, carried: 0 };
  const after = parseNoteLines(notes);
  const carried = after.filter((line, row) => row > last && line.level !== lines[row]!.level).length;
  return { notes, moved: true, level: level + by, carried };
}

const TYPED_MARKER = /^ *(?:[-*\u2022]|(?<number>\d{1,3})\.) $/;

/** The list a line starts when the text before the caret, just after a typed space, is a marker alone. */
export function typedNoteMarker(beforeCaret: string): { kind: NoteListKind; n: number } | null {
  const match = TYPED_MARKER.exec(beforeCaret.replaceAll('\u00a0', ' '));
  if (!match) return null;
  const number = match.groups?.number;
  return number === undefined ? { kind: 'bullet', n: 0 } : { kind: 'number', n: Number(number) || 1 };
}

/**
 * Numbers one line as its neighbors have it: on from the item above, else as the first of the list
 * right below, else as typed. The items below that ran on keep running on from it.
 */
export function numberNoteRow(rows: readonly NoteRow[], index: number, typed: number): NoteRow[] {
  const { level } = rows[index]!;
  const isDeeper = (row: NoteRow | undefined): boolean => row !== undefined && row.list !== null && row.level > level;
  const numberOf = (row: NoteRow | undefined): number | null =>
    row?.list === 'number' && row.level === level ? row.n : null;

  let above = index - 1;
  while (isDeeper(rows[above])) above--;
  let below = index + 1;
  while (isDeeper(rows[below])) below++;

  const prior = numberOf(rows[above]);
  let running = numberOf(rows[below]);
  let n = prior === null ? (running ?? typed) : prior + 1;
  const numbered = rows.slice();
  const give = (row: number): void => {
    numbered[row] = { ...rows[row]!, list: 'number', n: Math.min(MAX_NUMBER, n++) };
  };
  give(index);
  for (let row = below; running !== null && row < rows.length; row++) {
    if (isDeeper(rows[row])) continue;
    if (numberOf(rows[row]) !== running) break;
    give(row);
    running++;
  }
  return numbered;
}

function withoutStart(runs: NoteRow['runs'], length: number): NoteRow['runs'] {
  let left = length;
  return runs.flatMap((run) => {
    const text = run.text.slice(left);
    left = Math.max(0, left - run.text.length);
    return text ? [{ ...run, text }] : [];
  });
}

/** Turns the marker typed before the caret into a list item, or an item of the other kind. Null when there is none to turn. */
export function startNoteList(rows: readonly NoteRow[], caret: number): { notes: string; caret: number } | null {
  const { row, start } = noteRowAt(rows, caret);
  const line = rows[row];
  if (!line) return null;
  const typed = typedNoteMarker(noteLineText(line).slice(0, caret - start));
  if (!typed || typed.kind === line.list) return null;
  const item: NoteRow = { ...line, runs: withoutStart(line.runs, caret - start), list: typed.kind, n: 0 };
  const listed = rows.map((other, i) => (i === row ? item : other));
  const numbered = typed.kind === 'number' ? numberNoteRow(listed, row, typed.n) : listed;
  return { notes: serializeNoteLines(numbered), caret: start };
}

/** The number a line had typed before the words that are left of it, as in `3.` before an item's words. */
function numberTypedBefore(line: NoteRow | undefined, words: string): number | null {
  const all = line ? noteLineText(line) : '';
  if (!all.endsWith(words)) return null;
  const typed = /(?<=^ *)\d{1,3}(?=\.$)/.exec(all.slice(0, all.length - words.length));
  return Number(typed?.[0]) || null;
}

/**
 * Numbers the lists again after an edit in the field. An item below the edit that counted on still
 * does, over a blank line too. One with a number of its own keeps it, and so does all that comes
 * after the next paragraph with words.
 */
export function renumberNotes(before: string, after: string, caret: number): string {
  const old = parseNoteLines(before);
  const lines = parseNoteLines(after);
  const counted = countingOn(old);
  const gone = old.length - lines.length;

  const aboveCaret = displayedNotes(after).text.slice(0, caret).split('\n');
  // Lines were split or joined at a caret that is at a line's start: that line is already one below the edit.
  const below = gone !== 0 && aboveCaret.at(-1) === '' ? aboveCaret.length - 1 : aboveCaret.length;
  const settled = lines.findIndex((line, row) => row >= below && line.list === null && noteLineText(line).trim() !== '');

  const last: number[] = [];
  const numberFor = (line: NoteLine, row: number): number => {
    const words = noteLineText(line);
    const known = gone === 0 || row >= below;
    const was = known ? old[row + gone] : undefined;
    if (was?.list !== 'number') return numberTypedBefore(was, words) ?? line.n;
    if (words === '' || noteLineText(was) !== words) return line.n;
    if (!counted[row + gone] || (settled >= 0 && row > settled)) return was.n;
    const prior = last[line.level];
    if (prior === undefined || (line.n === 1 && prior >= was.n)) return 1;
    return Math.min(MAX_NUMBER, prior + 1);
  };

  return after
    .split('\n')
    .map((source, row) => {
      const line = lines[row]!;
      if (line.list === null) return source;
      last.length = Math.min(last.length, line.level + 1);
      if (line.list === 'bullet') return source;
      const n = numberFor(line, row);
      if (n === 1 || last[line.level] === n - 1) last[line.level] = n;
      return source.replace(/\d+/, String(n));
    })
    .join('\n');
}
