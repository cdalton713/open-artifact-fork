/**
 * Where an element shows and which way it is turned, from its styles and its ancestors': for what
 * has no lines of text to tell by.
 */

import { hasRoom } from './measure.ts';
import type { Turn } from './text-layer.ts';

export interface DrawnBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** How far from level a direction may be and still count as up or down the page. */
const STEEP = 8;

const styleOf = (element: Element): CSSStyleDeclaration => element.ownerDocument.defaultView!.getComputedStyle(element);

/** The way a line runs that goes along (x, y); undefined for one that is not close to vertical. */
export function turnAlong(x: number, y: number): Turn | undefined {
  if (Math.abs(y) <= STEEP * Math.abs(x)) return undefined;
  return y > 0 ? 'down' : 'up';
}

/** The way text in an element reads, by its writing mode and every transform on it. */
export function styledTurn(element: Element): Turn | undefined {
  const { DOMMatrix } = element.ownerDocument.defaultView!;
  const { writingMode } = styleOf(element);
  let [x, y] = writingMode === 'horizontal-tb' ? [1, 0] : [0, writingMode === 'sideways-lr' ? -1 : 1];
  for (let at: Element | null = element; at; at = at.parentElement) {
    const { transform } = styleOf(at);
    if (!transform || transform === 'none') continue;
    const { a, b, c, d } = new DOMMatrix(transform);
    [x, y] = [a * x + c * y, b * x + d * y];
  }
  return turnAlong(x, y);
}

/** The part of an element that nothing between it and the page cuts off. */
export function visibleBox(element: Element, page: Element): DrawnBox | undefined {
  const rect = element.getBoundingClientRect();
  let { left, right, top, bottom } = rect;
  for (let at = element.parentElement; at && at !== page; at = at.parentElement) {
    const { overflowX, overflowY } = styleOf(at);
    if (overflowX === 'visible' && overflowY === 'visible') continue;
    const edge = at.getBoundingClientRect();
    left = Math.max(left, edge.left);
    right = Math.min(right, edge.right);
    top = Math.max(top, edge.top);
    bottom = Math.min(bottom, edge.bottom);
  }
  return right - left > 0.01 && bottom - top > 0.01 ? { left, right, top, bottom } : undefined;
}

const TOKEN = /^(mi|mn|mo|mtext|ms)$/;

/** A fraction's bar, or the first character a formula draws: what its line goes through the middle of. */
function mainPart(element: Element): { x: number; y: number } | undefined {
  const rect = element.getBoundingClientRect();
  if (!hasRoom(rect)) return undefined;
  if (TOKEN.test(element.localName)) return { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
  if (element.localName === 'mfrac') {
    const [over, under] = Array.from(element.children, (child) => child.getBoundingClientRect());
    if (over && under) {
      const apart = Math.abs(over.top + over.bottom - under.top - under.bottom) > Math.abs(over.left + over.right - under.left - under.right);
      const [first, second] = (apart ? over.top < under.top : over.left < under.left) ? [over, under] : [under, over];
      return apart ? { x: (rect.left + rect.right) / 2, y: (first.bottom + second.top) / 2 } : { x: (first.right + second.left) / 2, y: (rect.top + rect.bottom) / 2 };
    }
  }
  for (const child of Array.from(element.children)) {
    const part = mainPart(child);
    if (part) return part;
  }
  return undefined;
}

/** What a formula's characters cover, and the point its line goes through; undefined when nothing of it is drawn. */
export function formulaBox(math: Element): (DrawnBox & { x: number; y: number }) | undefined {
  const main = mainPart(math);
  if (!main) return undefined;
  const parts = Array.from(math.querySelectorAll('mi,mn,mo,mtext,ms'), (part) => part.getBoundingClientRect()).filter(hasRoom);
  return {
    ...main,
    left: Math.min(...parts.map((part) => part.left)),
    right: Math.max(...parts.map((part) => part.right)),
    top: Math.min(...parts.map((part) => part.top)),
    bottom: Math.max(...parts.map((part) => part.bottom)),
  };
}
