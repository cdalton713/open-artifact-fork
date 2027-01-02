/** What the speaker notes field decides without the page: what an input stores, where a caret goes, where its strip fits. */

import {
  drawnNoteSpan,
  noteEdges,
  noteLineText,
  noteRowAt,
  parseNoteLines,
  plainNoteSpaces,
  renumberNotes,
  serializeNoteLines,
  startNoteList,
  storedNoteSpan,
  type NoteRow,
  type NoteSpan,
  type NotesState,
} from '@openartifactsai/slides-core';
import { uiFormat } from '../i18n/locale.ts';
import { placeFloatingAcross } from './floating.ts';

/** An input the browser has already made in the field. */
export interface NotesInput {
  type: string;
  data: string | null;
  span: NoteSpan;
}

export interface NotesAfterInput extends NotesState {
  /** The notes with the marker as typed, when it has just become a list. */
  typed?: string;
}

const isCaret = ([anchor, focus]: NoteSpan): boolean => anchor === focus;

/** The notes after an input: a marker typed at a line's start becomes a list, and numbers follow the lines around them. */
export function notesAfterInput(before: string, rows: readonly NoteRow[], input: NotesInput): NotesAfterInput {
  const { span } = input;
  const notes = serializeNoteLines(rows);
  const typedSpace = input.type === 'insertText' && (input.data === ' ' || input.data === '\u00a0');
  if (typedSpace && isCaret(span)) {
    const list = startNoteList(rows, span[0]);
    if (list) return { notes: list.notes, span: [list.caret, list.caret], typed: notes };
  }
  const numbered = rows.some((row) => row.list === 'number');
  return { notes: numbered ? renumberNotes(before, notes, span[1]) : notes, span };
}

/** True with the caret before the first letter of a list item. */
export function caretStartsItem({ notes, span }: NotesState): boolean {
  if (!isCaret(span)) return false;
  const rows = parseNoteLines(notes);
  const { row, start } = noteRowAt(rows, span[0]);
  return rows[row]!.list !== null && span[0] === start;
}

/** Where a selection goes when the notes were changed elsewhere: it stays with the words it was beside. */
export function spanAfterOutsideEdit(before: NotesState, notes: string): NoteSpan {
  const old = plainNoteSpaces(before.notes);
  const next = plainNoteSpaces(notes);
  let kept = 0;
  while (kept < old.length && old[kept] === next[kept]) kept++;
  const [anchor, focus] = storedNoteSpan(before.notes, before.span);
  const moved = (at: number): number => (at <= kept ? at : Math.max(kept, at + next.length - old.length));
  return drawnNoteSpan(notes, [moved(anchor), moved(focus)]);
}

/** Words picked in a slide's notes, as they are stored. */
export interface NotesPick {
  /** The notes, with plain spaces. */
  notes: string;
  from: number;
  to: number;
}

export function notesPickOf({ notes, span }: NotesState): NotesPick {
  const [from, to] = noteEdges(storedNoteSpan(notes, span));
  return { notes: plainNoteSpaces(notes), from, to };
}

/** The picked words and where they start: none once the notes have changed. */
export function pickedNoteWords({ notes, from, to }: NotesPick, now: string): { text: string; at: number } {
  return { text: notes === plainNoteSpaces(now) ? notes.slice(from, to) : '', at: from };
}

/** The place in the whole notes of an offset in what is shown of them without the blank lines around. */
export function placeInWholeNotes(notes: string, shown: string, at: number): number {
  const start = Math.max(0, plainNoteSpaces(notes).indexOf(plainNoteSpaces(shown)));
  const [stored] = storedNoteSpan(shown, [at, at]);
  return drawnNoteSpan(notes, [start + stored, start + stored])[0];
}

/** The offset just past the notes' last letter. */
export function endOfNotes(notes: string): number {
  return parseNoteLines(notes).reduce((total, line) => total + noteLineText(line).length + 1, -1);
}

/** What is read out after an item is indented by key: its level, and how many items under it went along. */
export function listLevelWords(level: number, carried: number): string {
  if (carried === 0) return uiFormat`List level ${level}`;
  return carried === 1 ? uiFormat`List level ${level}. ${carried} item under it moved too.` : uiFormat`List level ${level}. ${carried} items under it moved too.`;
}

const STRIP_GAP = 8;

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Where the format strip goes: centered over the selected words, or under them when the window has no room above. */
export function placeNoteStrip(words: Box, strip: { width: number; height: number }, windowWidth: number): { left: number; top: number } {
  const above = words.top - STRIP_GAP - strip.height;
  return {
    left: placeFloatingAcross(words.left + words.width / 2, strip.width, 0, windowWidth),
    top: Math.round(above < STRIP_GAP ? words.top + words.height + STRIP_GAP : above),
  };
}
