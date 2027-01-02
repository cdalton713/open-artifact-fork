import { uiLocale } from '@openartifactsai/editor-kit/language';
import { pageOf, type Canvas } from '@openartifactsai/design-core';
import type { SaveRefusal } from '@openartifactsai/editor-kit';
import { uiFormat, uiText } from '../i18n/locale.ts';
import { noteBounds, rotatedNoteBounds } from './notes.ts';
/**
 * The notice an export shows when artboards that fill the window are taller
 * than what they show: their frame is exported whole, so the file ends with
 * blank space.
 */

/** Blank space below the content, px, from which an export mentions it. */
export const BLANK_TAIL_NOTICE = 400;

/** An artboard exported with blank space below its content. */
export interface BlankTail {
  name: string;
  /** px of frame below the content. */
  tail: number;
}

/** Whether an artboard's export would end with blank space worth a notice. */
export function blankTail(frameHeight: number, contentBottom: number): number | null {
  const tail = frameHeight - contentBottom;
  return contentBottom > 0 && tail >= BLANK_TAIL_NOTICE ? tail : null;
}

/** A length rounded to the nearest 10 px. */
const about = (px: number): number => Math.round(px / 10) * 10;

/** The notice for artboards that end with blank space; `null` when none does. */
export function blankTailNotice(tails: readonly BlankTail[]): string | null {
  if (!tails.length) return null;
  if (tails.length === 1) return `“${tails[0]!.name}”’s frame is about ${about(tails[0]!.tail)} px taller than its content, so the file ends with that much blank space.`;
  const px = about(Math.max(...tails.map((item) => item.tail)));
  const who = tails.length > 3 ? uiFormat`${tails.length} artboards` : new Intl.ListFormat('en', { style: 'narrow', type: 'conjunction' }).format(tails.map((item) => `\u201c${item.name}\u201d`));
  return `${who} have frames taller than their content (by up to about ${px} px), so each ends with blank space in the file.`;
}

/** Names joined as the editor's language joins a list ("A, B and C"). */
const fontList = (names: readonly string[]): string => new Intl.ListFormat(uiLocale('en'), { style: 'long', type: 'conjunction' }).format(names);

/** How many fonts a note names before it counts the rest. */
const NAMED_FONTS = 4;

/** The note for fonts a picture could not draw in, so a stand-in font took over some text. */
export function fontSubstitutionNote(families: readonly string[]): string {
  if (!families.length) return uiText('Some text in this export may be in a substitute font: one of the design\u2019s web fonts could not be used.');
  const named = families.length > NAMED_FONTS ? families.slice(0, NAMED_FONTS - 1) : families;
  const rest = families.length - named.length;
  const list = rest ? [...named, rest === 1 ? uiText('1 other font') : uiFormat`${rest} other fonts`] : named;
  return uiFormat`Couldn\u2019t fully use ${fontList(list)}, so some text may appear in a substitute font.`;
}

/** The note for web fonts a file could not carry: their text keeps its look only online. */
export function fontsLeftOutNote(families: readonly string[]): string {
  if (!families.length) return uiText('Some web fonts couldn\u2019t be included in the file. Text in them shows as designed only while online.');
  return families.length === 1
    ? uiFormat`The font ${families[0]} couldn\u2019t be included in the file. Its text keeps that typeface only while online.`
    : uiFormat`The fonts ${fontList(families)} couldn\u2019t be included in the file. Their text keeps those typefaces only while online.`;
}

/**
 * The toast that sums up what an export could not do as asked: the first
 * note, how many more the Details dialog lists and, when some are about
 * fonts, how many.
 */
export function exportNotesTitle(notes: readonly string[], fontNotes = 0): string | null {
  if (!notes.length) return null;
  const more = notes.length - 1;
  if (!more) return uiFormat`Export notes: ${notes[0]}`;
  if (fontNotes < 1) return uiFormat`Export notes: ${notes[0]} (+${more} more)`;
  return more === 1
    ? uiFormat`Export notes: ${notes[0]} (+${more} more, about fonts)`
    : uiFormat`Export notes: ${notes[0]} (+${more} more, ${Math.min(fontNotes, more)} about fonts)`;
}

/** Names in quotes, joined as a short list in the editor's language. */
const quoted = (names: readonly string[]): string => new Intl.ListFormat(uiLocale('en'), { style: 'narrow', type: 'conjunction' }).format(names.map((name) => `\u201c${name}\u201d`));

/** An artboard an export of every page could not put in the file. */
export interface MissingBoard {
  page: string;
  pageName: string;
}

