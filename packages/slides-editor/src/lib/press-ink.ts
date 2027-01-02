/**
 * What a press lands on when the things under it draw little: the letters of
 * a text, a line that ran out of its box, the see-through part of a picture.
 * Everything here works on plain numbers; `stage/press-through.ts` measures.
 */

import type { Rect } from '@openartifactsai/slides-core';

/** Words larger than this are decoration: what lies over them keeps the press. */
export const DECORATION_SIZE = 128;
/** Alpha (of 255) up to which a pixel counts as empty. */
export const CLEAR_ALPHA = 5;
/** A picture over this share of the slide is a backdrop. */
const BACKDROP_SHARE = 0.9;
/** The size an image without one of its own reports. */
const UNSIZED = { w: 300, h: 150 };

export interface Size {
  w: number;
  h: number;
}

/** A point, usually measured from the middle of a line or a box. */
export interface Spot {
  x: number;
  y: number;
}

/** How far around a press, in screen px, ink still counts as pressed. */
export function inkReach(pointer: string): number {
  return pointer === 'touch' ? 8 : 3;
}

/** How far from its stroke, in screen px, a line is still pressed. */
export function strokeReach(pointer: string): number {
  if (pointer === 'touch') return 16;
  return pointer === 'pen' ? 10 : 6;
}

/** True for words a press on their letters reaches through what lies over them. */
export function wordsTakePress(words: { size: number; locked: boolean; editing: boolean }): boolean {
  return words.editing || (!words.locked && words.size <= DECORATION_SIZE);
}

/** How a run of text sits around its baseline, in its own px: the line's content area, and the band its letters keep to. */
export interface LineShape {
  above: number;
  below: number;
  /** The band of ink, both measured up from the baseline. */
  inkTop: number;
  inkBottom: number;
}

type Measured = Pick<TextMetrics, 'fontBoundingBoxAscent' | 'fontBoundingBoxDescent' | 'actualBoundingBoxAscent' | 'actualBoundingBoxDescent'>;

/** The shape of a line of `text`: letters reach no higher than a capital, and what hangs under the baseline doesn't count. */
export function lineShape(text: Measured, capital: Pick<TextMetrics, 'actualBoundingBoxAscent'>): LineShape {
  return {
    above: text.fontBoundingBoxAscent,
    below: text.fontBoundingBoxDescent,
    inkTop: Math.min(text.actualBoundingBoxAscent, capital.actualBoundingBoxAscent),
    inkBottom: Math.max(0, -text.actualBoundingBoxDescent),
  };
}

/** True when a point `up` px over the baseline is in the band of the letters. */
export function inLetters(up: number, line: LineShape, slack = 0): boolean {
  return up >= line.inkBottom - slack && up <= line.inkTop + slack;
}

/** True when a point is on the letters of a line `width` px long; `from` starts at the middle of the line, y down. */
export function onLetters(from: Spot, width: number, line: LineShape, slack: number): boolean {
  if (Math.abs(from.x) > width / 2) return false;
  return inLetters((line.above - line.below) / 2 - from.y, line, slack);
}

/** True when a point is anywhere on a line: its whole line height, and a line's thickness past either end. */
export function onLine(from: Spot, width: number, line: LineShape, lineHeight: number, slack: number): boolean {
  const thick = line.above + line.below;
  return Math.abs(from.x) <= width / 2 + thick && Math.abs(from.y) <= Math.max(thick, lineHeight) / 2 + slack;
}

/** The distance from a height to the middle of the nearest of these lines. */
export function nearestLine(y: number, lines: readonly { top: number; height: number }[]): number {
  return lines.reduce((least, line) => Math.min(least, Math.abs(line.top + line.height / 2 - y)), Infinity);
}

/** True when a point is on a border that is drawn; `at` starts at the middle of the box, `borders` go top, right, bottom, left. */
export function onBorder(at: Spot, box: Size, borders: readonly number[], slack: number): boolean {
  const inside = [box.h / 2 + at.y, box.w / 2 - at.x, box.h / 2 - at.y, box.w / 2 + at.x];
  return borders.some((width, side) => width > 0 && inside[side]! - width <= slack);
}

/**
 * Where an image of `natural` size is painted in its box, for the fits and
 * positions that can be followed. Null when they can't: such an image counts
 * as drawn all over.
 */
export function paintedImage(box: Size, natural: Size, fit: string, position: string): Rect | null {
  const spot = position.split(' ').map((part) => (part.endsWith('%') ? Number(part.slice(0, -1)) / 100 : NaN));
  if (natural.w === UNSIZED.w && natural.h === UNSIZED.h) return null;
  const [across, down] = [box.w / natural.w, box.h / natural.h];
  const even = Math.abs(across / down - 1) < 0.02;
  const zoom = fit === 'cover' ? Math.max(across, down) : fit === 'contain' ? Math.min(across, down) : fit === 'fill' && even ? across : 0;
  const [w, h] = [natural.w * zoom, natural.h * zoom];
  if (!(w * h > 0 && w * h < Infinity) || spot.length !== 2 || !spot.every((share) => share >= 0)) return null;
  return { x: (box.w - w) * spot[0]!, y: (box.h - h) * spot[1]!, w, h };
}

const covers = (outer: Rect, inner: Rect): boolean =>
  inner.x - outer.x >= -1 && inner.y - outer.y >= -1 && outer.x + outer.w - inner.x - inner.w >= -1 && outer.y + outer.h - inner.y - inner.h >= -1;

/** What shows of a picture in a frame that crops it. */
export function shownPart(picture: Rect, frame: Rect | null): Rect {
  return frame && covers(picture, frame) ? frame : picture;
}

/**
 * True when a picture keeps a press on its see-through part. A backdrop never
 * does; any other keeps it when nothing is drawn under it there, or only what
 * holds it (`'holder'`) or is larger all around.
 */
export function pictureKeepsPress(picture: Rect, slide: Rect, under: Rect | 'holder' | null): boolean {
  if (picture.w * picture.h >= BACKDROP_SHARE * slide.w * slide.h) return false;
  if (under === null || under === 'holder') return true;
  return covers(under, picture) && !covers(picture, under);
}

/** True when the bounds of a line are large enough to lie in the way of a press that misses its stroke. */
export function boundsInTheWay(bounds: Size, reach: number): boolean {
  return bounds.w > reach && bounds.h > reach && Math.hypot(bounds.w, bounds.h) > 2 * reach;
}
