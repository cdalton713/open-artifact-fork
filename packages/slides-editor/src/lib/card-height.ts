/**
 * A frame just put on a slide takes the height of what it shows, once: these are how long to wait for the artifact to
 * say it, and what the frame then becomes. Only a frame still at a size it was put on with is changed.
 */

import { SLIDE_HEIGHT, SLIDE_WIDTH, type Rect } from '@openartifactsai/slides-core';
import { fillsSlide, FRAME_SIZES, type SlideObject } from './card-place.ts';

/** How long after a frame is put on its height may still change: the artifact has to open first. */
export const HEIGHT_WAIT_MS = 30_000;

const foot = (): number => SLIDE_HEIGHT - 40;
const GAP = 48;
const LOWEST = 140;
/** A frame grows to this much of its height at most. */
const MOST = 1.4;
/** Less of a change than this is not worth making. */
const SLACK = 0.98;
const WIDE = 1664;

/** How long a height must stand before it counts. "As high as there is room" (`null`) may be said before the content is in. */
export const heightStands = (height: number | null): number => (height ? 750 : 3000);

export const isFreshFrame = (rect: Rect): boolean => FRAME_SIZES.some(({ w, h }) => rect.w === w && rect.h === h);

export interface FrameContent {
  /** What the artifact asked for; `null` or 0 for as high as there is room. */
  height: number | null;
  /** The height it has now, inside the frame's edge. */
  shown: number;
}

/** The frame fitted to its content among the slide's other objects, or null to leave it. */
export function fitFrame(rect: Rect, content: FrameContent, others: readonly SlideObject[]): Rect | null {
  if (!isFreshFrame(rect)) return null;
  const wanted = content.height ? Math.max(LOWEST, rect.h + content.height + 2 - content.shown) : Infinity;
  if (wanted < rect.h * SLACK) {
    const h = Math.round(wanted);
    return { ...rect, y: rect.y + Math.round((rect.h - h) / 2), h };
  }
  if (content.height && content.height <= content.shown) return null;

  const near = others.filter((other) => !fillsSlide(other.rect));
  const room = (x: number, w: number): number => Math.min(
    foot(),
    ...near.filter(({ rect: o }) => o.x < x + w && x < o.x + o.w && o.y >= rect.y + rect.h).map(({ rect: o }) => o.y - GAP),
  ) - rect.y;
  const tall = near.find(({ live, rect: o }) => live === 'artifact' && o.y === rect.y && o.h > o.w && o.h > rect.h);
  if (tall) return tall.rect.h <= room(rect.x, rect.w) ? { ...rect, h: tall.rect.h } : null;

  const high = (space: number): number => Math.round(Math.max(rect.h, Math.min(wanted, rect.h * MOST, space)));
  if (wanted > rect.h * MOST && !others.some((other) => other.live)) {
    const wide = { ...rect, x: (SLIDE_WIDTH - WIDE) / 2, w: WIDE, h: high(room((SLIDE_WIDTH - WIDE) / 2, WIDE)) };
    if (near.every(({ rect: o }) => o.x >= wide.x + wide.w || o.x + o.w <= wide.x || o.y >= wide.y + wide.h || o.y + o.h <= wide.y)) return wide;
  }
  const h = high(room(rect.x, rect.w));
  return h > rect.h ? { ...rect, h } : null;
}
