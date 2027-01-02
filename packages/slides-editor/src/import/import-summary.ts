/** The lines of the import summary: what the deck lost on the way in, and what it still holds. */

import { uiLocale } from '@openartifactsai/ui/language';
import { uiFormat, uiText } from '../i18n/locale.ts';
import { importMessages, type ImportMessage } from './import-messages.ts';
import type { ImportSummaryNote } from './import-model.ts';

/** At most this many slides are named in a line, and this many fonts in the summary. */
const NAMED_MAX = 8;

const FONT_NAME_MAX = 40;
const ODD_IN_FONT_NAME = /[^ _\-\p{N}\p{L}\p{M}]/u;

/** Nothing was lost here: the deck holds more than it shows. */
const STILL_INSIDE: ReadonlySet<ImportMessage> = new Set(['crop', 'trim', 'chartValues', 'retained', 'unused']);

export interface ImportOutcomeFacts {
  notes: readonly ImportSummaryNote[];
  /** The deck had no room for all of the file's layouts. */
  layoutsOmitted: boolean;
  /** Pictures and videos that could not be stored. */
  uploadFailures: number;
  /** A sound could not be stored. */
  soundLost: boolean;
  /** Numbers of the slides someone else had written before the import came to them. */
  alreadyThere: readonly number[];
}

function withSlides(what: string, slides: readonly number[]): string {
  if (slides.length === 0) return what;
  if (slides.length > NAMED_MAX) return uiFormat`${what} (${slides.length} slides)`;
  const numbers = [...slides].sort((a, b) => a - b).map(String);
  const list = new Intl.ListFormat(uiLocale(), { type: 'conjunction' }).format(numbers);
  return numbers.length === 1 ? uiFormat`${what} (slide ${list})` : uiFormat`${what} (slides ${list})`;
}

type CommentNote = Extract<ImportSummaryNote, { key: 'comment' }>;
type FontNote = Extract<ImportSummaryNote, { key: 'substitution' }>;
type LossNote = Exclude<ImportSummaryNote, CommentNote | FontNote>;

const nameable = (font: string): boolean => font !== '' && [...font].length <= FONT_NAME_MAX && !ODD_IN_FONT_NAME.test(font);

function commentLine({ slide, author, text }: CommentNote): string {
  const where = uiFormat`Slide ${slide}`;
  return `${author ? `${where}, ${author}` : where}: \u201c${text}\u201d`;
}

/** Most pressing first: slides and files that are missing, losses, what the deck still holds, fonts, then the comments one by one. */
export function importSummary({ notes, layoutsOmitted, uploadFailures, soundLost, alreadyThere }: ImportOutcomeFacts): string[] {
  const comments: CommentNote[] = [];
  const fonts: FontNote[] = [];
  const losses: LossNote[] = [];
  for (const note of notes) {
    if (note.key === 'comment') comments.push(note);
    else if (note.key === 'substitution') fonts.push(note);
    else losses.push(soundLost && note.key === 'audio' ? { key: 'audio', slides: [] } : note);
  }
  if (layoutsOmitted && !losses.some((note) => note.key === 'layouts')) losses.push({ key: 'layouts', slides: [] });

  const lines: string[] = [];
  const add = (group: readonly LossNote[]): void => {
    for (const note of group) lines.push(withSlides(importMessages[note.key](), note.slides));
  };
  if (alreadyThere.length > 0) lines.push(withSlides(uiText('Slides that were already in the deck weren\u2019t replaced'), alreadyThere));
  if (uploadFailures > 0) {
    lines.push(uploadFailures === 1
      ? uiText('1 image, video, or font couldn\u2019t be uploaded')
      : uiFormat`${uploadFailures} images, videos, or fonts couldn\u2019t be uploaded`);
  }
  add(losses.filter((note) => note.key !== 'comments' && !STILL_INSIDE.has(note.key)));
  add(losses.filter((note) => STILL_INSIDE.has(note.key)));
  if (soundLost && !losses.some((note) => note.key === 'audio')) lines.push(importMessages.audio());
  const named = fonts.filter(({ from }) => nameable(from)).slice(0, NAMED_MAX);
  for (const { from, to } of named) lines.push(uiFormat`The font \u201c${from}\u201d is replaced by ${to}`);
  const unnamed = fonts.length - named.length;
  if (unnamed === 1) lines.push(uiText('1 font not named here is replaced'));
  else if (unnamed > 1) lines.push(uiFormat`${unnamed} fonts not named here are replaced`);
  add(losses.filter((note) => note.key === 'comments'));
  lines.push(...comments.map(commentLine));
  return lines;
}