/** The note for artboards missing from an export of every page; `null` when none is. */
export function missingBoardsNote(missing: readonly MissingBoard[]): string | null {
  if (!missing.length) return null;
  const pages = new Map(missing.map((board) => [board.page, board.pageName]));
  const count = missing.length;
  const names = quoted([...pages.values()].slice(0, 3));
  if (pages.size > 3) return uiFormat`${count} artboards on ${pages.size} pages aren\u2019t in the file, among them pages ${names}. Try exporting those pages one at a time.`;
  if (pages.size > 1) return uiFormat`${count} artboards on ${names} aren\u2019t in the file. Try exporting those pages one at a time.`;
  return count === 1
    ? uiFormat`1 artboard on ${names} isn\u2019t in the file. Try exporting that page by itself.`
    : uiFormat`${count} artboards on ${names} aren\u2019t in the file. Try exporting that page by itself.`;
}

/** How far content may run past a frame before an export mentions it, px. */
const OVERFLOW_TOLERANCE = 4;

export const overflowsFrame = (contentHeight: number, frameHeight: number): boolean => contentHeight - frameHeight > OVERFLOW_TOLERANCE;

/** The note for artboards whose content the file cuts off at the frame; `null` when none is. */
export function clippedNote(names: readonly string[], kind: 'png' | 'pdf'): string | null {
  const count = names.length;
  if (!count) return null;
  if (count === 1) return kind === 'png'
    ? uiFormat`\u201c${names[0]}\u201d runs past its frame, so the PNG stops at the frame.`
    : uiFormat`\u201c${names[0]}\u201d runs past its frame, so the PDF keeps one page.`;
  if (count > 3) return kind === 'png'
    ? uiFormat`${count} artboards run past their frames, so each PNG stops at its frame.`
    : uiFormat`${count} artboards run past their frames, so the PDF keeps one page each.`;
  return kind === 'png'
    ? uiFormat`${quoted(names)} run past their frames, so each PNG stops at its frame.`
    : uiFormat`${quoted(names)} run past their frames, so the PDF keeps one page each.`;
}

interface Box { x: number; y: number; w: number; h: number }

const overlap = (a: Box, b: Box): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** How many notes (section areas apart) and frameless pieces lie on top of the exported artboards. */
export function coveringCount(canvas: Canvas, exported: readonly string[]): number {
  const frames = exported.flatMap((path) => {
    const entry = canvas.boards[path];
    return entry && !entry.frameless ? [{ ...entry, page: pageOf(canvas, entry) }] : [];
  });
  const covers = (page: string | null, box: Box): boolean => frames.some((frame) => frame.page === page && overlap(frame, box));
  const notes = Object.values(canvas.notes).filter((note) => note.kind !== 'section' && covers(pageOf(canvas, note), rotatedNoteBounds(note, noteBounds(note))));
  const pieces = Object.entries(canvas.boards).filter(([path, entry]) => entry.frameless && !exported.includes(path) && covers(pageOf(canvas, entry), entry));
  return notes.length + pieces.length;
}

export function coveringNote(count: number): string | null {
  if (!count) return null;
  return count === 1
    ? uiText('1 item lying on top of an artboard isn\u2019t in the file.')
    : uiFormat`${count} items lying on top of an artboard aren\u2019t in the file.`;
}

/** Why an export of every page cannot start yet; `null` when it can. */
export function exportBlocker(state: { cropping: boolean; editing: boolean }): string | null {
  if (state.cropping) return uiText('Finish or cancel the crop, then try again.');
  return state.editing ? uiText('Finish what you\u2019re editing on the canvas, then try again.') : null;
}

/** What to do about a file the host did not save. */
export type UnsavedAnswer =
  /** The file is made: offer to save it again. */
  | { kind: 'offer'; message: string }
  /** Asking again would not help: say why. */
  | { kind: 'say'; message: string }
  /** There is no save to ask: leave the file with the person. */
  | { kind: 'handover' };

export function unsavedAnswer(refusal: SaveRefusal | 'cancelled', name: string, bytes: number): UnsavedAnswer {
  const extension = name.slice(name.lastIndexOf('.'));
  switch (refusal) {
    case 'cancelled':
    case 'not_saved':
    case 'rate_limited':
      return { kind: 'offer', message: uiFormat`${name} is ready to save.` };
    case 'withheld':
      return { kind: 'say', message: uiText('Downloads aren\u2019t available to you for this artifact.') };
    case 'rejected_extension':
      return { kind: 'say', message: uiFormat`Files ending in ${extension} can\u2019t be downloaded here.` };
    case 'extension_not_enabled':
      return { kind: 'say', message: uiFormat`Files ending in ${extension} can\u2019t be downloaded here yet.` };
    case 'too_large': {
      const size = (Math.ceil((bytes / 1_048_576) * 10) / 10).toLocaleString(uiLocale('en'), { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false });
      return { kind: 'say', message: uiFormat`${name} (${size} MB) is too large to download here.` };
    }
    case 'no_host_save':
    case 'host_unavailable':
      return { kind: 'handover' };
  }
}
