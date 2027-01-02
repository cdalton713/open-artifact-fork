/** The room a list's markers take beside its words, from how wide the browser draws them. */

import { isBulletMarker, numberMarker } from '@openartifactsai/slides-core';

/** Measures markers in the font a list draws them in. */
export interface MarkerRuler {
  /** How far the font reaches above its baseline, px. */
  ascent: number;
  /** The width of a marker as drawn, figures all as wide as each other. */
  drawn(text: string): number;
  /** The width of a number in the widest font a reader of the file may see it in. */
  widest(text: string): number;
}

/** A marker that stands outside the words, with its text as it is drawn. */
export interface OutsideMarker {
  type: string;
  text: string;
}

export interface MarkerSpan {
  /** The widest marker with the space after it. */
  drawn: number;
  /** The widest number alone; 0 in a list without numbers. */
  number: number;
}

/** The dot, ring and square of a list are drawn from the font's height, not from its letters. */
const symbolSpan = (ascent: number): number => Math.floor((Math.round(ascent) * 2) / 3) + 7;

export function markerSpan(markers: readonly OutsideMarker[], ruler: MarkerRuler): MarkerSpan {
  let drawn = 0;
  const numbers = new Set<string>();
  for (const { type, text } of markers) {
    if (isBulletMarker(type)) drawn = Math.max(drawn, symbolSpan(ruler.ascent));
    else if (numberMarker(type)) numbers.add(text);
    else if (text) drawn = Math.max(drawn, ruler.drawn(text));
  }
  let number = 0;
  // Every figure takes the same width, so the longest numbers are the widest.
  const longest = Math.max(0, ...Array.from(numbers, (text) => text.length));
  for (const text of numbers) {
    if (text.length < longest && /\d/.test(text)) continue;
    drawn = Math.max(drawn, ruler.drawn(`${text} `));
    number = Math.max(number, ruler.widest(text));
  }
  return { drawn, number };
}

/** The deepest indent PowerPoint takes, px. */
const DEEPEST = 8064;
/** Office draws numbers a little wider than the browser. */
const NUMBER_ROOM = 1.1;
/** Space kept between a marker without a number and the words, in font sizes. */
const MARKER_GAP = 0.06;

/**
 * How far a list's markers hang to the left of its words. `gutter` is the padding the list keeps for them, and all they
 * get in a list whose lines are set one by one.
 */
export function markerHanging(gutter: number, { drawn, number }: MarkerSpan, size: number, lineByLine: boolean): number {
  const needed = number ? Math.max(gutter, drawn, NUMBER_ROOM * number) : drawn ? drawn + MARKER_GAP * size : gutter;
  return Math.min(needed, lineByLine ? gutter : DEEPEST);
}

/** What the markers of lines hang into in a text that is no list, px. */
export const LINE_MARKER_ROOM = 54;

/** The size of a marker in percent of the words after it, within what PowerPoint takes; undefined for one of their size. */
export function markerPercent(marker: number, words: number): number | undefined {
  const percent = words > 0 ? (marker / words) * 100 : 100;
  return Number.isFinite(percent) && Math.abs(percent - 100) >= 0.5 ? Math.min(400, Math.max(25, percent)) : undefined;
}
