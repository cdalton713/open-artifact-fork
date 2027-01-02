/** Room on a slide and in the deck: what does not fit is refused whole, and said. */

import { toast } from '@openartifactsai/ui';
import { countEffects, type Diagnostic, type Slide, type SlideNode } from '@openartifactsai/slides-core';
import { changeRefusal, effectsRefusal, nodesRefusal, pasteRefusal, readRefusal, slidesRefusal, type Destination } from '../lib/paste-room.ts';
import { deckOrder, useDeck } from '../state/deck.ts';

function deckSlides(): Slide[] {
  const state = useDeck.getState();
  return deckOrder(state).flatMap((id) => state.slides[id]?.slide ?? []);
}

/** `slide` as somewhere to put elements. */
function destination(slide: Slide): Destination {
  return { slide, deck: deckSlides() };
}

function refused(words: string | undefined): boolean {
  if (words !== undefined) toast.add({ title: words });
  return words !== undefined;
}

/** True, and said, when `slide` has no room for `nodes` too. */
export const slideTooFull = (slide: Slide, nodes: readonly SlideNode[]): boolean => refused(nodesRefusal(nodes, destination(slide)));

/** True, and said, when copied elements can go nowhere. `read`: what reading them found. */
export const unreadable = (nodes: readonly SlideNode[], read: readonly Diagnostic[]): boolean => refused(readRefusal(nodes, read));

/** True, and said, when `slide` has no room to become `after`. */
export const outgrows = (slide: Slide, after: Slide): boolean => refused(changeRefusal(after, destination(slide)));

/** True, and said, when copied elements cannot be pasted on `slide`. `read`: what reading them found. */
export const cannotPaste = (slide: Slide, nodes: readonly SlideNode[], read: readonly Diagnostic[]): boolean => refused(pasteRefusal(nodes, read, destination(slide)));

/** True, and said, when the deck has no room for `added` too. `read`: what reading them found, for a paste. */
export const deckTooFull = (added: readonly Slide[], read?: readonly Diagnostic[]): boolean => refused(slidesRefusal(added, deckSlides(), read));

/** True, and said, when a change gives the deck more shadows, filters and blend modes than it can show. */
export function tooManyEffects(before: Slide, after: Slide): boolean {
  if (countEffects(after.children) <= countEffects(before.children)) return false;
  return refused(effectsRefusal(deckSlides().filter((slide) => slide.id !== before.id), after.children));
}
