/**
 * A finger on the stage. The browser scrolls the view with it, so a press
 * waits to see what it is: a tap, a finger that has rested and picks the
 * object up, or one that slides off, which takes along only an object that
 * was selected before.
 */

import { dragSlop, type Press } from './track.ts';

/** A finger held still this long picks up what is under it, ms. */
export const PICK_UP_MS = 450;

export interface TouchPress {
  tap(): void;
  /** Leave out where a resting finger does nothing: it is still a tap when it is let go. */
  pickUp?(): void;
  /** Leave out where the view scrolls instead. */
  drag?(): void;
}

/** Follows `press` until it is known what it is, and calls the one of `does` it turned out to be. */
export function followTouch(press: Press, does: TouchPress): void {
  if (!press.isPrimary) return;
  const watch = new AbortController();
  const settle = (then?: () => void): void => {
    clearTimeout(rest);
    watch.abort();
    then?.();
  };
  const rest = does.pickUp && setTimeout(() => settle(() => does.pickUp?.()), PICK_UP_MS);
  const on = (type: string, run: (event: PointerEvent) => void): void =>
    window.addEventListener(type, (event) => run(event as PointerEvent), { signal: watch.signal });
  const own = (event: PointerEvent): boolean => event.pointerId === press.pointerId;
  // Without this the first stretch of a drag scrolls the view.
  if (does.drag) {
    window.addEventListener('touchmove', (event) => event.cancelable && event.preventDefault(), { signal: watch.signal, capture: true, passive: false });
  }
  on('pointermove', (event) => {
    if (!own(event)) return;
    const gone = Math.abs(event.clientX - press.clientX) + Math.abs(event.clientY - press.clientY);
    if (gone >= dragSlop('touch')) settle(() => does.drag?.());
  });
  on('pointerup', (event) => own(event) && settle(() => does.tap()));
  on('pointercancel', (event) => own(event) && settle());
  // Two fingers zoom.
  on('pointerdown', (event) => !own(event) && settle());
}

/** Shows elements as held by a finger: see-through until the returned function puts them back. */
export function liftOff(elements: readonly Element[]): () => void {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const timing: KeyframeAnimationOptions = { duration: still ? 0 : 140, easing: 'cubic-bezier(0.2, 0, 0, 1)' };
  const held = elements.map((element) => {
    const opacity = Number(getComputedStyle(element).opacity);
    const fade = [{ opacity }, { opacity: opacity * 0.75 }];
    return { element, fade, shown: element.animate(fade, { ...timing, fill: 'forwards' }) };
  });
  return () => {
    for (const { element, fade, shown } of held) {
      shown.cancel();
      element.animate([...fade].reverse(), timing);
    }
  };
}
