/** What is painted behind words: the fills from front to back, as far as the first opaque one. */

import { parseColor } from '../highlight.ts';
import { STATE_STYLE_ATTRIBUTE } from '../pseudo-style.ts';
import type { Backdrop } from '../protocol.ts';

const DRAWN = new Set(['img', 'video', 'canvas', 'iframe', 'svg', 'td', 'th']);

/** Whether an element shows anything besides a flat fill, which could change the color behind words. */
function decorated(element: Element, style: CSSStyleDeclaration): boolean {
  if (DRAWN.has(element.tagName.toLowerCase()) || element.closest('svg') || element.hasAttribute(STATE_STYLE_ATTRIBUTE)) return true;
  const set = (value: string | undefined, rest = 'none') => value !== undefined && value !== '' && value !== rest;
  if (set(style.backgroundImage) || set(style.boxShadow) || set(style.borderImageSource)) return true;
  if (set(style.filter) || set(style.backdropFilter) || set(style.maskImage) || set(style.mixBlendMode, 'normal')) return true;
  if (Number(style.opacity) < 1) return true;
  if ([style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].some((width) => Number.parseFloat(width) > 8)) return true;
  return ['::before', '::after'].some((part) => !['', 'none', 'normal'].includes(getComputedStyle(element, part).content));
}

/** Reads `elements`, front to back. */
export function backdropOf(elements: Iterable<Element>): Backdrop {
  const fills: string[] = [];
  let flat = true;
  let ink = '';
  let picture = false;
  for (const element of elements) {
    const style = getComputedStyle(element);
    ink ||= style.color;
    if (style.backgroundImage !== 'none' && style.backgroundImage !== '') picture = true;
    if (decorated(element, style)) flat = false;
    const fill = style.backgroundColor;
    const alpha = parseColor(fill)?.[3];
    if (alpha === 0) continue;
    fills.push(fill);
    if (alpha === 1) break;
  }
  return { fills, ink, picture, flat };
}

export function* withAncestors(element: Element): Iterable<Element> {
  for (let node: Element | null = element; node; node = node.parentElement) yield node;
}
