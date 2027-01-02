/** Where several pictures or videos dropped into an artboard go, and how large they are. */

const SHARE_OF_BOARD = 0.6;
const LEAST_WIDTH = 48;
const STEP = 24;

interface Size {
  w: number;
  h: number;
}

/** A file's size inside an artboard: at most 60% of its width (never capped below 48), keeping its shape. */
export function sizeInBoard(natural: Size, boardWidth: number): Size {
  const w = Math.max(1, Math.round(Math.min(natural.w, Math.max(LEAST_WIDTH, boardWidth * SHARE_OF_BOARD))));
  return { w, h: Math.max(1, Math.round((natural.h * w) / Math.max(1, natural.w))) };
}

/**
 * One axis of a stack of `total` items around `point`: the whole stack stays inside `board` when it can, and the
 * steps close up when it has little room.
 */
function along(point: number, size: number, board: number, index: number, total: number): number {
  const room = Math.max(0, board - size);
  const step = Math.min(STEP, room / Math.max(1, total - 1));
  const first = Math.max(0, Math.min(point - size / 2, room - (total - 1) * step));
  return Math.round(first + index * step);
}

/** The corner of item `index` of `total`, centred on `point` (all relative to the artboard). */
export function stackedSpot(point: { x: number; y: number }, size: Size, board: Size, index: number, total: number): { x: number; y: number } {
  return { x: along(point.x, size.w, board.w, index, total), y: along(point.y, size.h, board.h, index, total) };
}
