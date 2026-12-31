/** The lifts of the cards that offer two versions (./lift.ts), for whoever draws the margin's cards. */
import { type MouseEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useClashes } from '../offline/clashes.ts';
import { isCutOff } from '../offline/connection.ts';
import { inSight, type Lift, liftNext, liftTogether, type PlacedCard, type Sight } from './lift.ts';

/** On a card's two buttons that choose between its versions. */
const CHOICE = '[data-clash-choice] button';

export interface LiftMargin {
  /** The cards drawn, in the order of their words. */
  cards(): readonly PlacedCard[];
  element(id: string): HTMLElement | undefined;
  /** What of the page is seen, in the cards' coordinates. */
  sight(scroller: HTMLElement): Sight;
}

const pageScroller = () => document.querySelector<HTMLElement>('[data-doc-scroll]');

/** How much of the window's foot the bar there takes from a card. */
function footOver(card: DOMRect, scroller: HTMLElement): number {
  const bar = document.querySelector('[data-doc-foot]')?.getBoundingClientRect();
  if (!bar || bar.right <= card.left || bar.left >= card.right) return 0;
  return parseFloat(getComputedStyle(scroller).getPropertyValue('--doc-foot')) || 0;
}

/**
 * `ids`: the cards there are, null while they are not known. `focus`: the card laid out level with its words, which
 * keeps its lift when it has one. A lifted card goes back once its words leave the window.
 */
export function useLift(ids: ReadonlySet<string> | null, focus: string | null, margin: LiftMargin): { lifted: Lift | null; onClickCapture(event: MouseEvent): void } {
  // The lowest card first: it holds the others up, and the next one takes over once it is gone.
  const [lifts, setLifts] = useState<readonly Lift[]>([]);
  const [next, setNext] = useState<{ lift: Lift; after: string } | null>(null);
  if (next && ids && !ids.has(next.after)) {
    setNext(null);
    setLifts([next.lift]);
  } else if (ids && lifts[0] && !ids.has(lifts[0].id)) setLifts(lifts.slice(1));

  const now = useRef(margin);
  now.current = margin;
  useEffect(() => {
    const scroller = pageScroller();
    if (!lifts.length || !scroller) return undefined;
    const check = () => {
      const lines = new Map(now.current.cards().map(card => [card.id, card.line]));
      const sight = now.current.sight(scroller);
      const from = lifts.findIndex(({ id }) => !lines.has(id) || inSight(lines.get(id)!, sight));
      if (from) setLifts(from === -1 ? [] : lifts.slice(from));
    };
    check();
    scroller.addEventListener('scroll', check, { passive: true });
    return () => scroller.removeEventListener('scroll', check);
  }, [lifts]);

  const known = useClashes(state => state.known);
  const met = useRef(new Set<string>());
  // The cards come in a later render than the edits they are of, and are measured in one after that.
  useLayoutEffect(() => {
    if (![...(ids ?? [])].some(id => known[id] && !met.current.has(id))) return;
    const scroller = pageScroller();
    const cards = margin.cards();
    if (!scroller || !cards.length) return;
    const choices = new Map(cards.flatMap(card => {
      const button = known[card.id] && margin.element(card.id)?.querySelector(CHOICE);
      return button ? [[card.id, button] as const] : [];
    }));
    const fresh = cards.filter(card => choices.has(card.id) && !met.current.has(card.id));
    if (!fresh.length || fresh.some(card => margin.element(card.id)!.offsetHeight !== card.height)) return;
    const metBefore = cards.filter(card => choices.has(card.id) && met.current.has(card.id));
    for (const card of fresh) met.current.add(card.id);
    const sight = margin.sight(scroller);
    if (metBefore.some(card => inSight(card.line, sight)) || cards.some(card => margin.element(card.id)?.matches(':hover'))) return;
    const ends = fresh.map(card => {
      const box = margin.element(card.id)!.getBoundingClientRect();
      return [card.id, choices.get(card.id)!.getBoundingClientRect().bottom - box.top + footOver(box, scroller)] as const;
    });
    const found = liftTogether(cards, new Map(ends), sight);
    if (found.length) setLifts(found);
  });

  const onClickCapture = (event: MouseEvent) => {
    setNext(null);
    const button = (event.target as Element).closest(CHOICE);
    const scroller = pageScroller();
    if (!button || !scroller || isCutOff()) return;
    const cards = margin.cards();
    const at = cards.findIndex(card => margin.element(card.id)?.contains(button));
    const decided = cards[at];
    const after = cards[at + 1];
    const buttons = after && margin.element(after.id)?.querySelector(CHOICE);
    if (!decided || !buttons) return;
    const offset = decided.top - margin.element(decided.id)!.getBoundingClientRect().top;
    const { top, bottom } = button.getBoundingClientRect();
    const found = liftNext(cards, decided.id, { top: top + offset, bottom: bottom + offset }, buttons.getBoundingClientRect().top + offset, margin.sight(scroller));
    if (found) setNext({ lift: found, after: decided.id });
  };
  return { lifted: lifts.find((lift, index) => (focus === null ? index === 0 : lift.id === focus)) ?? null, onClickCapture };
}
