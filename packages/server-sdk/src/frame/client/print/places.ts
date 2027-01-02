/** Where the page and its boxes are scrolled to. A print changes the width of the window, and with it these places. */

interface Place {
  left: number;
  top: number;
}

const scrollBack = (box: Element, { left, top }: Place): void => box.scrollTo({ left, top, behavior: 'instant' });

/** Notes how far everything is scrolled. The result scrolls it back. */
export function keepPlaces(): () => void {
  const scrolled = [...document.querySelectorAll('*')].filter((box) => box.scrollTop || box.scrollLeft).map((box) => ({ box, place: { left: box.scrollLeft, top: box.scrollTop } }));
  return () => scrolled.forEach(({ box, place }) => scrollBack(box, place));
}

/** For how many widths of the window the places are remembered. */
const WIDTHS_KEPT = 4;
/** How long after a print the window may take to get its size again. */
const RESIZED_BACK_MS = 1000;

/** Follows where everything is scrolled to, for each width the window has had. */
export class ScrollPlaces {
  #places = new Map<Element, Map<number, Place>>();
  /** While this is above 0 nothing is noted: the page is laid out for paper. */
  #holds = 0;

  constructor() {
    const onScroll = ({ target }: Event): void => {
      const box = target === document ? document.scrollingElement : target;
      if (box instanceof Element && this.#holds === 0) this.note(box);
    };
    addEventListener('scroll', onScroll, { capture: true, passive: true });
    addEventListener('resize', () => this.#noteAll());
  }

  note(box: Element): void {
    if (box.getClientRects().length === 0) return;
    let widths = this.#places.get(box);
    if (!widths) {
      this.#forgetGone();
      this.#places.set(box, (widths = new Map()));
    }
    // The width in use goes last, so that the one left out is the one not used for longest.
    widths.delete(innerWidth);
    widths.set(innerWidth, { left: box.scrollLeft, top: box.scrollTop });
    const [oldest] = widths.keys();
    if (widths.size > WIDTHS_KEPT) widths.delete(oldest!);
  }

  /** Notes where everything is now, and then nothing until the result is called. */
  hold(): () => void {
    for (const box of document.querySelectorAll('*')) if (box.scrollTop || box.scrollLeft) this.note(box);
    this.#holds++;
    return () => {
      this.#holds--;
      this.#noteAll();
    };
  }

  /**
   * Scrolls everything to where it was at this width: now, and once more when the window has its size again. `before` runs
   * ahead of each time. The result ends the wait.
   */
  restore(before: () => void, onDone: () => void): () => void {
    const back = (): void => {
      before();
      for (const [box, widths] of this.#places) {
        const place = widths.get(innerWidth);
        if (place) scrollBack(box, place);
      }
    };
    const end = (): void => {
      if (!waits.signal.aborted) {
        waits.abort();
        clearTimeout(timer);
        onDone();
      }
    };
    const waits = new AbortController();
    const timer = setTimeout(end, RESIZED_BACK_MS);
    back();
    addEventListener('resize', () => (back(), end()), { signal: waits.signal });
    return end;
  }

  #noteAll(): void {
    if (this.#holds > 0) return;
    this.#forgetGone();
    for (const box of [...this.#places.keys()]) this.note(box);
  }
  #forgetGone(): void {
    for (const box of this.#places.keys()) if (!box.isConnected) this.#places.delete(box);
  }
}
