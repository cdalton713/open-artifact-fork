/**
 * "Update on other slides": propagates edits of a repeated template element
 * (such as a footer, header, badge, or logo sitting at the same coordinates
 * or sharing an id across slides) to every matching slide in one undoable step.
 */

import { nodeAt, type NodePath, type SlideNode } from '@openartifactsai/slides-core';
import { toast } from '@openartifactsai/ui';
import { uiFormat, uiText } from '../i18n/locale.ts';
import { isSlideFull, slideWithMatch, updateMatches } from '../lib/repeated-boxes.ts';
import { deckOrder, slideText, useDeck } from '../state/deck.ts';
import { useView } from '../state/view.ts';
import { undoToast } from './undo-toast.ts';

/** Counts the other slides whose element that matches `source` differs from it. */
export function countOtherSlideMatches(currentSlideId: string, source: SlideNode): number {
  const { slides } = useDeck.getState();
  return Object.entries(slides).filter(([id, entry]) => id !== currentSlideId && slideWithMatch(entry.slide, source)).length;
}

/** Updates matching elements across all other slides in one undo step; none when one of the slides cannot take it. */
export function updateOnOtherSlides(sourcePath: NodePath): boolean {
  const deck = useDeck.getState();
  const currentId = useView.getState().current;
  if (!currentId || deck.readOnly) return false;
  const currentEntry = deck.slides[currentId];
  if (!currentEntry || currentEntry.held || currentEntry.conflict) return false;
  const source = nodeAt(currentEntry.slide, sourcePath);
  if (!source) return false;

  // A listed slide whose file is not here yet may hold a match too.
  const ids = [...new Set([...deck.index.order, ...deckOrder(deck)])];
  const update = updateMatches(
    ids.map((id) => ({ id, entry: deck.slides[id] })),
    currentId,
    source,
    (slide) => isSlideFull(slide, slideText(slide, deck.slides[slide.id])),
  );
  if ('refused' in update) {
    toast.add({
      title:
        update.refused === 'full'
          ? uiFormat`Slide ${update.number} is full, so nothing changed. Remove an element from it, then try again.`
          : uiFormat`Slide ${update.number} can\u2019t be edited right now, so nothing changed. Open it to see why.`,
    });
    return false;
  }
  const changed = Object.keys(update.slides).length;
  if (changed === 0) return false;
  deck.apply(uiText('Update on other slides'), { slides: update.slides }, { focus: currentId });
  undoToast(changed === 1 ? uiText('Updated 1 slide.') : uiFormat`Updated ${changed} slides.`);
  return true;
}
