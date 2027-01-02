/** The space the one-slide stage keeps around the slide, and the scale that fits the slide in the rest. */

import { EDGE_LINES_GUTTER } from './edge-lines.ts';

/** Space kept left and right of the slide, px. */
const SIDE = 24;

/** The space left and right of the slide. The edge lines sit at the stage's left: the slide keeps clear of them on both sides, so it stays centred. A small card gives the slide its whole width. */
export function stageSide(edgeLines: boolean, smallCard = false): number {
  if (edgeLines) return Math.max(SIDE, EDGE_LINES_GUTTER);
  return smallCard ? 0 : SIDE;
}

interface Box {
  w: number;
  h: number;
}

export function fitScale(stage: Box, slide: Box, room: { top: number; bottom: number; side: number }): number {
  const across = (stage.w - 2 * room.side) / slide.w;
  const down = (stage.h - room.top - room.bottom) / slide.h;
  return Math.max(0.05, Math.min(across, down));
}
