/** Which slide stands for the deck in its cover picture. */

import type { Slide } from '@openartifactsai/slides-core';
import { withoutScenes } from './without-scenes.ts';

const showsSomething = (slide: Slide | null): slide is Slide => slide !== null && withoutScenes(slide).children.length > 0;

/**
 * The slide the deck names as its `cover`, skipped or not, while it has something to show. Otherwise the first slide
 * of `order` that has, one that is presented before one that is skipped. Null when no slide has. Slides are read one
 * at a time, and none past the answer.
 */
export async function chooseCoverSlide(order: readonly string[], cover: string | undefined, read: (id: string) => Promise<Slide | null>): Promise<Slide | null> {
  if (cover !== undefined && order.includes(cover)) {
    const named = await read(cover);
    if (showsSomething(named)) return named;
  }
  let skipped: Slide | null = null;
  for (const id of order) {
    if (id === cover) continue;
    const slide = await read(id);
    if (!showsSomething(slide)) continue;
    if (!slide.hidden) return slide;
    skipped ??= slide;
  }
  return skipped;
}
