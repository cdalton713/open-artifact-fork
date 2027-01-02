/** Turning slides with a finger that goes across the stage. */

import { swipeTurn } from '../../lib/swipe.ts';

/** Fingers that go down this close to the window's sides are the browser's: back and forward. */
const WINDOW_SIDE = 24;

export interface SwipeArea {
  /** Asked as the finger goes down, and again when it is let go. */
  allowed(on: Element | null): boolean;
  /** 1 for the next slide, -1 for the one before. */
  turn(way: -1 | 1): void;
}

/** Watches `area` for swipes; returns how to stop. A finger that scrolls the view or drags something turns nothing. */
export function watchSwipes(area: HTMLElement, { allowed, turn }: SwipeArea): () => void {
  let finger = new AbortController();
  const down = (event: PointerEvent): void => {
    finger.abort();
    const { target, clientX, clientY, timeStamp } = event;
    if (event.pointerType !== 'touch' || !event.isPrimary || !(target instanceof Element)) return;
    if (clientX < WINDOW_SIDE || clientX > window.innerWidth - WINDOW_SIDE || !allowed(target)) return;
    const room = { before: area.scrollLeft, after: area.scrollWidth - area.clientWidth - area.scrollLeft };
    finger = new AbortController();
    const { signal } = finger;
    const drop = (): void => finger.abort();
    window.addEventListener('pointerdown', drop, { signal, capture: true });
    // What was pressed hears of the finger even once it has left the page.
    target.addEventListener('touchcancel', drop, { signal });
    window.addEventListener('touchmove', (move) => move.defaultPrevented && drop(), { signal });
    target.addEventListener('touchend', (end) => {
      drop();
      const last = (end as TouchEvent).changedTouches[0];
      const way = last ? swipeTurn(last.clientX - clientX, last.clientY - clientY, end.timeStamp - timeStamp) : 0;
      if (!way || (way > 0 ? room.after : room.before) > 0.5 || !allowed(null)) return;
      if (end.cancelable) end.preventDefault();
      turn(way);
    }, { signal });
  };
  area.addEventListener('pointerdown', down);
  return () => {
    finger.abort();
    area.removeEventListener('pointerdown', down);
  };
}
