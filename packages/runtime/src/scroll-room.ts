/** How far the boxes around an element can still scroll, and to which side. */

/** Px left toward the start (left or top) and toward the end (right or bottom). */
export interface ScrollRoom {
  toStart: number;
  toEnd: number;
}

/** Less than this is a rounding of the layout, not a way to go. */
const ROUNDING_PX = 1;

/** The box around an element on the screen, which its place in the document does not always say: across shadow roots. */
function boxAround({ assignedSlot, parentElement, parentNode }: Element): Element | null {
  if (assignedSlot || parentElement) return assignedSlot ?? parentElement;
  return parentNode instanceof ShadowRoot ? parentNode.host : null;
}

/** The element whose `overflow` the window goes by: the root, or the body where the root has none. */
function windowStyledBy(): Element {
  const root = document.documentElement;
  return document.body && getComputedStyle(root).overflow === 'visible' ? document.body : root;
}

/**
 * The content of a box begins at its right or bottom edge: its scroll position is 0 there and falls below 0 from there.
 * Only a position of 0 leaves it open, and then the style says.
 */
function beginsAtEnd(box: Element, sideways: boolean): boolean {
  const position = sideways ? box.scrollLeft : box.scrollTop;
  if (position !== 0) return position < 0;
  const isWindow = box === document.scrollingElement;
  const { direction, writingMode, display, flexDirection } = getComputedStyle(isWindow ? (document.body ?? box) : box);
  const vertical = /^(?:vertical|sideways)/.test(writingMode);
  // Along the lines of text the direction decides (`sideways-lr` lines go up), across them the writing mode; a reversed
  // flex box turns its own axis.
  const text = sideways !== vertical ? (direction === 'rtl') !== (writingMode === 'sideways-lr') : sideways && writingMode !== 'vertical-lr' && writingMode !== 'sideways-lr';
  const main = /flex/.test(display) && !isWindow ? flexDirection : '';
  const reversed = main === (sideways !== vertical ? 'row-reverse' : 'column-reverse');
  return reversed !== text;
}

/** How far `box` can scroll along an axis, or `null` when it does not scroll. */
export function scrollRoom(box: Element, sideways: boolean): ScrollRoom | null {
  const styledBy = windowStyledBy();
  const isWindow = box === document.scrollingElement;
  const { overflowX, overflowY } = getComputedStyle(isWindow ? styledBy : box);
  const overflow = sideways ? overflowX : overflowY;
  // The window scrolls unless it is told not to; any other box only when it is told to.
  if (isWindow ? overflow === 'hidden' || overflow === 'clip' : box === styledBy || (overflow !== 'auto' && overflow !== 'scroll')) return null;
  const whole = sideways ? box.scrollWidth - box.clientWidth : box.scrollHeight - box.clientHeight;
  const moved = Math.abs(sideways ? box.scrollLeft : box.scrollTop);
  return beginsAtEnd(box, sideways) ? { toStart: whole - moved, toEnd: moved } : { toStart: moved, toEnd: whole - moved };
}

/** Whether one of `boxes` would scroll `by` that much along an axis: only its sign counts. */
export function scrollsAny(boxes: Iterable<Element>, sideways: boolean, by: number): boolean {
  if (by === 0) return false;
  for (const box of boxes) {
    const room = scrollRoom(box, sideways);
    if (room && (by < 0 ? room.toStart : room.toEnd) > ROUNDING_PX) return true;
  }
  return false;
}

/** `element` and the boxes around it, outward. */
export function* outward(element: Element): Generator<Element> {
  for (let at: Element | null = element; at; at = boxAround(at)) yield at;
}
