/**
 * How wide the comment cards are. A person widens one by an edge (`use-card-edges.tsx`), and from then on every card
 * and composer in this browser opens that wide, as far as there is room. Lengths are pixels of the layer the cards are
 * drawn in, whose left edge is at 0; `surface` is how wide it is.
 */
import { create } from 'zustand';
import { storedJson } from '../stash.ts';

/** Kept free between a card and the sides of its surface. */
export const CARD_MARGIN = 8;
/** How far an arrow key moves a card's edge. */
export const EDGE_STEP = 16;
/** …and with Shift held. */
export const EDGE_LEAP = 64;

export type CardEdge = 'left' | 'right';

export interface Span {
  left: number;
  width: number;
}

const between = (value: number, least: number, most: number): number => Math.max(least, Math.min(value, most));

export const widestCard = (surface: number): number => Math.max(0, surface - CARD_MARGIN * 2);

/** The room for a card beside `pin`, `gap` from it, on the side that has more. */
export const roomBeside = (pin: Span, gap: number, surface: number): number =>
  Math.max(pin.left, surface - pin.left - pin.width) - gap - CARD_MARGIN;

/**
 * How wide a card opens: its `own` width, or the one the person `chose` as far as `room` goes. Only a surface narrower
 * than the card makes it narrower than its own.
 */
export const openingWidth = (own: number, chose: number, surface: number, room = Infinity): number =>
  Math.min(Math.max(own, Math.min(chose, room)), widestCard(surface));

/**
 * `card` with one edge taken `by` pixels to the right, the other where it was. It gets no narrower than its `own` width
 * and stays on the surface; `null` when that leaves it as it is.
 */
export function moveEdge(card: Span, edge: CardEdge, by: number, own: number, surface: number): Span | null {
  const free = edge === 'right' ? surface - card.left - card.width : card.left;
  const spare = Math.max(0, card.width - own);
  const wider = between(edge === 'right' ? by : -by, -spare, Math.max(0, free - CARD_MARGIN));
  if (Math.abs(wider) < 1) return null;
  return { left: edge === 'right' ? card.left : card.left - wider, width: card.width + wider };
}

/** Where a card the person resized stays: this far from the start, or the end, of what it stands beside. */
export interface CardHold {
  from: 'start' | 'end';
  by: number;
}

const heldAt = (beside: Span, from: CardHold['from']): number => (from === 'end' ? beside.left + beside.width : beside.left);

export function holdCard(left: number, beside: Span): CardHold {
  const from = left < beside.left ? 'start' : 'end';
  return { from, by: left - heldAt(beside, from) };
}

/** The left edge of a card held so, now that what it stands beside is at `beside`. */
export const heldLeft = (hold: CardHold, beside: Span): number => heldAt(beside, hold.from) + hold.by;

const kept = storedJson<number>('open-artifacts:comment-card-width', (value) => (typeof value === 'number' && value > 0 ? value : null));

/** The width the person chose for the cards (0: none yet), live while an edge is dragged. */
export const useCardWidth = create<{ chosen: number }>()(() => ({ chosen: typeof window === 'undefined' ? 0 : (kept.read() ?? 0) }));

/** Keeps the width the cards have now for the next visit. */
export const keepCardWidth = (): void => kept.write(useCardWidth.getState().chosen || null);
