/** What goes into the speaker notes from a paste or a drop: emphasis and lists stay, and a link leaves its address. */

import { insertNoteRows, noteEdges, noteLineText, noteRowAt, parseNoteLines, plainNoteRows, type NoteRow, type NotesState } from '@openartifactsai/slides-core';
import { normalizeLinkAddress } from './link-address.ts';
import { noteTokens, type ItemMark, type NoteLook, type NoteNode } from './notes-dom.ts';

const PLAIN: ItemMark = { list: null, level: 0, n: 0 };
const NUMBER_MARKER = /^\s*(\d{1,3})[.)]/;

/** The address of a link to the web or to a mailbox. Others lead nowhere from the notes. */
function linkedAddress({ href }: NoteLook): string | null {
  return href !== null && /^(?:https?|mailto):/i.test(href) ? normalizeLinkAddress(href) : null;
}

interface PastedRow extends NoteRow {
  heading: boolean;
}

/** One line of pasted words being read. */
class PastedLine {
  readonly row: PastedRow;
  private marker = '';
  private link: { href: string; words: string } | null = null;

  constructor(mark: ItemMark) {
    this.row = { ...mark, runs: [], heading: false };
  }

  add(text: string, look: NoteLook): void {
    if (look.marker) {
      this.marker += text;
      return;
    }
    const before = noteLineText(this.row);
    const spaced = look.verbatim ? text : text.replace(/[ \t\n\r\f]+/g, ' ');
    const words = !look.verbatim && (before === '' || before.endsWith(' ')) ? spaced.trimStart() : spaced;
    if (!words) return;
    const href = linkedAddress(look);
    if (href !== (this.link?.href ?? null)) this.endLink();
    if (href !== null) this.link = { href, words: (this.link?.words ?? '') + words };
    this.row.runs.push({ text: words.replaceAll('\u00a0', ' '), ...(look.bold ? { bold: true } : {}), ...(look.italic ? { italic: true } : {}) });
    this.row.heading ||= look.heading;
  }

  /** Writes the address after the words of a link, unless the words are the address. */
  private endLink(): void {
    const words = this.link?.words.trim();
    if (this.link && words !== this.link.href && `mailto:${words}` !== this.link.href) {
      const last = this.row.runs.at(-1)!;
      const spaces = last.text.slice(last.text.trimEnd().length);
      this.row.runs[this.row.runs.length - 1] = { ...last, text: last.text.trimEnd() };
      this.row.runs.push({ text: ` (${this.link.href})${spaces}` });
    }
    this.link = null;
  }

  end(): PastedRow {
    this.endLink();
    const last = this.row.runs.at(-1);
    if (last) last.text = last.text.trimEnd();
    const number = this.row.list === 'bullet' ? NUMBER_MARKER.exec(this.marker) : null;
    return number ? { ...this.row, list: 'number', n: Number(number[1]) } : this.row;
  }
}

/** Pasted markup as lines of notes. Null when it holds a table or says no more than its plain text. */
export function notesFromMarkup<N extends NoteNode<N>>(body: N): NoteRow[] | null {
  const rows: PastedRow[] = [];
  const items: ItemMark[] = [];
  let line: PastedLine | null = null;
  let linked = false;
  const endLine = (): void => {
    if (line) rows.push(line.end());
    line = null;
  };
  for (const token of noteTokens(body)) {
    if (token.kind === 'words') {
      const { text, look } = token;
      linked ||= linkedAddress(look) !== null;
      for (const [i, part] of (look.verbatim ? text.split('\n') : [text]).entries()) {
        if (i > 0) endLine();
        if (i === 0 && !line && part.trim() === '') continue;
        line ??= new PastedLine(items.at(-1) ?? PLAIN);
        line.add(part, look);
      }
    } else if (token.kind === 'break') {
      line ??= new PastedLine(items.at(-1) ?? PLAIN);
      if (token.ends) endLine();
    } else if (token.kind === 'edge') {
      if (token.table) return null;
      endLine();
    } else if (token.kind === 'item') {
      items.push(token.mark);
    } else if (token.kind === 'itemEnd') {
      items.pop();
    }
  }
  endLine();
  const rich = linked || rows.some((row) => row.list !== null || row.runs.some((run) => run.bold || run.italic) || (row.heading && rows.length > 1));
  if (!rich) return null;
  return rows.map(({ heading, ...row }) => (heading && rows.length > 1 ? { ...row, runs: row.runs.map((run) => ({ ...run, bold: true })) } : row));
}

const MARKDOWN_LINK = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;

/**
 * Plain text as lines of notes. Lines written as list items become items, the first one only at a
 * line's start. Emphasis is read where the text came with no other form (`marked`).
 */
export function notesFromPlain(raw: string, caret: number, plain: string, marked: boolean): NoteRow[] {
  const text = plain.replace(/\r\n?/g, '\n');
  const spelled = marked ? text.replace(MARKDOWN_LINK, (_, words: string, href: string) => (words === href ? href : `${words} (${href})`)) : text;
  const rows = parseNoteLines(spelled);
  const target = parseNoteLines(raw);
  const atStart = caret === noteRowAt(target, caret).start;
  const literal = plainNoteRows(raw, caret, spelled);
  const listed = rows.some((row, i) => row.list !== null && (i > 0 || atStart));
  const bold = marked && rows.some((row) => row.runs.some((run) => run.bold));
  if (!listed && !bold) return literal;
  return rows.map((row, i) => (i === 0 && row.list !== null && !atStart ? literal[0]! : row));
}

/** The first `length` letters, not ending inside an emoji. */
function cutWords(text: string, length: number): string {
  const cut = text.slice(0, Math.max(0, length));
  return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/** What a paste carries: lines read from its markup when there are any, and its plain text. */
export interface PastedNotes {
  rows: readonly NoteRow[] | null;
  plain: string;
  /** The plain text is all there was, so emphasis marks in it are meant. */
  marked: boolean;
}

/** Puts a paste in place of the selection. What does not fit loses its look first, then its end. */
export function pasteNotes({ notes, span }: NotesState, { rows, plain, marked }: PastedNotes, limit: number): { state: NotesState; cut: boolean } {
  const cap = Math.max(limit, notes.length);
  if (rows) {
    const state = insertNoteRows(notes, span, rows);
    if (state.notes.length <= cap) return { state, cut: false };
  }
  const [from] = noteEdges(span);
  let text = cutWords(plain, cap);
  for (;;) {
    const state = insertNoteRows(notes, span, notesFromPlain(notes, from, text, marked));
    const over = state.notes.length - cap;
    if (over <= 0 || text === '') return { state, cut: text.length < plain.length };
    text = cutWords(text, text.length - over);
  }
}
