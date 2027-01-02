/** The slide on screen in the inline view (see lib/inline-view.ts), and how far its builds have played. */

import { create } from 'zustand';
import type { DeckPlace } from '../lib/inline-steps.ts';

interface InlineViewState {
  current: string | null;
  /** Steps played on it; null while it rests, as every slide does until somebody steps, with all its builds shown. */
  done: number | null;
  /** The last step was just played: draw what it brings in or takes away moving. */
  animate: boolean;
  /** Reached by stepping back: what ends on the slide has ended. */
  seen: boolean;
  /** A show in the page around it takes the steps. */
  walked: boolean;
  /** Shows a slide at rest. */
  show(id: string | null): void;
  /** Steps to a place of the deck. */
  step(place: DeckPlace, direction: 1 | -1): void;
}

export const useInlineView = create<InlineViewState>()((set) => ({
  current: null,
  done: null,
  animate: false,
  seen: false,
  walked: false,
  show(current) {
    set({ current, done: null, animate: false, seen: false });
  },
  step({ id, done }, direction) {
    set((state) => ({
      current: id,
      done,
      animate: direction > 0 && id === state.current && state.done !== null && done === state.done + 1,
      seen: direction < 0,
    }));
  },
}));
