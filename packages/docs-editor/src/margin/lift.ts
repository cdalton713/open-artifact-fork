/**
 * Cards that offer two versions to choose from, kept where their buttons can be pressed. Those that come together go up
 * as far as it takes for the last of them to show its buttons. Once one is decided, the next one that would show its
 * buttons below the window comes up to end just over the button that was pressed, where the pointer still is.
 */
import { CARD_GAP } from './stack.ts';

/** A card as the margin has it, in the coordinates the cards are drawn in. */
export interface PlacedCard {
  id: string;
  /** The top of its words. */
  line: number;
  top: number;
  height: number;
}

/** A card drawn `by` above the top of its words. */
export interface Lift {
  id: string;
  by: number;
}

/** What of the page is seen: from where, and how much. */
export interface Sight {
  top: number;
  height: number;
}

/** The least a lifted card keeps from the top of the window. */
const HEADROOM = 96;
/** What cards lifted together keep below their buttons. */
const FOOTROOM = 40;

export const inSight = (line: number, sight: Sight): boolean => line >= sight.top && line < sight.top + sight.height;

/**
 * Where the card after `decided` goes, or null when it stays by its words: its buttons (`buttons`: their top) show as it
 * is, its words are out of the window, or it would cover a card or leave the window itself. `cards`: every card, in the order of their words.
 */
export function liftNext(cards: readonly PlacedCard[], decided: string, pressed: { top: number; bottom: number }, buttons: number, sight: Sight): Lift | null {
  const at = cards.findIndex(card => card.id === decided);
  const next = cards[at + 1];
  if (at === -1 || !next || buttons < sight.top + sight.height || !inSight(next.line, sight)) return null;
  const top = Math.min(next.line, pressed.top - CARD_GAP - next.height);
  if (top < sight.top + HEADROOM) return null;
  if (cards.slice(0, at).some(card => card.top + card.height + CARD_GAP > top)) return null;
  if (cards.slice(at + 2).some(card => card.line < pressed.bottom)) return null;
  return { id: next.id, by: next.line - top };
}

/**
 * How far up the cards that have just come go: the lowest first, none while they stay by their words. `cards`: every
 * card, in the order of their words. `ends`: the new ones, and how far below its top each one's buttons reach.
 */
export function liftTogether(cards: readonly PlacedCard[], ends: ReadonlyMap<string, number>, sight: Sight): Lift[] {
  const bottom = sight.top + sight.height;
  const group: PlacedCard[] = [];
  let lifts: Lift[] = [];
  for (const card of cards) {
    const end = ends.get(card.id);
    if (!inSight(card.line, sight) || (end === undefined && !group.length)) continue;
    if (end === undefined) break;
    const above = group.at(-1);
    const top = above ? Math.max(card.top, above.top + above.height + CARD_GAP) : card.top;
    group.push({ ...card, top });
    const over = top + end + FOOTROOM - bottom;
    const room = group[0]!.top - sight.top - HEADROOM;
    // One card goes up as far as it can; several go up whole or not at all.
    const fits = above ? over <= room : top < bottom;
    const up = Math.round(Math.min(over, room));
    if (fits && up > 0) lifts = raised(group, up);
  }
  return lifts;
}

/** `group` with its last card `up`, and those before it out of its way. */
function raised(group: readonly PlacedCard[], up: number): Lift[] {
  let ceiling = Infinity;
  return group.toReversed().map(card => {
    const top = ceiling === Infinity ? card.top - up : Math.min(card.top, ceiling - card.height);
    ceiling = top - CARD_GAP;
    return { id: card.id, by: card.line - top };
  });
}
