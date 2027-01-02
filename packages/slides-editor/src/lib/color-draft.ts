/**
 * What is typed in the color picker's hex and opacity fields: what the
 * picker shows meanwhile, and what leaving the field sets.
 */

import { uiFormat, uiText } from '../i18n/locale.ts';
import { rgbaToHex, toRgba, type Rgba } from '@openartifactsai/slides-core';
import { sameColor } from './colorspace.ts';

/** One stretch of typing in a field of the picker, until the field is left. */
export interface ColorDraft {
  field: 'hex' | 'opacity';
  text: string;
  /** The color set when it began; null: none was. */
  start: string | null;
  /** The last whole color typed, which the picker shows. */
  typed: Rgba | null;
}

const HEX_LENGTHS: readonly number[] = [3, 4, 6, 8];

const digitsOf = (text: string): string => text.trim().replace(/^#/, '');

/** Whether typed hex text can become a color by typing on. */
export function hexGoesOn(text: string): boolean {
  return /^[0-9a-f]{0,8}$/i.test(digitsOf(text));
}

/** The color of a hex code (the `#` may be missing); one with no opacity of its own takes `alpha`. */
export function readHex(text: string, alpha: number): Rgba | null {
  const digits = digitsOf(text);
  if (!hexGoesOn(text) || !HEX_LENGTHS.includes(digits.length)) return null;
  const rgba = toRgba(`#${digits}`);
  return rgba && (digits.length % 4 === 0 ? rgba : { ...rgba, a: alpha });
}

/** Typed "50", "50%" or "12.5 %" held to 0–100; null for anything else. */
export function readPercent(text: string): number | null {
  const digits = text.trim().replace(/%$/, '').trim();
  const number = /^[\d.]+$/.test(digits) ? Number(digits) : Number.NaN;
  return Number.isNaN(number) ? null : Math.min(100, number);
}

const unchanged = (a: string | null, b: string | null): boolean => a === b || sameColor(a, b);

/** The draft after `text` is typed into `field`. A color set elsewhere meanwhile starts it over. */
export function typeColor(draft: ColorDraft | null, field: ColorDraft['field'], text: string, value: string | null, alpha: number): ColorDraft {
  const goesOn = draft !== null && draft.field === field && unchanged(draft.start, value);
  const whole = field === 'hex' && digitsOf(text).length >= 6 ? readHex(text, alpha) : null;
  return { field, text, start: goesOn ? draft.start : value, typed: whole ?? (goesOn ? draft.typed : null) };
}

/** What leaving a field does. */
export interface LeftField {
  /** The color to set; null: none. */
  color: Rgba | null;
  /** What the field shows again, when its text was no color. */
  backTo: string | null;
}

/** Leaves a field whose picker stands at `at`, with the color `value` set. */
export function leaveColor(draft: ColorDraft, at: Rgba, value: string | null): LeftField {
  const stale = !unchanged(draft.start, value);
  if (draft.field === 'opacity') {
    const shown = Math.round(at.a * 100);
    const percent = readPercent(draft.text);
    if (percent === null) return { color: null, backTo: String(shown) };
    return { color: stale || percent === shown ? null : { ...at, a: percent / 100 }, backTo: null };
  }
  const shown = draft.typed ?? (value === null ? null : at);
  const code = shown ? rgbaToHex(shown).toUpperCase() : '';
  const read = readHex(draft.text, at.a);
  const next = read ?? draft.typed;
  const set = value !== null && next !== null && next.r === at.r && next.g === at.g && next.b === at.b && next.a === at.a;
  return { color: stale || set ? null : next, backTo: read || draft.text === code ? null : code };
}

/** What a screen reader hears when a field goes back to `backTo`. */
export function wentBackMessage(backTo: string): string {
  return backTo ? uiFormat`Not a color, so it went back to ${backTo}.` : uiText('Not a color, so the field stayed empty.');
}
