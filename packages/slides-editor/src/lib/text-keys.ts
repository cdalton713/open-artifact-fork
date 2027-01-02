/**
 * The text keys: ⇧⌘X strikethrough (also Alt+Shift+5 off Apple platforms),
 * ⇧⌘7 / ⇧⌘8 numbered and bulleted lists, ⇧⌘. / ⇧⌘, bigger and smaller text,
 * and ⇧⌘L / ⇧⌘E / ⇧⌘R / ⇧⌘J to align the text (Ctrl instead of ⌘ off Apple
 * platforms). Keys are read by the physical key where Shift changes the
 * typed character.
 */

import { FONT_SIZE_RANGE } from '@openartifactsai/slides-core';
import { shortcutLetter } from '@openartifactsai/ui/keys';
import type { ModifiedKey } from './shortcut-keys.ts';

/** Sizes the size menus offer and the size keys step through, in px. */
const SIZE_RUNS: readonly (readonly [from: number, to: number, step: number])[] = [
  [10, 20, 2],
  [24, 32, 4],
  [40, 48, 8],
  [64, 72, 8],
  [96, 120, 24],
  [160, 200, 40],
];
export const COMMON_SIZES: readonly number[] = SIZE_RUNS.flatMap(([from, to, step]) => Array.from({ length: (to - from) / step + 1 }, (_, i) => from + i * step));

export { FONT_SIZE_RANGE };

/** ⌘ on Apple platforms, Ctrl elsewhere, held with Shift and without Option. */
function shiftCommand(event: ModifiedKey, apple: boolean): boolean {
  if (!event.shiftKey || event.altKey) return false;
  return apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

/** ⌘U: underline. */
export function isUnderlineKey(event: ModifiedKey, apple: boolean): boolean {
  if (event.shiftKey || event.altKey || shortcutLetter(event) !== 'u') return false;
  return apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

/** ⌘B: bold. */
export function isBoldKey(event: ModifiedKey, apple: boolean): boolean {
  if (event.shiftKey || event.altKey || shortcutLetter(event) !== 'b') return false;
  return apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

/** ⇧⌘X, or Alt+Shift+5 off Apple platforms: strikethrough. */
export function isStrikeKey(event: ModifiedKey & { code?: string }, apple: boolean): boolean {
  if (shiftCommand(event, apple)) return shortcutLetter(event) === 'x';
  return !apple && event.shiftKey && event.altKey && !event.metaKey && !event.ctrlKey && event.code === 'Digit5';
}

/** ⇧⌘7 a numbered list, ⇧⌘8 a bulleted one. */
export function listKey(event: ModifiedKey & { code?: string }, apple: boolean): 'ol' | 'ul' | null {
  if (!shiftCommand(event, apple)) return null;
  if (event.code === 'Digit7') return 'ol';
  if (event.code === 'Digit8') return 'ul';
  return null;
}

/** ⇧⌘. one size up, ⇧⌘, one size down. */
export function textSizeKey(event: ModifiedKey & { code?: string; keyCode?: number }, apple: boolean): 1 | -1 | null {
  if (!shiftCommand(event, apple)) return null;
  if (event.code === 'Period' || event.keyCode === 190 || event.key === '.' || event.key === '>') return 1;
  if (event.code === 'Comma' || event.keyCode === 188 || event.key === ',' || event.key === '<') return -1;
  return null;
}

/** Enter that only breaks the line, in a table cell, a list item or a text box: with Shift or Alt. `shift` is Shift as the person meant it. */
export function breaksLine(event: ModifiedKey, shift: boolean): boolean {
  return event.key === 'Enter' && !event.metaKey && !event.ctrlKey && (event.altKey || shift);
}

export type KeyedAlign = 'left' | 'center' | 'right' | 'justify';

const ALIGN_LETTERS: Readonly<Record<string, KeyedAlign>> = { l: 'left', e: 'center', r: 'right', j: 'justify' };

/** ⇧⌘L left, ⇧⌘E center, ⇧⌘R right, ⇧⌘J justified. */
export function textAlignKey(event: ModifiedKey, apple: boolean): KeyedAlign | null {
  return (shiftCommand(event, apple) && ALIGN_LETTERS[shortcutLetter(event) ?? '']) || null;
}

/** The keys go smaller than the size field does. */
const KEYED_SIZE_MIN = 2;

/**
 * The next font size from `size` in `direction`: the next common size, or a
 * quarter more or less beyond the largest one, or a pixel more or less below
 * the smallest; kept within `min`–`max` and never a step the wrong way.
 */
export function stepFontSize(size: number, direction: 1 | -1, min: number = KEYED_SIZE_MIN, max: number = FONT_SIZE_RANGE.max): number {
  const largest = COMMON_SIZES[COMMON_SIZES.length - 1]!;
  let next: number;
  if (direction > 0 && size < COMMON_SIZES[0]!) next = Math.floor(size) + 1;
  else if (direction > 0) next = COMMON_SIZES.find((common) => common > size) ?? Math.round(size * 1.25);
  else if (size > largest) next = Math.max(largest, Math.round(size / 1.25));
  else next = [...COMMON_SIZES].reverse().find((common) => common < size) ?? Math.ceil(size) - 1;
  const bounded = Math.min(max, Math.max(min, next));
  return direction > 0 ? Math.max(size, bounded) : Math.min(size, bounded);
}

/** The sizes a size menu lists: the common ones and `also`, within `min`–`max`, smallest first. */
export function sizeChoices(also: ReadonlyArray<number | undefined>, min: number = FONT_SIZE_RANGE.min, max: number = FONT_SIZE_RANGE.max): number[] {
  const all = new Set<number>([...COMMON_SIZES, ...also.filter((n): n is number => n !== undefined)]);
  return [...all].filter((n) => n >= min && n <= max).sort((a, b) => a - b);
}

/** The size typed in a size field ("px" allowed), to one decimal and within range: null for an empty field, undefined for what is no size. */
export function typedSize(typed: string): number | null | undefined {
  const text = typed.normalize('NFKC').trim().toLowerCase();
  if (text === '') return null;
  const px = Number(text.replace(/\s*px?$/, ''));
  if (!Number.isFinite(px) || px <= 0) return undefined;
  return Math.min(FONT_SIZE_RANGE.max, Math.max(FONT_SIZE_RANGE.min, Math.round(px * 10) / 10));
}
