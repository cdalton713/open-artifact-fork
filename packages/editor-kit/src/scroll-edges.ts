/**
 * Which ends of a sideways scroller still hide something. The ends are marked on the scroller, whose edge fades
 * there (`styles.css`).
 */

/** Where a scroller stands. */
export type ScrollPlace = Pick<Element, 'scrollLeft' | 'scrollWidth' | 'clientWidth'>;

/** The ends with more to scroll to. A zoomed page stops at fractions, so an end this close (px) is reached. */
export function moreEdges({ scrollLeft, scrollWidth, clientWidth }: ScrollPlace): { start: boolean; end: boolean } {
  return { start: scrollLeft > 1, end: scrollLeft < scrollWidth - clientWidth - 2 };
}

/** Keeps `data-more-start` and `data-more-end` on `scroller` as it scrolls and as its size and content change. */
export function markMoreEdges(scroller: HTMLElement): () => void {
  let frame = 0;
  const mark = (): void => {
    frame = 0;
    const { start, end } = moreEdges(scroller);
    scroller.toggleAttribute('data-more-start', start);
    scroller.toggleAttribute('data-more-end', end);
  };
  const soon = (): void => {
    frame ||= requestAnimationFrame(mark);
  };
  const size = new ResizeObserver(soon);
  size.observe(scroller);
  const content = new MutationObserver(soon);
  content.observe(scroller, { subtree: true, childList: true, characterData: true, attributeFilter: ['class', 'style', 'hidden'] });
  scroller.addEventListener('scroll', soon, { passive: true });
  mark();
  return () => {
    cancelAnimationFrame(frame);
    size.disconnect();
    content.disconnect();
    scroller.removeEventListener('scroll', soon);
    scroller.removeAttribute('data-more-start');
    scroller.removeAttribute('data-more-end');
  };
}
