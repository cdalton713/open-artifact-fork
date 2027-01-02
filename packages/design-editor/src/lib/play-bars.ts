/**
 * The bars of the editor while a prototype plays in the window: they step out
 * of the way once the pointer has been off them for a moment, and come back
 * when the pointer reaches their edge or the keyboard reaches one of them.
 */

export const BARS_REST_MS = 1_000;

export interface PlayingView {
  /** Prototype view shows a screen, and it plays. */
  playing: boolean;
  /** The screen is a still artboard shown whole: it is looked at, not played. */
  stillInFit: boolean;
  fullScreen: boolean;
  /** Another page shows the canvas. */
  embedded: boolean;
  commenting: boolean;
  /** The device has a pointer that can come back to the edge. */
  hovers: boolean;
}

export function barsMayRest(view: PlayingView): boolean {
  return view.playing && !view.stillInFit && !view.fullScreen && !view.embedded && !view.commenting && view.hovers;
}

export interface BarsHost {
  /** Whether this height of the window is level with a bar. */
  overBars(y: number): boolean;
  /** The pointer or the keyboard is in a bar, or a popup is open. */
  inUse(): boolean;
  /** Takes the focus a click left in a bar that is about to disappear. */
  letGo(): void;
  changed(away: boolean): void;
}

export interface BarsRest {
  /** Lets the bars rest, or keeps them on show. */
  allow(rests: boolean): void;
  /** Where the pointer is in the window; null once it left. */
  pointer(y: number | null): void;
  /** The keyboard reached a bar. */
  reached(): void;
  stop(): void;
}

/** Until the pointer has moved once, the bars stay. */
export function restBars(host: BarsHost): BarsRest {
  let allowed = false;
  let away = false;
  let at: number | null = null;
  let over = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const set = (next: boolean): void => {
    if (away === next) return;
    away = next;
    host.changed(next);
  };
  const halt = (): void => {
    clearTimeout(timer);
    timer = undefined;
  };
  const wait = (): void => {
    halt();
    timer = setTimeout(() => {
      timer = undefined;
      if (over || host.inUse()) return wait();
      host.letGo();
      set(true);
    }, BARS_REST_MS);
  };
  const wake = (): void => {
    set(false);
    wait();
  };

  return {
    allow(rests) {
      if (rests === allowed) return;
      allowed = rests;
      over = at !== null && host.overBars(at);
      halt();
      if (!rests) set(false);
    },
    pointer(y) {
      at = y;
      if (!allowed) return;
      const wasOver = over;
      over = y !== null && host.overBars(y);
      if (over) wake();
      else if (wasOver || (y !== null && !away && timer === undefined)) wait();
    },
    reached() {
      if (allowed) wake();
    },
    stop: halt,
  };
}
