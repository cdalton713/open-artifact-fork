/** Shows the person a part of the page: whether it can be seen at all, and scrolling it clear of what stays fixed over the page. */

/** Kept between a part and what is above it, in px. */
const GAP = 16;
/** A header is looked for in steps of this many px. */
const SAMPLE = 8;

const isWindowBox = (el: Element): boolean => el === document.body || el === document.documentElement;
const overflows = (el: Element): boolean => el.scrollHeight > el.clientHeight + 2;
/** Scrolled by the person on its own, inside the page. */
const isScroller = (el: Element): boolean => !isWindowBox(el) && overflows(el) && ['auto', 'scroll'].includes(getComputedStyle(el).overflowY);

/** The elements around `el`, from its parent out. */
function* around(el: Element): Generator<Element> {
  for (let up = el.parentElement; up; up = up.parentElement) yield up;
}

/** Laid out, not hidden, and not in something that cuts off what does not fit in it (a closed panel, a slide off the stage). */
export function canBeSeen(el: Element): boolean {
  if (!el.getClientRects().length || el.checkVisibility?.({ visibilityProperty: true }) === false) return false;
  for (const box of around(el)) {
    const { overflowX, overflowY } = getComputedStyle(box);
    const cuts = (overflow: string): boolean => overflow === 'hidden' || overflow === 'clip';
    if (cuts(overflowY) && overflows(box)) return false;
    if (cuts(overflowX) && !isWindowBox(box) && box.scrollWidth > box.clientWidth + 2) return false;
  }
  return true;
}

/** It, or something around it short of a box of its own scrolling, stays put while the page scrolls. */
function staysPut(el: Element): boolean {
  for (const at of [el, ...around(el)]) {
    if (at !== el && isScroller(at)) return false;
    if (['fixed', 'sticky'].includes(getComputedStyle(at).position)) return true;
  }
  return false;
}

/** How far down the screen the headers over `el` reach, from `from`; one that reaches below `limit` is no header. */
function headersEnd(el: Element, from: number, limit: number): number {
  const box = el.getBoundingClientRect();
  const x = (Math.max(box.left, 0) + Math.min(box.right, innerWidth)) / 2;
  let end = from;
  for (let y = from + 1; y < Math.min(end + 5 * SAMPLE, limit); y += SAMPLE) {
    for (const over of document.elementsFromPoint(x, y)) {
      if (over === el || el.contains(over) || over.contains(el)) break;
      const bar = [over, ...around(over)].find((at) => ['fixed', 'sticky'].includes(getComputedStyle(at).position));
      if (!bar || bar.contains(el)) continue;
      const { bottom } = bar.getBoundingClientRect();
      // A sticky heading further down the page is not over what comes before it.
      const later = getComputedStyle(bar).position === 'sticky' && !!(el.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING);
      if (!later && bottom <= limit) end = Math.max(end, bottom);
    }
  }
  return end;
}

/** The part of the screen `box` shows its content in. */
function screenOf(box: Element): { top: number; bottom: number } {
  if (isWindowBox(box)) return { top: 0, bottom: innerHeight };
  const top = box.getBoundingClientRect().top + box.clientTop;
  return { top: Math.max(0, top), bottom: Math.min(innerHeight, top + box.clientHeight) };
}

/** Nothing to scroll for: all of it is on the screen, or it is taller than that and starts near the top. A heading has its text below it, so it is wanted in the upper half. */
function isWellPlaced(el: Element): boolean {
  let { top, bottom } = { top: 0, bottom: innerHeight };
  for (const box of around(el)) {
    if (!isScroller(box)) continue;
    const screen = screenOf(box);
    [top, bottom] = [Math.max(top, screen.top), Math.min(bottom, screen.bottom)];
  }
  const room = bottom - top;
  const rect = el.getBoundingClientRect();
  const start = headersEnd(el, Math.max(top, rect.top), bottom);
  if (start > Math.max(top, rect.top) + 1) return false;
  if (rect.height > room) return rect.top >= top - 1 && rect.top <= top + room / 4;
  return rect.top >= top && rect.bottom <= bottom && !(/^H[1-6]$/.test(el.tagName) && rect.top > top + room / 2);
}

/**
 * Scrolls the page, and each box inside it, until the person sees `el`: in the middle, or from its start when it is
 * taller than half the screen, below any header there. Stays where it is when `el` is well in view already, and for
 * something fixed on the screen. Says whether it scrolled.
 */
export function bringIntoView(el: Element, { instant = false }: { instant?: boolean } = {}): boolean {
  if (staysPut(el) || isWellPlaced(el)) return false;
  const page = document.scrollingElement ?? document.documentElement;
  const boxes = [...[...around(el)].filter(isScroller), page];
  const before = boxes.map((box) => box.scrollTop);
  // Tried first without the person seeing it: which headers stick shows only once the page is there.
  for (const box of boxes) {
    const { top, bottom } = screenOf(box);
    const { height } = el.getBoundingClientRect();
    const place = (from: number): void => {
      const room = bottom - from;
      const start = height > room / 2 ? Math.min(GAP, Math.max(0, room - height)) : (room - height) / 2;
      box.scrollTo({ top: box.scrollTop + el.getBoundingClientRect().top - from - start, behavior: 'instant' });
    };
    place(top);
    const clear = headersEnd(el, top, bottom);
    if (clear > top) place(clear);
  }
  const after = boxes.map((box) => box.scrollTop);
  if (after.every((top, i) => Math.abs(top - before[i]!) < 1)) return false;
  if (instant || matchMedia('(prefers-reduced-motion: reduce)').matches) return true;
  boxes.forEach((box, i) => box.scrollTo({ top: before[i], behavior: 'instant' }));
  boxes.forEach((box, i) => box.scrollTo({ top: after[i], behavior: 'smooth' }));
  return true;
}
