/**
 * Where a comment sits on a slide. A point on an element is kept as its share
 * of the element's box, so the pin goes along when the element moves or
 * changes size; a pin stays on the slide, and on its element where it can.
 *
 * All values are slide pixels.
 */

import type { Rect } from '@openartifactsai/slides-core';

export interface Spot {
  x: number;
  y: number;
}

/** A point's share of a box, across and down (0 to 1). */
export type Share = [number, number];

/** How far inside the slide's and the element's edges a pin stays. */
const EDGE_ROOM = 8;
/** An anchor with neither a point nor an element shows this far in from the slide's top-right corner. */
const CORNER = 48;

/** `at` between two edges, {@link EDGE_ROOM} clear of both; halfway when they are too close for that. */
function between(at: number, start: number, length: number): number {
  const room = Math.min(EDGE_ROOM, length / 2);
  return Math.min(start + length - room, Math.max(start + room, at));
}

/** `spot` moved inside each box in turn: the last one wins where they disagree. */
export function keepInside(spot: Spot, ...boxes: Rect[]): Spot {
  return boxes.reduce((at, box) => ({ x: between(at.x, box.x, box.w), y: between(at.y, box.y, box.h) }), spot);
}

/** The share of `box` a point takes, to 4 decimals. */
export function shareOf(box: Rect, spot: Spot): Share {
  const along = (at: number, start: number, length: number): number =>
    length > 0 ? Math.round(Math.min(1, Math.max(0, (at - start) / length)) * 1e4) / 1e4 : 0;
  return [along(spot.x, box.x, box.w), along(spot.y, box.y, box.h)];
}

/** True for a share read back from a stored anchor. */
export function isShare(value: unknown): value is Share {
  return Array.isArray(value) && value.length === 2 && value.every((part) => typeof part === 'number' && part >= 0 && part <= 1);
}

/** The part of `box` inside `limit`, or null when they share no area. */
function overlap(box: Rect, limit: Rect): Rect | null {
  const x = Math.max(box.x, limit.x);
  const y = Math.max(box.y, limit.y);
  const w = Math.min(box.x + box.w, limit.x + limit.w) - x;
  const h = Math.min(box.y + box.h, limit.y + limit.h) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

/**
 * The part of an element a comment is offered on: what shows of it on the
 * slide, inside `view` (the stretch of the stage between its toolbars). An
 * element wholly beside the slide is offered where it is. Null when nothing
 * of it is in view.
 */
export function clipTarget(box: Rect, page: Rect, view: Rect | null): Rect | null {
  const shown = overlap(box, page) ?? box;
  return view ? overlap(shown, view) : shown;
}

/** What a pin's place is read from. */
export interface PlacedAnchor {
  x?: number;
  y?: number;
  at?: Share;
}

/**
 * Where an anchor's pin goes: its share of the element's box as drawn now,
 * else the point it was made at, else the top-right corner of what shows of
 * the element, else the slide's corner. `box` is null when its element is not drawn.
 */
export function pinSpot(anchor: PlacedAnchor, page: Rect, box: Rect | null): Spot {
  if (box && anchor.at) return keepInside({ x: box.x + anchor.at[0] * box.w, y: box.y + anchor.at[1] * box.h }, page, box);
  if (anchor.x !== undefined && anchor.y !== undefined) return keepInside({ x: anchor.x, y: anchor.y }, page);
  if (box) return keepInside({ x: box.x + box.w, y: box.y }, page, box);
  return { x: page.x + page.w - CORNER, y: page.y + CORNER };
}
