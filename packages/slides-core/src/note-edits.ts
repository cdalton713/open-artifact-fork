/** Edits to a selection in the speaker notes: emphasis, and words put in, taken out or moved. */

import { noteEdges, noteRowAt, renumberNotes } from './note-lists.ts';
import { noteLineText, parseNoteLines, serializeNoteLines, type NoteRow, type NoteRun, type NoteSpan } from './notes.ts';

export type NoteMark = 'bold' | 'italic';

/** Notes and a caret or selection in them, as offsets of the drawn text. */
export interface NotesState {
  notes: string;
  span: NoteSpan;
}

function sliceRuns(runs: readonly NoteRun[], from: number, to = Infinity): NoteRun[] {
  let start = 0;
  return runs.flatMap((run) => {
    const text = run.text.slice(Math.max(0, from - start), Math.max(0, to - start));
    start += run.text.length;
    return text ? [{ ...run, text }] : [];
  });
}

/** Each line with the part of its words that is in the selection. */
function pickedParts(rows: readonly NoteRow[], span: NoteSpan): { row: NoteRow; from: number; to: number }[] {
  const [from, to] = noteEdges(span);
  let start = 0;
  return rows.map((row) => {
    const { length } = noteLineText(row);
    const part = { row, from: Math.min(length, Math.max(0, from - start)), to: Math.min(length, Math.max(0, to - start)) };
    start += length + 1;
    return part;
  });
}

/** Which marks all the selected words have. The spaces between them do not count. */
export function noteMarks(raw: string, span: NoteSpan): Record<NoteMark, boolean> {
  const runs = pickedParts(parseNoteLines(raw), span).flatMap(({ row, from, to }) => sliceRuns(row.runs, from, to));
  const words = runs.filter((run) => run.text.trim() !== '');
  const whole = (mark: NoteMark): boolean => words.length > 0 && words.every((run) => run[mark]);
  return { bold: whole('bold'), italic: whole('italic') };
}

/** Marks all the selected words, or takes the mark off when all of them have it. */
export function toggleNoteMark(raw: string, span: NoteSpan, mark: NoteMark): string {
  const on = !noteMarks(raw, span)[mark];
  const rows = pickedParts(parseNoteLines(raw), span).map(({ row, from, to }) => ({
    ...row,
    runs: [
      ...sliceRuns(row.runs, 0, from),
      ...sliceRuns(row.runs, from, to).map((run) => ({ ...run, [mark]: on })),
      ...sliceRuns(row.runs, to),
    ],
  }));
  return serializeNoteLines(rows);
}

/** Plain text as lines that look like the words the caret is in. */
export function plainNoteRows(raw: string, caret: number, text: string): NoteRow[] {
  const rows = parseNoteLines(raw);
  const { row, start } = noteRowAt(rows, caret);
  const { runs } = rows[row]!;
  const beside = sliceRuns(runs, 0, caret - start).at(-1) ?? runs[0];
  return text.split('\n').map((line) => ({
    runs: line ? [{ text: line, bold: beside?.bold, italic: beside?.italic }] : [],
    list: null,
    level: 0,
    n: 0,
  }));
}

/** Lines put into a list become items like the one they go into; numbered lines keep their number among bullets. */
function asItems(target: NoteRow, incoming: readonly NoteRow[]): NoteRow[] {
  let n = target.n;
  return incoming
    .filter((row) => noteLineText(row).trim() !== '')
    .map((row, i) => {
      const level = target.level + row.level;
      if (row.level > 0) return { ...row, level };
      if (target.list === 'number') return { ...row, list: 'number', level, n: i === 0 ? n : ++n };
      return { ...row, list: row.list ?? 'bullet', level };
    });
}

/**
 * Puts lines in place of the selection; with none, takes it out. The first line joins the words
 * before the selection and the last those after it, unless it is the item of a list put among plain lines.
 */
export function insertNoteRows(raw: string, span: NoteSpan, incoming: readonly NoteRow[]): NotesState {
  const rows = parseNoteLines(raw);
  const [from, to] = noteEdges(span);
  const first = noteRowAt(rows, from);
  const last = noteRowAt(rows, to);
  const target = rows[first.row]!;
  const head = sliceRuns(target.runs, 0, from - first.start);
  const tail = sliceRuns(rows[last.row]!.runs, to - last.start);

  const added = target.list === null ? [...incoming] : asItems(target, incoming);
  const opening = added[0];
  const middle: NoteRow[] = [];
  if (!opening) {
    middle.push({ ...target, runs: head });
  } else if (target.list !== null || opening.list === null) {
    middle.push({ ...target, runs: [...head, ...opening.runs] }, ...added.slice(1));
  } else {
    if (head.length > 0) middle.push({ ...target, runs: head });
    middle.push(...added);
  }

  const end = middle.at(-1)!;
  const caretRows = [...rows.slice(0, first.row), ...middle];
  const caret = caretRows.reduce((total, row) => total + noteLineText(row).length + 1, -1);
  if (target.list !== null || end.list === null) middle[middle.length - 1] = { ...end, runs: [...end.runs, ...tail] };
  else if (tail.length > 0) middle.push({ ...target, runs: tail });

  const notes = serializeNoteLines([...rows.slice(0, first.row), ...middle, ...rows.slice(last.row + 1)]);
  return { notes: renumberNotes(raw, notes, caret), span: [caret, caret] };
}

/** Moves or copies the selected words to a place outside the selection. Null when the place is inside it. */
export function moveNoteSpan(raw: string, span: NoteSpan, place: number, copy: boolean): NotesState | null {
  const [from, to] = noteEdges(span);
  if (from === to || (place >= from && place <= to)) return null;
  const rows = parseNoteLines(raw);
  const parts = pickedParts(rows, span).slice(noteRowAt(rows, from).row, noteRowAt(rows, to).row + 1);
  const moved = parts.map(({ row, from: start, to: end }): NoteRow => {
    const runs = sliceRuns(row.runs, start, end);
    return parts.length === 1 ? { runs, list: null, level: 0, n: 0 } : { ...row, runs };
  });
  if (copy) return insertNoteRows(raw, [place, place], moved);
  const left = insertNoteRows(raw, span, []).notes;
  const at = place > to ? place - (to - from) : place;
  return insertNoteRows(left, [at, at], moved);
}
