/** An artifact card made a slide of its own: its cover, the slide that holds it, and that slide's place in the deck. */

import {
  makeLayout, moveSlidesToSection, patchStyle, pinNode, reconcileSections, removeNodes, sectionedDeck, sectionsMap, slideMoveDestination, updateNodeAt,
  type DeckIndex, type NodePath, type Slide, type SlideNode,
} from '@openartifactsai/slides-core';
import { reshapeCard } from './card-face.ts';
import { awaitsContent, wholeSlide } from './card-place.ts';
import { cardAt, cardRect, coversSlide, type CardNode } from './cards.ts';

/** The card laid over the whole slide and live; one a person rearranged keeps the look it has. */
export function coverOf(card: CardNode, live: 'read' | 'edit' = 'read'): SlideNode {
  const { artifact } = card;
  const rect = artifact.live || coversSlide(card) ? null : cardRect(card);
  const size: [number, number] | undefined = rect ? [rect.w, rect.h] : artifact.size;
  const shown: CardNode = {
    ...card,
    artifact: { ...artifact, live: artifact.live ?? live, ...(size ? { size } : {}) },
    style: patchStyle(card.style, { transform: undefined }),
  };
  return pinNode(reshapeCard(shown, 'slide'), wholeSlide(), false);
}

/** Whether nothing but places waiting for content is on the slide besides the card at `path`. */
export function aloneOnSlide(slide: Slide, path: NodePath): boolean {
  return awaitsContent({ ...slide, children: slide.children.filter((_, i) => i !== path[0]) });
}

/** A slide with these objects only, on the background of the one beside it. */
export function slideBeside(beside: Slide | null, id: string, children: SlideNode[]): Slide {
  const blank = makeLayout('blank', id);
  const { background, color } = beside?.style ?? {};
  return { ...blank, style: { ...blank.style, ...(background ? { background } : {}), ...(color ? { color } : {}) }, children };
}

/** The deck index with a new slide at `gap` of `order`, in the section a slide dropped there joins. */
export function withSlideAt(index: DeckIndex, order: string[], id: string, gap: number): DeckIndex {
  const deck = sectionedDeck(index, order);
  const place = slideMoveDestination(deck, [id], gap);
  const next = moveSlidesToSection({ ...deck, order: [...order, id] }, [id], place.sectionKey, place.index)
    ?? { ...deck, order: [...order.slice(0, gap), id, ...order.slice(gap)] };
  return { ...index, order: next.order, sections: sectionsMap(reconcileSections(next.sections, next.order)) };
}

export interface CardSlideChange {
  slides: Record<string, Slide>;
  index?: DeckIndex;
  /** Where the card is then. */
  shown: string;
  path: NodePath;
}

/**
 * The card at `path` made a slide of its own: where it is, when nothing else is on its slide; else on a new slide `id`
 * after its own, and gone from there. With a `gap` of the deck's order the new slide always goes there.
 */
export function cardSlideChange(slide: Slide, path: NodePath, { index, order, id, gap }: { index: DeckIndex; order: string[]; id: string; gap?: number }): CardSlideChange | undefined {
  const card = cardAt(slide, path);
  if (!card) return;
  const cover = coverOf(card);
  if (gap === undefined && aloneOnSlide(slide, path)) return { slides: { [slide.id]: updateNodeAt(slide, path, () => cover) }, shown: slide.id, path };
  return {
    slides: { [id]: slideBeside(slide, id, [cover]), [slide.id]: removeNodes(slide, [path]) },
    index: withSlideAt(index, order, id, gap ?? order.indexOf(slide.id) + 1),
    shown: id,
    path: [0],
  };
}
