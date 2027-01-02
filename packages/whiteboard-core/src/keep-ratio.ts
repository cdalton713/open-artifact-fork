/**
 * Resizing in proportion: which shapes and selections keep their width to
 * height.
 */

import type { BoardElement, ShapeKind } from './schema.ts';

/** Sides this close count as equal: a circle, not an oval. */
const ROUND_WITHIN = 0.5;

/** The parts of a box that decide whether it keeps its ratio. */
export interface RatioBox {
  kind?: ShapeKind;
  w: number;
  h: number;
  keepRatio?: boolean;
}

/** Whether a shape's box resizes in proportion: as it was set, or because it is a circle. */
export function boxKeepsRatio(box: RatioBox): boolean {
  return box.keepRatio ?? (box.kind === 'ellipse' && Math.abs(box.w - box.h) < ROUND_WITHIN);
}

/** Whether an item is a shape that resizes in proportion ({@link boxKeepsRatio}). */
export function keepsRatio(element: BoardElement): boolean {
  return element.type === 'shape' && boxKeepsRatio(element);
}

/** Whether items resized together keep their proportions: each of them does, or one shape is set to. */
export function selectionKeepsRatio(elements: readonly BoardElement[]): boolean {
  if (elements.length === 0) return false;
  return elements.every(keepsRatio) || elements.some((element) => element.type === 'shape' && element.keepRatio === true);
}

/** `after`, left free to stretch when a typed size only happened to make an oval round. */
export function releaseRatioLock(before: BoardElement, after: BoardElement): BoardElement {
  return after.type === 'shape' && keepsRatio(after) && !keepsRatio(before) ? { ...after, keepRatio: false } : after;
}
