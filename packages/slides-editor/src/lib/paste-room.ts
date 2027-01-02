/** Whether a slide and the deck still hold what is about to go in, and what to say when they do not. */

import { countEffects, countElements, countSlideCells, countSlideEmbeds, LIMITS, type Diagnostic, type Slide, type SlideNode } from '@openartifactsai/slides-core';
import { uiFormat, uiText } from '../i18n/locale.ts';

export const slideFullWords = (): string => uiText('This slide is full \u2014 remove an element first.');
export const tooLargeWords = (): string => uiText('That\u2019s too large to paste into this presentation. Try copying a smaller part.');

export const tableTooLargeWords = (): string => uiText('That has a table with too many rows or columns for a slide, so it wasn\u2019t pasted.');

/** `count` slides do not fit in a deck of `size`. */
export function deckFullWords(count: number, size: number): string {
  return count > 1 && size < LIMITS.slides
    ? uiFormat`This presentation can\u2019t hold ${count} more slides (${LIMITS.slides} at most). Remove some first.`
    : uiFormat`This presentation is full (${LIMITS.slides} slides) \u2014 remove one first.`;
}

const slideCellsWords = (): string => uiText('This slide can\u2019t hold more table cells \u2014 remove some first.');
const deckCellsWords = (): string => uiText('This presentation can\u2019t hold more table cells \u2014 remove some first.');
const embedsWords = (): string => uiFormat`This slide can\u2019t hold more web embeds (${LIMITS.embedsPerSlide} max) \u2014 remove one first.`;

const sum = (slides: readonly Slide[], count: (slide: Slide) => number): number => slides.reduce((total, slide) => total + count(slide), 0);

/** Why `deck` cannot take on what `added` holds: table cells, then visual effects. */
function deckRefusal(deck: readonly Slide[], added: readonly Slide[]): string | undefined {
  const cells = sum(added, countSlideCells);
  if (cells > 0 && cells + sum(deck, countSlideCells) > LIMITS.deckCells) return deckCellsWords();
  return effectsRefusal(deck, added.flatMap((slide) => slide.children));
}

/** Why the deck cannot take `nodes` with their shadows, filters and blend modes. */
export function effectsRefusal(deck: readonly Slide[], nodes: readonly SlideNode[]): string | undefined {
  const effects = countEffects(nodes);
  return effects > 0 && effects + sum(deck, (slide) => countEffects(slide.children)) > LIMITS.effects
    ? uiText('This presentation can\u2019t hold more visual effects \u2014 remove some first.')
    : undefined;
}

/** Where elements go: the slide, and the deck it is in. */
export interface Destination {
  slide: Slide;
  deck: readonly Slide[];
}

/** Why `nodes` cannot go on the slide: elements, table cells, embeds, then the deck's own limits. */
export function nodesRefusal(nodes: readonly SlideNode[], { slide, deck }: Destination): string | undefined {
  if (countElements(nodes) + countElements(slide.children) > LIMITS.elementsHard) return slideFullWords();
  const alone = { ...slide, children: [...nodes] };
  const cells = countSlideCells(alone);
  if (cells > 0 && cells + countSlideCells(slide) > LIMITS.slideCells) return slideCellsWords();
  const embeds = countSlideEmbeds(alone);
  if (embeds > 0 && embeds + countSlideEmbeds(slide) > LIMITS.embedsPerSlide) return embedsWords();
  return deckRefusal(deck, [alone]);
}

/** Why the slide cannot become `after`: only what there is more of than before counts. */
export function changeRefusal(after: Slide, { slide, deck }: Destination): string | undefined {
  const others = deck.filter(({ id }) => id !== slide.id);
  const passes = (count: (slide: Slide) => number, limit: number, elsewhere = 0): boolean => count(after) > count(slide) && count(after) + elsewhere > limit;
  if (passes(({ children }) => countElements(children), LIMITS.elementsHard)) return slideFullWords();
  if (passes(countSlideCells, LIMITS.slideCells)) return slideCellsWords();
  if (passes(countSlideCells, LIMITS.deckCells, sum(others, countSlideCells))) return deckCellsWords();
  if (passes(countSlideEmbeds, LIMITS.embedsPerSlide)) return embedsWords();
  return countEffects(after.children) > countEffects(slide.children) ? effectsRefusal(others, after.children) : undefined;
}

/** True when reading what was copied went over a size a slide file may have. */
export function overSize(read: readonly Diagnostic[]): boolean {
  return read.some(({ overLimit }) => overLimit);
}

/** Why what was read cannot be pasted anywhere: a table no slide holds, or something else over a file's sizes. */
function sizeRefusal(read: readonly Diagnostic[]): string | undefined {
  if (read.some(({ level, message }) => level === 'error' && message.includes('a table of '))) return tableTooLargeWords();
  return overSize(read) ? tooLargeWords() : undefined;
}

/** Why copied elements can go nowhere. `read`: what reading them found. */
export function readRefusal(nodes: readonly SlideNode[], read: readonly Diagnostic[]): string | undefined {
  return sizeRefusal(read) ?? (nodes.length === 0 ? uiText('Nothing to paste.') : undefined);
}

/** Why copied elements cannot be pasted there. `read`: what reading them found. */
export function pasteRefusal(nodes: readonly SlideNode[], read: readonly Diagnostic[], to: Destination): string | undefined {
  const unread = readRefusal(nodes, read);
  if (nodes.length === 0) return unread;
  const refusal = nodesRefusal(nodes, to);
  if (refusal === slideFullWords()) return countElements(nodes) > LIMITS.elementsHard ? tooLargeWords() : refusal;
  return unread ?? refusal;
}

/** Why the deck cannot take these slides; none go in when some do not fit. `read`: what reading them found, for a paste. */
export function slidesRefusal(added: readonly Slide[], deck: readonly Slide[], read: readonly Diagnostic[] = []): string | undefined {
  if (added.length + deck.length > LIMITS.slides) return deckFullWords(added.length, deck.length);
  return sizeRefusal(read) ?? deckRefusal(deck, added);
}
