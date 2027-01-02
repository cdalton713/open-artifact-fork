/** Where something put down at a point goes, on the slide or on the board around it. */

import type { Rect } from '@openartifactsai/slides-core';
import type { Point, Size } from './free-spot.ts';

/** How far each of several things put down together sits from the one before. */
const CASCADE = 32;

const TEXT_WIDTH = 800;
/** The narrowest text box a click near the far edge makes. */
const TEXT_LEAST = 120;

export function offSlide(p: Point, slide: Size): boolean {
  return p.x < 0 || p.y < 0 || p.x > slide.w || p.y > slide.h;
}

/** `size` centered at `at`, the `n`th of `of` put down there together. On the slide they stay on it, closer together when they must. */
export function placeAt(at: Point, size: Size, slide: Size, n = 0, of = 1): Rect {
  const off = offSlide(at, slide);
  const start = (center: number, length: number, extent: number): number => {
    const from = center - length / 2;
    if (off) return Math.round(from + n * CASCADE);
    const first = Math.max(0, Math.round(from));
    if (of === 1) return first;
    const room = Math.max(0, extent - length);
    const step = Math.min(CASCADE, room / (of - 1));
    return Math.min(first, Math.max(0, Math.round(extent - length - (of - 1) * step))) + Math.round(n * step);
  };
  return { x: start(at.x, size.w, slide.w), y: start(at.y, size.h, slide.h), ...size };
}

/** `size` as large as it fits in `box`, centered. */
function inBox(size: Size, box: Rect): Rect {
  const scale = Math.min(box.w / size.w, box.h / size.h);
  const w = Math.round(size.w * scale);
  const h = Math.round(size.h * scale);
  return { x: Math.round(box.x + (box.w - w) / 2), y: Math.round(box.y + (box.h - h) / 2), w, h };
}

/** Like `placeAt`, but the first of them goes into `box` when there is one. The others are placed as if it were not with them. */
export function placeTogether(at: Point, size: Size, slide: Size, n: number, of: number, box?: Rect): Rect {
  if (!box) return placeAt(at, size, slide, n, of);
  return n === 0 ? inBox(size, box) : placeAt(at, size, slide, n - 1, of - 1);
}

/** A new text box for a click at `from`, or a drag from there to `toX`. Right-to-left slides grow it leftward. */
export function placeText(from: Point, height: number, slide: Size, toX?: number, rtl = false): Rect {
  const top = from.y - height / 2;
  if (offSlide(from, slide) || (toX !== undefined && offSlide({ x: toX, y: from.y }, slide))) {
    if (toX !== undefined) return { x: Math.round(Math.min(from.x, toX)), y: Math.round(top), w: Math.round(Math.abs(toX - from.x)), h: height };
    // Beside the slide it fills the room up to the edge and reaches in only when that is too narrow.
    const room = rtl ? from.x - slide.w : -from.x;
    const w = room > 0 ? Math.round(Math.min(TEXT_WIDTH, Math.max(TEXT_WIDTH / 2, room))) : TEXT_WIDTH;
    const inward = room > 0 ? Math.max(0, w - room) : 0;
    return { x: Math.round(rtl ? from.x - w + inward : from.x - inward), y: Math.round(top), w, h: height };
  }
  const y = Math.round(Math.min(Math.max(0, top), slide.h - height));
  if (toX === undefined && !rtl) {
    const x = Math.round(Math.min(from.x, slide.w - TEXT_LEAST));
    return { x, y, w: Math.min(TEXT_WIDTH, slide.w - x), h: height };
  }
  const right = toX === undefined ? Math.max(from.x, TEXT_LEAST) : Math.max(from.x, toX);
  const left = toX === undefined ? Math.max(0, right - TEXT_WIDTH) : Math.min(from.x, toX);
  const w = Math.min(slide.w, Math.round(right - left));
  return { x: Math.round(Math.min(left, slide.w - w)), y, w, h: height };
}
