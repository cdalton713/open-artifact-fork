/** Speaker notes set on the pages that follow a slide in a PDF. */

import { FIT_FLOOR } from '@openartifactsai/slides-core';
import { paginate, wrapLines } from './notes.ts';

/** What the pages hold at the usual size of the text. */
export interface NotesRoom {
  width: number;
  /** Lines on the first page, below the slide, and on each of the others. */
  firstLines: number;
  perPage: number;
  maxPages: number;
}

export interface NotesPage {
  lines: string[];
  /** The size of its text, as a share of the usual one. */
  scale: number;
}

export interface NotesLayout {
  pages: NotesPage[];
  /** The notes run past the pages there may be. */
  cut: boolean;
}

const SCALE_STEP = 0.05;

/** The text that comes after its first `count` lines. */
function textAfter(text: string, lines: readonly string[], count: number): string {
  let at = 0;
  for (const line of lines.slice(0, count)) {
    const words = line.trimStart();
    at = words ? text.indexOf(words, at) + words.length : text.indexOf('\n', at) + 1;
  }
  return text.slice(at).trimStart();
}

/** Notes on pages: the last page there may be takes all that is left, set smaller, and gives up what does not fit then. */
export function layOutNotes(notes: string, { width, firstLines, perPage, maxPages }: NotesRoom, measure: (text: string) => number): NotesLayout {
  const text = notes.replace(/\r\n?/g, '\n');
  const lines = wrapLines(text, width, measure);
  const { pages, cut } = paginate(lines, firstLines, perPage, maxPages);
  const plain = pages.map((page) => ({ lines: page, scale: 1 }));
  if (!cut) return { pages: plain, cut };
  const before = pages.slice(0, -1).reduce((sum, page) => sum + page.length, 0);
  const rest = textAfter(text, lines, before);
  const room = pages.length === 1 ? firstLines : perPage;
  let scale = 1;
  let last = lines.slice(before);
  while (last.length * scale > room && scale > FIT_FLOOR.ratio) {
    scale = Math.max(FIT_FLOOR.ratio, scale - SCALE_STEP);
    last = wrapLines(rest, width / scale, measure);
  }
  return { pages: [...plain.slice(0, -1), { lines: last.slice(0, Math.floor(room / scale)), scale }], cut };
}
