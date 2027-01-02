/**
 * The start screen's first slides and the "Change layout" strip that follows
 * one. The strip swaps the first slide for another layout while the deck has
 * only that slide, carrying over the text typed into its first text box.
 */

import { SLIDE_HEIGHT, SLIDE_WIDTH, makeLayout, nodeText, replaceNodeAt, starterLeft, walkNodes, type LayoutId, type NodePath, type Slide, type TextNode } from '@openartifactsai/slides-core';
import { uiText } from '../i18n/locale.ts';

/** The first slides the start screen offers, in order. */
export const START_LAYOUTS: readonly LayoutId[] = ['title', 'bullets', 'image-caption', 'blank'];

/** The layouts the strip offers, in order. */
export const CHANGE_LAYOUTS: readonly LayoutId[] = ['title', 'title-body', 'bullets', 'two-col', 'image-caption', 'blank'];

/** The slide a start card made, while the strip may still change it. */
export interface StartedSlide {
  slideId: string;
  layout: LayoutId;
}

/** How much of a layout card's width its small slide takes: a slide narrower than 16:9 keeps the height of one. */
export function cardSlideShare(width = SLIDE_WIDTH, height = SLIDE_HEIGHT): number {
  return Math.min(1, (width / height) * (9 / 16));
}

function firstTextBox(slide: Slide): { node: TextNode; path: NodePath } | null {
  let found: { node: TextNode; path: NodePath } | null = null;
  walkNodes(slide, (node, path) => {
    if (found) return false;
    if (node.kind === 'text') {
      found = { node, path };
      return false;
    }
  });
  return found;
}

/** The first text box's words, when the person changed them from the layout's. */
export function typedStarterText(slide: Slide): TextNode | null {
  const here = firstTextBox(slide);
  return here && starterLeft(here.node) !== 'all' ? here.node : null;
}

/** Whether the person typed into the first text box (Blank is then no longer offered). */
export function hasTypedStarterText(slide: Slide): boolean {
  const text = typedStarterText(slide);
  return text !== null && nodeText(text).trim() !== '';
}

/** The strip's layouts for the started slide. */
export function changeLayoutChoices(slide: Slide): LayoutId[] {
  const typed = hasTypedStarterText(slide);
  return CHANGE_LAYOUTS.filter((layout) => !typed || layout !== 'blank');
}

/** The slide in another layout, with the typed words carried into its first text box. */
export function slideInLayout(slide: Slide, to: LayoutId): Slide {
  const next = { ...makeLayout(to, slide.id, uiText), hidden: slide.hidden, notes: slide.notes };
  const typed = typedStarterText(slide);
  const place = typed ? firstTextBox(next) : null;
  if (!typed || !place) return next;
  return replaceNodeAt(next, place.path, { ...place.node, runs: typed.runs });
}
