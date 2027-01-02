/**
 * An editable deck framed as a card in another artifact: what is around the
 * slide shows only while someone is in the card, and never in a card too small
 * for it. What is not saved yet keeps the bars up, so nobody walks away from it;
 * in a small card only a save that goes wrong does.
 */

import { watchPagePresence } from '@openartifactsai/editor-kit';
import { editorInCard, isSmallCard, savingInTrouble } from '../lib/inline-view.ts';
import { isDirty, useDeck } from '../state/deck.ts';
import { useView } from '../state/view.ts';
import { useFeedback } from './save-feedback.ts';

/** Marks the page's root for the style sheet: `data-slide-card`, `data-slide-card-small`, `data-slide-unsaved` and `data-slide-save-trouble`. */
export function watchCard(): void {
  if (!editorInCard()) return;
  const root = document.documentElement;
  watchPagePresence((here) => {
    root.dataset.slideCard = here ? 'active' : 'away';
  });
  const measure = (): void => {
    const smallCard = isSmallCard(window.innerWidth, window.innerHeight);
    root.toggleAttribute('data-slide-card-small', smallCard);
    if (useView.getState().smallCard !== smallCard) useView.setState({ smallCard });
  };
  const watchSaving = (): void => {
    const { save } = useDeck.getState();
    root.toggleAttribute('data-slide-unsaved', save !== 'saved' && save !== 'readonly');
    root.toggleAttribute('data-slide-save-trouble', saveTrouble());
  };
  measure();
  window.addEventListener('resize', measure);
  watchSaving();
  useDeck.subscribe(watchSaving);
  useFeedback.subscribe(watchSaving);
}

function saveTrouble(): boolean {
  const deck = useDeck.getState();
  return savingInTrouble({ save: deck.save, waiting: useFeedback.getState().waiting, dirty: isDirty(deck) });
}

/** Whether saving goes wrong in a card. The Shell around a card has no bar to say so. */
export function useCardSaveTrouble(): boolean {
  useFeedback((s) => s.waiting);
  return useDeck(saveTrouble) && editorInCard();
}

/** Marks the page's root while nobody is in the view, so its pager rests. Returns the stop. */
export function watchViewer(): () => void {
  const root = document.documentElement;
  const stop = watchPagePresence((here) => root.toggleAttribute('data-slide-viewer-away', !here));
  return () => {
    stop();
    root.removeAttribute('data-slide-viewer-away');
  };
}
