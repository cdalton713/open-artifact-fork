/**
 * Link cards showing their page, from outside their view: which ones show
 * it, and how the keyboard goes into one. Return on such a card goes into
 * its page (or to the question over it) instead of opening its link; Escape
 * in the page comes back to the card.
 */

import type { ElementId } from '@openartifactsai/whiteboard-core';
import { create } from 'zustand';
import { useSelection } from '../state/selection.ts';

/** The link cards showing their page now. */
export const useLiveCards = create<{ live: ReadonlySet<ElementId> }>()(() => ({ live: new Set() }));

const cards = new Map<ElementId, () => void>();

/** Registers card `id` while it shows its page; `goIn` hands the page, or the question over it, the keyboard. */
export function registerLiveCard(id: ElementId, goIn: () => void): () => void {
  cards.set(id, goIn);
  useLiveCards.setState({ live: new Set(cards.keys()) });
  return () => {
    if (cards.get(id) !== goIn) return;
    cards.delete(id);
    useLiveCards.setState({ live: new Set(cards.keys()) });
  };
}

/** Whether link card `id` shows its page. */
export function isLiveCard(id: ElementId): boolean {
  return cards.has(id);
}

/** Goes into card `id`'s page from the keyboard: selects it alone first. `false` when it shows none. */
export function enterCard(id: ElementId): boolean {
  const goIn = cards.get(id);
  if (goIn === undefined) return false;
  useSelection.getState().select([id]);
  goIn();
  return true;
}
