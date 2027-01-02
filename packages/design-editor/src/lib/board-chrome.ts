import type { BoardEntry, Canvas, Rect } from '@openartifactsai/design-core';

/** Earliest framed board measured from the top left. The upper board wins ties. */
export function firstCover(canvas: Canvas, files: readonly string[]): string | undefined {
  let name: string | undefined;
  let best = Infinity;
  let top = Infinity;
  for (const file of files) {
    const board = canvas.boards[file];
    if (!board || board.frameless) continue;
    const rank = board.x + board.y;
    if (rank > best || (rank === best && board.y >= top)) continue;
    top = board.y;
    best = rank;
    name = file;
  }
  return name;
}

/** A partial preview must still have enough rows for a landscape cover. */
export function topRows({ w, h }: Pick<Rect, 'w' | 'h'>, pixels: number): number | undefined {
  const rows = Math.floor(pixels / w);
  if (rows >= h || rows * 16 < 9 * w) return;
  return rows;
}

/** Available space for a title above a framed artboard in canvas units. */
export function titleSpace(board: BoardEntry, neighbours: readonly Rect[]): number {
  let room = Infinity;
  for (const other of neighbours) {
    if (board.x < other.x + other.w && other.x < board.x + board.w) {
      const distance = board.y - other.y - other.h;
      if (distance >= 0) room = Math.min(room, distance);
    }
  }
  return room;
}

export interface BoardCaption {
  room: number;
  pixels: number;
  compact: boolean;
  card: boolean;
  active: boolean;
  image: 'absent' | 'current' | 'stale';
  finding: boolean;
}

export function captionPlacement({ room, pixels, compact, card, active, image, finding }: BoardCaption) {
  if (room >= 28) return 'above';
  if (compact && card && pixels >= 48 && image !== 'current') return 'inside';
  if (active || (compact && (image !== 'current' || finding))) return 'backed';
  return 'hidden';
}

/**
 * Whether an artboard shows its title and the controls in it. Prototype view
 * shows a screen, not the canvas: its own bars name and drive the screen, so
 * the title only comes up there to be renamed.
 */
export function titleShows(path: string, inPrototype: boolean, renaming: string | null): boolean {
  return !inPrototype || renaming === path;
}
