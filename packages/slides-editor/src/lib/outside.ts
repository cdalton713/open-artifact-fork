/**
 * What lies past the edges of the slide on the stage: how much further the
 * stage scrolls to reach it, how far the notes under the slide move down for
 * it, and the block that keeps bare words readable out there.
 */

import { contrastRatio, SLIDE_HEIGHT, SLIDE_WIDTH, toRgba, type Rect } from '@openartifactsai/slides-core';

/** An object with its center past an edge of the slide, in slide px. */
export interface OutsideBox extends Rect {
  /** No part of it is over the slide. */
  whole: boolean;
  /** Words, an icon, a table or a line without a fill of its own, wholly outside. */
  bare: boolean;
  /** The color of its words, when words are all it is. */
  ink: string | null;
}

/** Room around the words in their block and above what moves down for an object, slide px. */
const PAD = 16;
/** The block's corner, slide px. */
export const BLOCK_CORNER = 16;
/** Screen px kept clear beyond the farthest object. */
const CLEAR = 48;
/** The least of an object, slide px, that stays on a slide with nothing shown around it. */
const LEAST_SHOWN = 24;
/** The least contrast large text is read with. */
const LARGE_TEXT_CONTRAST = 3;

const LIGHT_BLOCK = '#ffffff';
const DARK_BLOCK = '#141413';

/** The area that stays undimmed for an object: its box, or the block behind bare words. */
export function clearing({ x, y, w, h, bare }: OutsideBox): Rect {
  const pad = bare ? PAD : 0;
  return { x: x - pad, y: y - pad, w: w + pad * 2, h: h + pad * 2 };
}

/** The color of the block behind words of the color `ink`, on a slide of the color `ground`. */
export function blockColor(ink: string | null, ground: string): string {
  const words = ink === null ? null : toRgba(ink);
  const slide = toRgba(ground);
  if (!words || !slide || contrastRatio(words, slide) >= LARGE_TEXT_CONTRAST) return ground;
  const against = (color: string): number => contrastRatio(words, toRgba(color)!);
  return against(LIGHT_BLOCK) >= against(DARK_BLOCK) ? LIGHT_BLOCK : DARK_BLOCK;
}

/** How far what sits under the slide, `height` high, moves down to stay clear of the objects that hang below it (slide px). */
export function dropBelow(boxes: readonly OutsideBox[], height: number): number {
  let drop = 0;
  for (const box of [...boxes].sort((a, b) => a.y - b.y)) {
    const beside = box.x >= SLIDE_WIDTH || box.x + box.w <= 0;
    const reached = SLIDE_HEIGHT + drop + height;
    if (!beside && box.y < reached) drop = Math.max(drop, box.y + box.h + PAD - SLIDE_HEIGHT);
  }
  return drop;
}

/** The part of a move that keeps a quarter of every box on the slide (all of a small one). */
export function keepOnSlide(boxes: readonly Rect[], dx: number, dy: number): { dx: number; dy: number } {
  const held = (by: number, start: number, size: number, length: number): number => {
    const shown = Math.min(size, Math.max(LEAST_SHOWN, size / 4));
    const least = Math.min(0, shown - size - start);
    const most = Math.max(0, length - shown - start);
    return Math.max(least, Math.min(most, by));
  };
  for (const box of boxes) {
    dx = held(dx, box.x, box.w, SLIDE_WIDTH);
    dy = held(dy, box.y, box.h, SLIDE_HEIGHT);
  }
  return { dx, dy };
}

/**
 * Extra screen px before and after the slide on one axis, so the stage
 * scrolls to the objects at both ends. `rest` is the screen px between the
 * slide's edge and the edge of the free stage when nothing lies outside.
 */
export function scrollRoom(from: number, to: number, length: number, scale: number, rest: number): { before: number; after: number } {
  const beyond = (outside: number): number => (outside > 0 ? Math.max(0, outside * scale + CLEAR - rest) : 0);
  return { before: beyond(-from), after: beyond(to - length) };
}
