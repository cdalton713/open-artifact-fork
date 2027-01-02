/**
 * Pieces of slides that cannot be shown whose notice the person closed. They
 * are remembered by what they hold for as long as the page is open: the
 * notice stays away while only these are left, and comes back with a piece
 * not seen before.
 */

import { create } from 'zustand';

interface ClosedNotices {
  parts: ReadonlySet<string>;
  close(parts: readonly string[]): void;
}

export const useClosedNotices = create<ClosedNotices>()((set) => ({
  parts: new Set(),
  close(parts) {
    set((state) => ({ parts: new Set([...state.parts, ...parts]) }));
  },
}));

/** Whether a slide holds a piece whose notice was not closed. */
export function hasUnclosedPart(parts: readonly string[], closed: ReadonlySet<string>): boolean {
  return parts.some((part) => !closed.has(part));
}
