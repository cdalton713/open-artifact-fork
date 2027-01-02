/**
 * Taps beside a handle. A finger is given room around the small handles of
 * the selection, and that room covers the words it stands on: a tap there
 * that never became a drag is a tap on those words.
 */

import { acceptsLabel, isTextual, nodeAt, type Slide } from '@openartifactsai/slides-core';
import { useStageGesture } from './store.ts';
import { PICK_UP_MS } from './touch-press.ts';
import { DRAG_THRESHOLD, hitPath, pressOf, stackAt, type Press, type StageContext } from './gestures.ts';

const DRAWN_HANDLES = '[data-resize-handle], [data-multi-resize-handle], [data-turn-handle], [data-open-artifacts-table-line] > span';

const covers = (rect: DOMRect, x: number, y: number): boolean => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;

/** True when the words of an element have a drawn line at a client point. */
function onWords(el: Element, x: number, y: number): boolean {
  const words = document.createRange();
  words.selectNodeContents(el);
  return Boolean(words.toString().trim()) && Array.from(words.getClientRects()).some((line) => covers(line, x, y));
}

/** True when the topmost thing on the slide at a client point is words to type in; `inCell` settles for any part of a table cell. */
function wordsAt(ctx: StageContext, slide: Slide, x: number, y: number, press: Press, inCell: boolean): boolean {
  const el = stackAt(ctx, slide, x, y, press)[0];
  const path = el ? hitPath(el, ctx.root) : null;
  const node = path && nodeAt(slide, path);
  if (!el || !node) return false;
  const cell = el.closest('[data-open-artifacts-cell]');
  if (cell) return inCell || onWords(cell, x, y);
  return (isTextual(node) || acceptsLabel(node)) && onWords(el.closest('[data-open-artifacts-path]')!, x, y);
}

/**
 * Watches a press on a handle of the selection (one that turns the element,
 * or a finger on any other) and calls `tap` when it is let go where it
 * landed, beside every drawn handle and on words. The release is marked as
 * handled then.
 */
export function watchHandleTap(ctx: StageContext, slide: Slide, down: PointerEvent, tap: (x: number, y: number) => void): void {
  const target = down.target as Element;
  const line = target.closest('[data-open-artifacts-table-line]');
  if (!target.closest('[data-turn-handle]') && !(down.pointerType === 'touch' && (line || target.closest('[data-resize-handle], [data-resize-edge]')))) return;
  const { clientX: x, clientY: y } = down;
  const watch = new AbortController();
  const options = { capture: true, signal: watch.signal };
  for (const type of ['pointerdown', 'pointercancel'] as const) window.addEventListener(type, () => watch.abort(), options);
  window.addEventListener('pointerup', (up) => {
    watch.abort();
    const moved = Math.hypot(up.clientX - x, up.clientY - y) >= DRAG_THRESHOLD || useStageGesture.getState().draft !== null;
    if (moved || up.pointerId !== down.pointerId || up.timeStamp - down.timeStamp >= PICK_UP_MS) return;
    const overlay = target.closest('[data-open-artifacts-overlay]');
    if (Array.from(overlay?.querySelectorAll(DRAWN_HANDLES) ?? []).some((handle) => covers(handle.getBoundingClientRect(), x, y))) return;
    if (!wordsAt(ctx, slide, x, y, pressOf(down), line !== null)) return;
    up.preventDefault();
    tap(x, y);
  }, options);
}
