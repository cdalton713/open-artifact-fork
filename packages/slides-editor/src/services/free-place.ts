/** The place on the slide on stage for something added without one. */

import { SLIDE_HEIGHT, SLIDE_WIDTH, type Rect } from '@openartifactsai/slides-core';
import { clearRect, takenAreas, type Size } from '../lib/free-spot.ts';
import { useView } from '../state/view.ts';
import { stageSlide } from './stage-measure.ts';

/** The clear spot nearest the middle of the slide for `size`, at the first of `shrinks` that has one. Undefined when nothing is clear or the slide is not on stage. */
export function freeRect(size: Size, shrinks?: readonly number[], slideId: string | null = useView.getState().current): Rect | undefined {
  const root = stageSlide(slideId);
  if (!root) return undefined;
  const slide = { w: SLIDE_WIDTH, h: SLIDE_HEIGHT };
  const spot = clearRect(takenAreas(root, SLIDE_WIDTH), size, { x: slide.w / 2, y: slide.h / 2 }, slide, shrinks);
  return spot && { x: Math.round(spot.x), y: Math.round(spot.y), w: Math.round(spot.w), h: Math.round(spot.h) };
}
