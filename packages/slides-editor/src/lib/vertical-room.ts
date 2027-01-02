/** Upright text without a height of its own folds into another column before it leaves the slide. */

import { SLIDE_HEIGHT, type StyleMap } from '@openartifactsai/slides-core';

/** A `top` or `bottom` in slide px: a length, a share of the height, or a `calc()` adding the two up. */
function offsetIn(value: string | undefined, whole: number): number | null {
  if (value === undefined || value === 'auto') return null;
  const terms = value.startsWith('calc(') ? value.slice(5, -1).split(' ') : [value];
  let sum = 0;
  let sign = 1;
  for (const term of terms) {
    if (term === '+' || term === '-') {
      sign = term === '-' ? -1 : 1;
      continue;
    }
    const amount = Number.parseFloat(term);
    if (!Number.isFinite(amount)) return null;
    sum += sign * (term.endsWith('%') ? (amount / 100) * whole : amount);
  }
  return sum;
}

/** How far down a pinned box may reach: to the slide's edge, or as far below the slide's middle as above it. */
export function roomDown(style: StyleMap, slideHeight: number): number {
  const place = offsetIn(style.top, slideHeight) ?? offsetIn(style.bottom, slideHeight) ?? 0;
  const centered = style.top !== undefined && /translate(?:Y\(|\([^,)]*,)\s*-50%/.test(style.transform ?? '');
  const room = centered ? slideHeight - 2 * Math.abs(place - slideHeight / 2) : slideHeight - place;
  return room > 0 ? room : slideHeight;
}

/** The size an upright, pinned text takes on the slide, or null for text that keeps its own. */
export function uprightSize(style: StyleMap, topLevel: boolean): { height: string; maxHeight: string } | null {
  if (!style['writing-mode']?.startsWith('vertical') || style.position !== 'absolute') return null;
  const stretched = style.top !== undefined && style.bottom !== undefined;
  if (stretched || (style.height !== undefined && style.height !== 'auto')) return null;
  return { height: 'max-content', maxHeight: `${topLevel ? roomDown(style, SLIDE_HEIGHT) : SLIDE_HEIGHT}px` };
}
