import { createStore } from 'zustand/vanilla';
import type { UndoEntry } from './undo-stack.ts';

interface Offer {
  run: () => void;
  below: UndoEntry | null;
  above: UndoEntry | null;
  typed: boolean;
}

/** A notification can lend its action to the undo key without creating a redo step. */
export function makeUndoOffers() {
  const offers = createStore<Offer[]>(() => []);
  const remove = (run: () => void): void => offers.setState((items) => items.filter((item) => item.run !== run), true);
  return {
    add(run: () => void, below: UndoEntry | null): () => void {
      offers.setState((items) => [...items, { run, below, above: null, typed: false }], true);
      return () => remove(run);
    },
    type(): void {
      if (offers.getState().length) offers.setState((items) => items.map((item) => ({ ...item, typed: true })), true);
    },
    step(top: UndoEntry | null, redo: UndoEntry | null, held: (entry: UndoEntry) => boolean): void {
      if (!offers.getState().length) return;
      offers.setState((items) => items.flatMap((item) => {
        if (item.above) {
          if (item.above === redo) return [{ ...item, above: null, typed: false }];
          return held(item.above) ? [item] : [];
        }
        if (top === item.below || !top || (item.below && !held(item.below))) return [];
        return [{ ...item, above: top, typed: false }];
      }), true);
    },
    clear(): void {
      offers.setState([], true);
    },
    take(): boolean {
      const offer = offers.getState().findLast((item) => !item.typed && !item.above);
      if (!offer) return false;
      remove(offer.run);
      offer.run();
      return true;
    },
  };
}
