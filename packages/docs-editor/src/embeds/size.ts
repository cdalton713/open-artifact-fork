/** How big an artifact shows in the page, and what dragging its edges makes of that. Pure; in the text's own pixels. */

export interface Size {
  width: number;
  height: number;
}

export const LEAST_WIDTH = 240;
export const LEAST_HEIGHT = 120;
export const MOST_HEIGHT = 2000;
/** This near to the size it would have by itself, a side goes back to it. */
const NEAR = 8;

const between = (value: number, least: number, most: number): number => Math.round(Math.min(most, Math.max(least, value)));

/** `set`: the width written in the link, 0 for none. `widest`: the room the text has. */
export const shownWidth = (set: number, widest: number): number => (set ? Math.min(Math.max(set, LEAST_WIDTH), widest) : widest);

/** `natural`: the height its page asks for. */
export const shownHeight = (set: number, natural: number): number => between(set || natural, LEAST_HEIGHT, MOST_HEIGHT);

export type Side = 'width' | 'height' | 'both';

/** The sides a drag of `by` sets on a box that was `start` big; 0 goes back to following the text or the page. */
export function resized(start: Size, by: { x: number; y: number }, side: Side, { widest, natural }: { widest: number; natural: number }): Partial<Size> {
  const next: Partial<Size> = {};
  if (side !== 'height') {
    const width = between(start.width + by.x, LEAST_WIDTH, widest);
    if (widest - width >= NEAR) next.width = width;
    else if (widest - start.width >= NEAR) next.width = 0;
  }
  if (side !== 'width') {
    const height = between(start.height + by.y, LEAST_HEIGHT, MOST_HEIGHT);
    next.height = Math.abs(shownHeight(0, natural) - height) < NEAR ? 0 : height;
  }
  return next;
}
