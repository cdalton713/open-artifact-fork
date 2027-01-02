/**
 * Keeping what the keyboard works on in sight: how far the stage has to
 * scroll for a rectangle (an element, the caret) to show inside the part of
 * the stage the floating cards leave uncovered.
 */

/** A rectangle by its edges (client coordinates). */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** A distance along each axis. */
export interface Offset {
  x: number;
  y: number;
}

/** Asks the stage to bring the selected element (or the caret) into view: sent after a keyboard selection. */
export const REVEAL_FOCUS_EVENT = 'open-artifacts-slides:reveal-focus';

/** Sent just before a zoom step, so the stage can keep in view what was in view. */
export const ZOOM_STEP_EVENT = 'open-artifacts-slides:zoom-step';

/** Asks the stage to zoom to the selection. */
export const ZOOM_SELECTION_EVENT = 'open-artifacts-slides:zoom-selection';

/** Asks the view on screen to show the match the find bar moved to. */
export const SHOW_MATCH_EVENT = 'open-artifacts-slides:show-match';

/** Room left around the selection when the stage zooms to it, in screen pixels. */
const SELECTION_ROOM = 48;

/**
 * The scale that makes `box` (on screen at `scale`) fill `view` with some
 * room around it, kept within `min` and `max`.
 */
export function scaleToShow(view: Box, box: Box, scale: number, min: number, max: number): number {
  const width = Math.max(1, box.right - box.left);
  const height = Math.max(1, box.bottom - box.top);
  const roomX = Math.max(1, view.right - view.left - SELECTION_ROOM * 2);
  const roomY = Math.max(1, view.bottom - view.top - SELECTION_ROOM * 2);
  const next = scale * Math.min(roomX / width, roomY / height);
  return Math.min(max, Math.max(min, next));
}

/** The smallest box holding every box given, or null for none. */
export function unionBox(boxes: readonly Box[]): Box | null {
  if (!boxes.length) return null;
  return boxes.reduce((all, box) => ({
    left: Math.min(all.left, box.left),
    top: Math.min(all.top, box.top),
    right: Math.max(all.right, box.right),
    bottom: Math.max(all.bottom, box.bottom),
  }));
}

/** `box` shrunk by `inset` on each side. */
export function insetBox(box: Box, inset: Partial<Box>): Box {
  return {
    left: box.left + (inset.left ?? 0),
    top: box.top + (inset.top ?? 0),
    right: box.right - (inset.right ?? 0),
    bottom: box.bottom - (inset.bottom ?? 0),
  };
}

/** True when the two rectangles share some area. */
export function overlaps(a: Box, b: Box): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/** True when `inner` stays within `outer`, or sticks out of it by less than `slack`. */
export function contains(outer: Box, inner: Box, slack = 0): boolean {
  return inner.left > outer.left - slack && inner.top > outer.top - slack && inner.right < outer.right + slack && inner.bottom < outer.bottom + slack;
}

/** How far to scroll for the top left corner of `box` to come to the middle of `view`. */
export function cornerToMiddle(view: Box, box: Box): Offset {
  return { x: box.left - (view.left + view.right) / 2, y: box.top - (view.top + view.bottom) / 2 };
}

/** Room between a floating card and what is moved out from under it, in screen pixels. */
const CARD_GAP = 8;

/** How far to scroll down for `box` to come out below a card lying over it (negative scrolls up); 0 when the card is not over it. */
export function clearOfCard(card: Box, box: Box): number {
  return overlaps(card, box) ? box.top - card.bottom - CARD_GAP : 0;
}

/** Room the caret keeps from the view's edges while typing: a fifth of the view each way. */
export function caretRoom(view: Box): Offset {
  return { x: Math.max(0, view.right - view.left) / 5, y: Math.max(0, view.bottom - view.top) / 5 };
}

/**
 * Scrolling along one axis that brings [start, end] inside [viewStart,
 * viewEnd] with `margin` to spare, moving as little as possible (0 when it is
 * already there). The margin shrinks to what the view can spare; a target
 * longer than the view shows its start.
 */
function axisOffset(viewStart: number, viewEnd: number, start: number, end: number, margin: number): number {
  const room = viewEnd - viewStart;
  const length = end - start;
  if (room <= 0) return 0;
  if (length >= room) return start - viewStart;
  const spare = Math.max(0, Math.min(margin, (room - length) / 2));
  if (start < viewStart + spare) return start - (viewStart + spare);
  if (end > viewEnd - spare) return end - (viewEnd - spare);
  return 0;
}

/** How far to scroll (right and down positive) so `target` shows in `view` with `margin` around it. */
export function revealOffset(view: Box, target: Box, margin: Offset | number = 0): Offset {
  const m = typeof margin === 'number' ? { x: margin, y: margin } : margin;
  return {
    x: axisOffset(view.left, view.right, target.left, target.right, m.x),
    y: axisOffset(view.top, view.bottom, target.top, target.bottom, m.y),
  };
}

/**
 * Scrolls `list`, and nothing around it, just enough for `item` to show, or to have it in the middle. `scrollIntoView`
 * scrolls everything around the list too: in a deck shown in another artifact, that takes the page around it to the deck.
 */
export function revealInList(list: Element, item: Element, place: 'nearest' | 'middle' = 'nearest'): void {
  const { scrollMarginTop, scrollMarginBottom } = getComputedStyle(item);
  const target = insetBox(item.getBoundingClientRect(), { top: -parseFloat(scrollMarginTop), bottom: -parseFloat(scrollMarginBottom) });
  const view = list.getBoundingClientRect();
  const { x, y } = revealOffset(view, target);
  const top = place === 'middle' ? (target.top + target.bottom - view.top - view.bottom) / 2 : y;
  if (x || top) list.scrollBy({ left: x, top, behavior: 'instant' });
}
