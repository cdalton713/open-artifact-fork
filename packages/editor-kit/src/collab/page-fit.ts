/** What the page under the comments leaves them: room for a scrollbar at the right edge, and a phone's small screen. */

/** How wide a scrollbar that takes room is here; 0 where scrollbars lie over the page. */
let scrollbar: number | undefined;

function scrollbarWidth(doc: Document): number {
  if (scrollbar !== undefined) return scrollbar;
  const probe = doc.createElement('div');
  probe.style.cssText = 'position:absolute;top:-200px;width:100px;height:100px;overflow:scroll';
  doc.body.append(probe);
  scrollbar = probe.offsetWidth - probe.clientWidth;
  probe.remove();
  return scrollbar;
}

/** How much of a scrollbar at the right edge the window does not already keep clear: one in a part of the page. */
export const uncoveredScrollbar = (bar: number, windowWidth: number, pageWidth: number): number => Math.max(0, bar - (windowWidth - pageWidth));

/** How far the comments panel keeps from the right edge for a scrollbar under it. */
export const scrollbarInset = (win: Window): number =>
  uncoveredScrollbar(scrollbarWidth(win.document), win.innerWidth, win.document.documentElement.clientWidth);

/** A phone, not a tablet: its screen has no room at the edges. */
export const isPhone = (userAgent: string): boolean => /\bMobile\b/.test(userAgent) && ['iPhone', 'Android'].some((name) => userAgent.includes(name));
