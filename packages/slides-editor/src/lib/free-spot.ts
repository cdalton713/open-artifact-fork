/**
 * Where something inserted without a place of its own goes: the usual spot
 * when nothing is there, else the nearest clear one.
 */

import type { Rect } from '@openartifactsai/slides-core';

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  w: number;
  h: number;
}

/** Sizes a picture or a video is tried at before it gives up on a clear spot. */
export const SHRINKS = [1, 0.8, 0.65, 0.5] as const;

/** Kept clear along the slide's edges. */
const EDGE = 64;
/** Kept clear around what is already there. */
const GAP = 24;
const STEP = 16;
/** Something painted over this much of the slide is its background. */
const BACKDROP_SHARE = 0.7;

/** Positions a step apart, `around` among them, where a box of `size` centered there keeps off both edges. */
function centersAlong(around: number, size: number, extent: number): number[] {
  const first = EDGE + size / 2;
  const last = extent - EDGE - size / 2;
  const centers: number[] = [];
  for (let at = around + Math.ceil((first - around) / STEP) * STEP; at <= last; at += STEP) centers.push(at);
  return centers;
}

/** The center nearest `wanted` where a box of `size` stays clear of `taken`. `wanted` itself may touch the edges. */
export function clearCenter(taken: readonly Rect[], size: Size, wanted: Point, slide: Size): Point | undefined {
  const clear = (x: number, y: number): boolean => {
    const left = x - size.w / 2 - GAP;
    const top = y - size.h / 2 - GAP;
    return !taken.some((r) => r.x + r.w > left && r.x < left + size.w + 2 * GAP && r.y + r.h > top && r.y < top + size.h + 2 * GAP);
  };
  if (clear(wanted.x, wanted.y)) return wanted;
  let nearest: Point | undefined;
  let reach = Infinity;
  for (const y of centersAlong(wanted.y, size.h, slide.h)) {
    for (const x of centersAlong(wanted.x, size.w, slide.w)) {
      const away = Math.hypot(x - wanted.x, y - wanted.y);
      if (away >= reach || !clear(x, y)) continue;
      nearest = { x, y };
      reach = away;
    }
  }
  return nearest;
}

/** The clear spot for `size`, at the first of `shrinks` that has one; undefined when none has. */
export function clearRect(taken: readonly Rect[], size: Size, wanted: Point, slide: Size, shrinks: readonly number[] = [1]): Rect | undefined {
  for (const shrink of shrinks) {
    const w = size.w * shrink;
    const h = size.h * shrink;
    const center = clearCenter(taken, { w, h }, wanted, slide);
    if (center) return { x: center.x - w / 2, y: center.y - h / 2, w, h };
  }
  return undefined;
}

/** A picture, a vector drawing, a page or a canvas counts whole; what is inside is not looked at. */
const WHOLE = 'svg, img, video, iframe, canvas, [data-open-artifacts-kind="image"]';

function paints(el: Element): boolean {
  if (el.matches(`${WHOLE}, [data-open-artifacts-cell]`)) return true;
  const css = getComputedStyle(el);
  if (css.backgroundImage !== 'none') return true;
  if ([css.borderTopWidth, css.borderRightWidth, css.borderBottomWidth, css.borderLeftWidth].some((width) => parseFloat(width) > 0)) return true;
  const alpha = /^rgba\(.*,\s*([\d.]+)\)$/.exec(css.backgroundColor) ?? /\/\s*([\d.]+)\)$/.exec(css.backgroundColor);
  return css.backgroundColor !== 'transparent' && Number(alpha?.[1] ?? 1) > 0;
}

/** The lines of words and the painted elements of a drawn slide, in slide px. */
export function takenAreas(root: HTMLElement, slideWidth: number): Rect[] {
  const base = root.getBoundingClientRect();
  if (!base.width) return [];
  const scale = base.width / slideWidth;
  const words = document.createRange();
  const taken: DOMRect[] = [];
  const look = (el: Element): void => {
    if (paints(el)) {
      const box = el.getBoundingClientRect();
      if (box.width * box.height < BACKDROP_SHARE * base.width * base.height) taken.push(box);
    }
    if (el.matches(WHOLE)) return;
    for (const child of el.childNodes) {
      if (child instanceof Element) look(child);
      else if (child instanceof Text && child.data.trim()) {
        words.selectNodeContents(child);
        taken.push(...words.getClientRects());
      }
    }
  };
  for (const child of root.children) if (child.matches('[data-open-artifacts-path]')) look(child);
  return taken.map((r) => ({ x: (r.left - base.left) / scale, y: (r.top - base.top) / scale, w: r.width / scale, h: r.height / scale }));
}
