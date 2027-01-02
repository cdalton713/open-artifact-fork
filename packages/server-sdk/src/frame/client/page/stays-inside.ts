/**
 * A page shown inside another artifact moves only itself. Browsers scroll every page around an element that a script
 * scrolls to or focuses; here that happens only while the person acts in this page.
 */

import { goThrough } from './browser-calls.ts';
import { isRecord, scrollBoxTo } from './frame.ts';
import { movesPageAround } from './page-around.ts';

interface Span {
  start: number;
  end: number;
}
/** How far to scroll so that `box` stands in `view` as `scrollIntoView` aligns it. */
export function shiftInto(view: Span, box: Span, align: ScrollLogicalPosition): number {
  const starts = box.start - view.start;
  const ends = box.end - view.end;
  if (align === 'start') return starts;
  if (align === 'end') return ends;
  if (align === 'center') return (starts + ends) / 2;
  // In view, or over both of its ends: near enough. Else by the shorter way.
  if (starts * ends <= 0) return 0;
  return Math.abs(starts) < Math.abs(ends) ? starts : ends;
}

const parentBox = (el: Element): Element | null => el.assignedSlot ?? el.parentElement ?? (el.parentNode instanceof ShadowRoot ? el.parentNode.host : null);
const px = (length: string): number => parseFloat(length) || 0;

/** `scrollIntoView` by this page's own scrolling boxes alone. */
function scrollIntoPage(el: Element, where: ScrollIntoViewOptions): void {
  if (el.getClientRects().length === 0) return;
  const page = document.scrollingElement;
  const own = getComputedStyle(el);
  let { position } = own;
  for (let box = el === page ? el : parentBox(el); box && position !== 'fixed'; box = parentBox(box)) {
    const style = getComputedStyle(box);
    ({ position } = style);
    if (box !== page && style.overflowX === 'visible' && style.overflowY === 'visible') continue;
    const at = el.getBoundingClientRect();
    const around = box === page ? { top: 0, left: 0 } : box.getBoundingClientRect();
    const top = around.top + box.clientTop;
    const left = around.left + box.clientLeft;
    const down = shiftInto(
      { start: top + px(style.scrollPaddingTop), end: top + box.clientHeight - px(style.scrollPaddingBottom) },
      { start: at.top - px(own.scrollMarginTop), end: at.bottom + px(own.scrollMarginBottom) },
      where.block ?? 'start',
    );
    const across = shiftInto(
      { start: left + px(style.scrollPaddingLeft), end: left + box.clientWidth - px(style.scrollPaddingRight) },
      { start: at.left - px(own.scrollMarginLeft), end: at.right + px(own.scrollMarginRight) },
      where.inline ?? 'nearest',
    );
    if (down || across) scrollBoxTo(box, box.scrollTop + down, box.scrollLeft + across);
  }
}

/** Keeps the page's scrolling and focus to itself. Returns what to call when the page around sent this one somewhere. */
export function staysInside(): () => void {
  // What happened last, as a count that only grows.
  let moment = 0;
  /** The person used this page; the page around sent it somewhere; the keyboard went elsewhere; the page read its scroll position. */
  const last = { used: 0, sent: 0, left: 0, read: 0 };
  const now = (what: keyof typeof last): void => void (last[what] = ++moment);
  addEventListener('blur', () => now('left'));
  for (const type of ['pointerdown', 'mousedown', 'keydown', 'click']) addEventListener(type, (ev) => void (ev.isTrusted && now('used')), true);
  const personActs = (): boolean => {
    if (last.sent > last.used) return false;
    const use = navigator.userActivation;
    return !use || (use.isActive && last.used >= last.left) || (use.hasBeenActive && document.hasFocus());
  };

  goThrough(Element.prototype, 'scrollIntoView', (browser, on, [where]) => {
    if (personActs() || !(on instanceof Element)) return browser(where);
    scrollIntoPage(on, isRecord(where) ? where : { block: where === false ? 'end' : 'start' });
  });
  for (const kind of [HTMLElement, SVGElement, ...(typeof MathMLElement === 'undefined' ? [] : [MathMLElement])]) {
    goThrough(kind.prototype, 'focus', (browser, on, [options]) => {
      const quiet = isRecord(options) && options.preventScroll === true;
      if (quiet || last.used >= last.sent || !(on instanceof Element)) return browser(options);
      browser({ ...(isRecord(options) ? options : {}), preventScroll: true });
      if (on !== document.body && on.matches(':focus')) scrollIntoPage(on, { block: 'nearest' });
    });
  }

  for (const position of ['scrollY', 'pageYOffset']) {
    goThrough(window, position, (browser) => {
      now('read');
      return browser();
    });
  }
  movesPageAround(personActs, () => last.read > last.used);
  return () => now('sent');
}
