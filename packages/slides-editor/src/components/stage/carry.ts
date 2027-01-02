/** Dragging an artifact card from the stage over the slide list, where letting go makes it a slide of its own. */

import { isLocked, type NodePath, type Slide } from '@openartifactsai/slides-core';
import { cardAt, previewAllowed } from '../../lib/cards.ts';
import { offersOf } from '../../services/whole-slide.ts';
import { gapAt } from '../useSlideDrag.ts';
import type { DragPoint } from './track.ts';

const LIST = ':is([data-rail-position], [data-rail-card]) [data-open-artifacts-thumbs]';

/** The address of the artifact at the only one of `paths`, when a drag may take it to the slide list. */
export function carriedCard(slide: Slide, paths: readonly NodePath[]): string | undefined {
  const path = paths.length === 1 ? paths[0]! : undefined;
  const card = path && !isLocked(slide, path) ? cardAt(slide, path) : undefined;
  return card && offersOf(card, !previewAllowed(slide)).slide ? card.artifact.href : undefined;
}

/** The gap of the slide list under the pointer; none away from the list, or when a copy is dragged. */
export function listGapAt({ clientX, clientY, altKey }: DragPoint): number | null {
  const list = altKey ? null : document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>(LIST);
  return list ? gapAt(list, clientX, clientY, list.getAttribute('aria-orientation') === 'horizontal' ? 'x' : 'y') : null;
}
