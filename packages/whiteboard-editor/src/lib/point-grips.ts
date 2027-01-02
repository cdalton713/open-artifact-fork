/** The round grips on an arrow's points: its ends and, on a straight or curved one, its middle. */

import type { Point } from './camera.ts';

/** Sizes in screen pixels: the grip as drawn, and the area that takes a press with a mouse and with a finger. */
export const POINT_GRIP_PX = { drawn: 10, hit: 24, hitTouch: 40 } as const;

/** How wide the press area of each grip on `points` is: with a mouse it shrinks on a short arrow, so that the grips leave each other room. */
export function pointGripHitPx(points: readonly Point[], zoom: number, coarse: boolean): number {
  if (coarse) return POINT_GRIP_PX.hitTouch;
  const spread = (of: (point: Point) => number): number => Math.max(...points.map(of)) - Math.min(...points.map(of));
  const apart = points.length === 0 ? 0 : Math.max(spread((point) => point.x), spread((point) => point.y));
  return Math.max(POINT_GRIP_PX.drawn, Math.min(POINT_GRIP_PX.hit, (apart * zoom) / 2));
}
