/**
 * The slides of a page that shows one at a time in a slideshow of its own: which is open, and turning to another, so a
 * comment on a slide can be shown.
 */

import { area, isSeen, shared, type Box } from './boxes.ts';

const SLIDES = '[data-deck-slide],.slide,[aria-roledescription="slide"]';
const WRAPPED_SLIDES = '.slide-wrapper';
const FEWEST = 2;
const MOST = 512;
/** How long the slideshow gets to change its slide after a key. */
const TURN_MS = 900;
const KEY_PAUSE_MS = 50;
const MOST_ROUNDS = 40;
/** Rounds in a row that change something on the slide but not the slide (its builds) before it is left there. */
const MOST_BUILDS = 8;

/** A slideshow may say how to go to a slide: a `goTo(index)` on the element that holds its slides. */
type Deck = Element & { goTo?: (index: number) => void };

const windowBox = (): Box => ({ left: 0, top: 0, width: innerWidth, height: innerHeight });

/**
 * The page's slides: the largest set of siblings marked as slides, at least one half as wide as the window. In a page
 * that scrolls they take up at least half of its length, or they are a carousel in it.
 */
export function slidesOfPage(): Element[] {
  const marked = document.querySelector(SLIDES) ? SLIDES : WRAPPED_SLIDES;
  const sets = new Map<Element, Element[]>();
  for (const el of document.querySelectorAll(marked)) {
    const holder = el.parentElement;
    if (holder && !holder.closest(marked)) sets.set(holder, [...(sets.get(holder) ?? []), el]);
  }
  let slides: Element[] = [];
  for (const set of sets.values()) {
    if (set.length >= FEWEST && set.length <= MOST && set.length > slides.length && set.some((el) => el.getBoundingClientRect().width >= innerWidth / 2)) slides = set;
  }
  const length = document.documentElement.scrollHeight;
  if (length <= innerHeight * 1.25) return slides;
  const boxes = slides.map((el) => el.getBoundingClientRect()).filter((box) => box.height > 0);
  return Math.max(...boxes.map((box) => box.bottom)) - Math.min(...boxes.map((box) => box.top)) >= length / 2 ? slides : [];
}

const showing = (slide: Element): number => (isSeen(slide) ? area(shared(slide.getBoundingClientRect(), windowBox())) : 0);

/** The slide that takes up most of the window, as its index; -1 when none is in it. */
export function openSlide(slides: Element[]): number {
  const shares = slides.map(showing);
  const most = Math.max(0, ...shares);
  return most ? shares.indexOf(most) : -1;
}

/** Whether scrolling something brings `slide` where `open` is: then no key has to be pressed. */
function scrollsTo(slide: Element, open: Element): boolean {
  const [wanted, shown] = [slide, open].map((el) => el.getBoundingClientRect()) as [DOMRect, DOMRect];
  if (wanted.height === 0) return false;
  /** Laid out half a slide or more further on, not in the same place. */
  const isBeyond = (way: number, size: number, other: number): boolean => 2 * Math.abs(way) >= Math.min(size, other);
  const down = isBeyond(wanted.y - shown.y, wanted.height, shown.height);
  const across = isBeyond(wanted.x - shown.x, wanted.width, shown.width);
  if (!down && !across) return false;
  const root = document.scrollingElement;
  for (let el = slide.parentElement; el; el = el.parentElement) {
    const style = getComputedStyle(el);
    const scrolls = (overflow: string): boolean => (el === root ? !/hidden|clip/.test(overflow) : /auto|scroll/.test(overflow));
    if ((down && scrolls(style.overflowY) && el.scrollHeight > el.clientHeight + 1) || (across && scrolls(style.overflowX) && el.scrollWidth > el.clientWidth + 1)) return true;
  }
  return false;
}

function press(key: 'ArrowRight' | 'ArrowLeft'): void {
  const init = { key, code: key, keyCode: key === 'ArrowRight' ? 39 : 37, bubbles: true, cancelable: true };
  document.body.dispatchEvent(new KeyboardEvent('keydown', init));
  document.body.dispatchEvent(new KeyboardEvent('keyup', init));
}

/** Resolves after `ms`; rejects once the person takes over. */
const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(timer), reject(new Error('The person moved on.'))), { once: true });
  });

let turning: AbortController | null = null;

/** Presses the arrow keys towards a slide until it is open, or nothing on the page changes any more. */
async function turn(index: number, signal: AbortSignal): Promise<void> {
  let before = -1;
  let builds = 0;
  let changed = false;
  for (let round = 0; round < MOST_ROUNDS; round++) {
    const slides = slidesOfPage();
    const open = openSlide(slides);
    if (!slides[index] || open < 0 || open === index) return;
    if (open === before && (!changed || ++builds > MOST_BUILDS)) return;
    if (open !== before) builds = 0;
    const distance = Math.abs(index - open);
    // A slide that builds up step by step takes a key for each: from then on they are pressed one at a time.
    const keys = builds ? Math.min(distance, 4) : distance;
    changed = false;
    const watch = new MutationObserver((changes) => (changed ||= changes.some((change) => change.type !== 'attributes' || change.target !== slides[open])));
    watch.observe(slides[open]!, { subtree: true, childList: true, attributes: true, characterData: true });
    try {
      for (let n = 0; n < keys; n++) {
        if (n && builds) await pause(KEY_PAUSE_MS, signal);
        press(index > open ? 'ArrowRight' : 'ArrowLeft');
      }
      await pause(TURN_MS, signal);
    } finally {
      watch.disconnect();
    }
    before = open;
  }
}

/**
 * Shows the slide `el` is on, when the page has one open at a time and another is: scrolled to by the caller when it can
 * be, else by the slideshow's own `goTo`, else with its arrow keys. `shown` is called once it is there, or was given up.
 * False when there is nothing to turn, and `shown` is not called. A key, press or wheel of the person's stops it.
 */
export function turnToSlideOf(el: Element, shown: () => void): boolean {
  turning?.abort();
  turning = null;
  const slides = slidesOfPage();
  const index = slides.findIndex((slide) => slide.contains(el));
  const open = openSlide(slides);
  if (index < 0 || open < 0 || index === open || scrollsTo(slides[index]!, slides[open]!)) return false;
  const deck: Deck = slides[index]!.parentElement!;
  const stop = new AbortController();
  turning = stop;
  for (const type of ['keydown', 'pointerdown', 'wheel']) {
    window.addEventListener(type, (ev) => { if (ev.isTrusted) stop.abort(); }, { capture: true, passive: true, signal: stop.signal });
  }
  const done = (): void => {
    if (turning === stop) turning = null;
    if (stop.signal.aborted) return;
    stop.abort();
    shown();
  };
  if (typeof deck.goTo === 'function') {
    deck.goTo(index);
    void pause(TURN_MS, stop.signal).then(done, () => {});
  } else {
    void turn(index, stop.signal).then(done, () => {});
  }
  return true;
}
