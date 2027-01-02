/**
 * Stickers drawn from marks (a picture of their own, or an icon) that just
 * came onto the board (placed here, by someone else, or by an undo), so
 * their view draws them in and moves them once. Stickers there when the
 * board loaded stay still, and so does a crowd that comes at once.
 */

import { create } from 'zustand';
import type { ElementId } from '@openartifactsai/whiteboard-core';
import { isPictureSticker } from '../lib/sticker-icon-picture.ts';
import { useBoard } from './board.ts';

/** More stickers than this in one change come still (a paste, an import). */
export const ARRIVAL_CROWD = 12;

interface StickerArrivals {
  ids: ReadonlySet<ElementId>;
}

export const useStickerArrivals = create<StickerArrivals>()(() => ({ ids: new Set() }));

// From the start: the first such sticker on a board with none has no view yet to start it.
useBoard.subscribe((state, previous) => {
  if (state.byId === previous.byId || previous.status !== 'ready') return;
  const fresh: ElementId[] = [];
  for (const [id, element] of state.byId) {
    if (!previous.byId.has(id) && isPictureSticker(element)) fresh.push(id);
  }
  if (fresh.length === 0 || fresh.length > ARRIVAL_CROWD) return;
  useStickerArrivals.setState(({ ids }) => ({ ids: new Set([...ids, ...fresh]) }));
});

/** Whether a sticker is still arriving. */
export function useStickerArriving(id: ElementId): boolean {
  return useStickerArrivals((state) => state.ids.has(id));
}

/** A sticker finished arriving. */
export function stickerArrived(id: ElementId): void {
  const { ids } = useStickerArrivals.getState();
  if (!ids.has(id)) return;
  const next = new Set(ids);
  next.delete(id);
  useStickerArrivals.setState({ ids: next });
}
