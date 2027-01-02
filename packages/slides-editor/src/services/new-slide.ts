/** The slide a built-in layout makes in this deck: what the picker shows and what a pick adds. */

import { makeLayout, type LayoutId, type Slide } from '@openartifactsai/slides-core';
import { uiText } from '../i18n/locale.ts';
import { repeatedFooters } from '../lib/repeated-boxes.ts';
import { deckOrder, useDeck } from '../state/deck.ts';
import { drawnBox } from './stage-measure.ts';
import { layoutInDeckLook } from './theme/layout-look.ts';

/** `layout` as the slide `id` after the slide `after` (null: at the end), in the look and with the footers of the deck there. */
export function slideFromLayout(layout: LayoutId, id: string, after: string | null): Slide {
  const state = useDeck.getState();
  const ids = deckOrder(state);
  const read = ids.flatMap((other) => {
    const entry = state.slides[other];
    return entry && !entry.held ? [entry.slide] : [];
  });
  const end = after === null ? ids.length : ids.indexOf(after) + 1;
  const before = new Set(ids.slice(0, end));
  const current = read.findLast((slide) => before.has(slide.id));
  const slide = layoutInDeckLook(makeLayout(layout, id, uiText), current, read);
  if (!current || current.id !== ids[end - 1] || current.style.background !== slide.style.background) return slide;
  return { ...slide, children: [...slide.children, ...repeatedFooters(current, read, (path) => drawnBox(current, path))] };
}
