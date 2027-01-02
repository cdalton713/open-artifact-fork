/** Where a pasted object goes on the slide. */

import {
  isPinned,
  isTextual,
  patchStyle,
  pinNode,
  pinnedRectOf,
  pxValue,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  translateConnector,
  type SlideNode,
} from '@openartifactsai/slides-core';
import type { Size } from './free-spot.ts';

/** How far a copy pasted onto its own slide lands from the original. */
const NUDGE = 24;
/** For an object that sized itself where it was, when the clipboard does not say how large that was. */
const UNKNOWN: Size = { w: 800, h: 200 };

function nudged(value: string | undefined): string | undefined {
  const at = value === '0' ? 0 : Number(/^(-?[\d.]+)px$/.exec(value ?? '')?.[1] ?? NaN);
  return Number.isNaN(at) ? value : pxValue(at + NUDGE);
}

function besideOriginal(node: SlideNode): SlideNode {
  if (node.kind === 'connector') return translateConnector(node, NUDGE, NUDGE, undefined, undefined, true);
  const rect = pinnedRectOf(node);
  if (rect) return { ...node, style: { ...node.style, left: pxValue(rect.x + NUDGE), top: pxValue(rect.y + NUDGE) } } as SlideNode;
  return { ...node, style: patchStyle(node.style, { left: nudged(node.style.left), top: nudged(node.style.top) }) } as SlideNode;
}

function centered(node: SlideNode, drawn: Size | null): SlideNode {
  const width = Number.parseFloat(node.style.width ?? '') || UNKNOWN.w;
  const height = Number.parseFloat(node.style.height ?? '') || UNKNOWN.h;
  const { w, h } = drawn ?? { w: width, h: height };
  const rect = { x: (SLIDE_WIDTH - w) / 2, y: (SLIDE_HEIGHT - h) / 2, w: Math.ceil(w), h };
  const placed = pinNode(node, rect, false);
  if (drawn === null || !(isTextual(node) || node.kind === 'table')) return placed;
  return { ...placed, style: patchStyle(placed.style, { height: undefined }) } as SlideNode;
}

/**
 * A pasted object in its place: where it was, a step aside on the slide it
 * came from; one taken out of a layout goes to the middle at the size it was
 * `drawn` at, words and tables still as tall as they need.
 */
export function placePasted(node: SlideNode, drawn: Size | null, ontoOwnSlide: boolean): SlideNode {
  if (!isPinned(node)) return centered(node, drawn);
  return ontoOwnSlide ? besideOriginal(node) : node;
}
