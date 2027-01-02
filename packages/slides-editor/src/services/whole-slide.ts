/** "Make it a slide": a linked artifact on a slide becomes a slide of its own. */

import { announce } from '@openartifactsai/editor-kit';
import { LIMITS, isLocked, newSlideId, type NodePath } from '@openartifactsai/slides-core';
import { toast } from '@openartifactsai/ui';
import { uiFormat, uiText } from '../i18n/locale.ts';
import { cardOffers, type CardOffers } from '../lib/card-offers.ts';
import { cardAt, previewAllowed, type CardNode } from '../lib/cards.ts';
import { LOCKED_REFUSAL } from '../lib/locks.ts';
import { cardSlideChange } from '../lib/whole-slide.ts';
import { useDeck } from '../state/deck.ts';
import { useView } from '../state/view.ts';
import { editableEntry, order, refuse, settled } from './commands.ts';
import { canEmbedArtifacts, cardHost, cardInfo } from './linked-artifacts.ts';

/** The controls a card on a slide has now. */
export const offersOf = (card: CardNode, crowded: boolean): CardOffers =>
  cardOffers(card, { host: cardHost(), info: cardInfo(card.artifact.href), embeds: canEmbedArtifacts(), crowded });

/** Makes the card at `path` a slide of its own (`lib/whole-slide.ts` has the rules), as one step. */
export function makeCardSlide(slideId: string, path: NodePath, gap?: number): boolean {
  const slide = editableEntry(slideId)?.slide;
  const card = slide && cardAt(slide, path);
  if (!card || !offersOf(card, !previewAllowed(slide)).slide) return false;
  if (isLocked(slide, path)) {
    refuse(LOCKED_REFUSAL);
    return false;
  }
  const { index, slides, trash, apply } = useDeck.getState();
  const change = cardSlideChange(slide, path, { index, order: order(), id: newSlideId(new Set([...Object.keys(slides), ...Object.keys(trash)])), gap });
  if (!change) return false;
  if (change.index && change.index.order.length > LIMITS.slides) {
    toast.add({ title: uiFormat`A deck holds at most ${LIMITS.slides} slides` });
    return false;
  }
  const own = settled(slide, change.slides[slideId]!);
  apply(uiText('Fill slide'), { slides: { ...change.slides, [slideId]: own }, index: change.index }, { focus: change.shown });
  const view = useView.getState();
  if (change.shown !== slideId) view.showSlide(change.shown);
  view.select([change.path]);
  if (change.index) announce(uiText('Slide added'));
  return true;
}
