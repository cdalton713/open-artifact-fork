/** The range of slides typed in a download dialog, how it is put right, and what is wrong with it. */

import { uiFormat } from '../i18n/locale.ts';

/** The two fields as they read. */
export interface RangeText {
  from: string;
  to: string;
}

/**
 * The fields once the person leaves them: a whole number becomes that of the nearest slide, and a range the wrong way
 * round closes on the field changed last. What is no whole number stays as typed.
 */
export function settledRange({ from, to }: RangeText, changed: keyof RangeText, count: number): RangeText {
  const nearest = (typed: string): number | null => (/^[+-]?\d+$/.test(typed.trim()) ? Math.min(count, Math.max(1, Number(typed))) : null);
  const ends = { from: nearest(from), to: nearest(to) };
  if (ends.from !== null && ends.to !== null && ends.from > ends.to) ends.from = ends.to = ends[changed];
  return { from: ends.from === null ? from : String(ends.from), to: ends.to === null ? to : String(ends.to) };
}

/** Read out when the fields were put right. */
export function rangeWords({ from, to }: { from: number; to: number }): string {
  return from === to ? uiFormat`Range set to slide ${from}.` : uiFormat`Range set to slides ${from} to ${to}.`;
}

export interface TypedRange {
  /** The slides asked for, 1-based and inclusive. */
  range?: { from: number; to: number };
  /** `misread`: a number that is not of a slide. `skipped`: slides that a download leaves out, all of them. */
  problem: 'misread' | 'skipped' | null;
  /** The fields to put right. */
  wrong: { from: boolean; to: boolean };
}

const slideNumber = (typed: string, count: number): number | null => {
  const text = typed.trim();
  const n = /^\d+$/.test(text) ? Number(text) : 0;
  return n >= 1 && n <= count ? n : null;
};

/** Reads the two fields; `downloads` tells whether a slide, by its number, goes into a file. */
export function typedRange(from: string, to: string, count: number, downloads: (slide: number) => boolean): TypedRange {
  const first = slideNumber(from, count);
  const last = slideNumber(to, count);
  if (first === null || last === null) return { problem: 'misread', wrong: { from: first === null, to: last === null } };
  if (first > last) return { problem: 'misread', wrong: { from: false, to: true } };
  const range = { from: first, to: last };
  for (let slide = first; slide <= last; slide += 1) {
    if (downloads(slide)) return { range, problem: null, wrong: { from: false, to: false } };
  }
  return { range, problem: 'skipped', wrong: { from: true, to: true } };
}

/** Where the person is when a range turns out wrong. */
export interface Attention {
  /** The window has the focus. */
  here: boolean;
  /** Focusing a field raises a keyboard on the screen. */
  touch: boolean;
  /** What has the focus: nothing (a blank part of the page or the dialog), the download button, or something else. */
  on: 'nothing' | 'download' | 'other';
}

/** Whether the focus goes to the field to put right. Elsewhere the person is busy, and the problem is only read out. */
export function takesFocus({ here, touch, on }: Attention): boolean {
  return here && !touch && on !== 'other';
}
