/**
 * The browser's full screen for the whole page: asking for it, leaving it and
 * hearing it change, with the prefixed names some browsers still use.
 */

import { FullscreenMoves } from './fullscreen-moves.ts';

interface PrefixedDocument extends Document {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?(): Promise<void> | undefined;
}

interface PrefixedElement extends Element {
  webkitRequestFullscreen?(options?: FullscreenOptions): Promise<void> | undefined;
}

/** How asking for full screen went. */
export type FullscreenAnswer = 'entered' | 'denied' | 'unavailable';

/** A browser that has not answered by now is taken to have refused. */
export const FULLSCREEN_ANSWER_MS = 3_000;
/** How long an answer that comes after all is still undone. */
const LATE_ANSWER_MS = 60_000;

const CHANGED = ['fullscreenchange', 'webkitfullscreenchange'] as const;
const REFUSED = ['fullscreenerror', 'webkitfullscreenerror'] as const;

/** The element shown full screen, if any. */
export function fullscreenElement(): Element | null {
  return document.fullscreenElement ?? (document as PrefixedDocument).webkitFullscreenElement ?? null;
}

/** Calls `listener` when full screen starts or ends; returns the way to stop. */
export function onFullscreenChange(listener: () => void): () => void {
  for (const type of CHANGED) document.addEventListener(type, listener);
  return () => {
    for (const type of CHANGED) document.removeEventListener(type, listener);
  };
}

async function exitNow(): Promise<void> {
  if (!fullscreenElement()) return;
  const page = document as PrefixedDocument;
  try {
    await (page.exitFullscreen ? page.exitFullscreen() : page.webkitExitFullscreen?.());
  } catch {
    // It had ended by itself.
  }
}

let moves: FullscreenMoves | null = null;

/** Watches the window move between screens, from the first use on. */
function screenMoves(): FullscreenMoves {
  if (moves) return moves;
  const mode = typeof matchMedia === 'function' ? matchMedia('(display-mode: fullscreen)') : null;
  const watched = new FullscreenMoves(() => mode?.matches === true, exitNow);
  mode?.addEventListener('change', () => watched.modeChanged(fullscreenElement() !== null));
  onFullscreenChange(() => {
    if (!fullscreenElement()) watched.reset();
  });
  moves = watched;
  return watched;
}

let forgetLate: (() => void) | null = null;

/** Leaves full screen at once if the browser enters it after it was given up on. */
function undoLateEntry(): void {
  const stop = onFullscreenChange(() => {
    if (!fullscreenElement()) return;
    forgetLate?.();
    void exitNow();
  });
  const timer = setTimeout(() => forgetLate?.(), LATE_ANSWER_MS);
  forgetLate = () => {
    stop();
    clearTimeout(timer);
    forgetLate = null;
  };
}

/** Asks the browser to show `element` full screen. Call it from a click or a key press. */
export function askFullscreen(element: Element): Promise<FullscreenAnswer> {
  forgetLate?.();
  if (fullscreenElement()) return Promise.resolve('entered');
  if (screenMoves().moving) return Promise.resolve('denied');
  const page = document as PrefixedDocument;
  const target = element as PrefixedElement;
  const allowed = page.fullscreenEnabled ?? page.webkitFullscreenEnabled;
  if (allowed === false || (!target.requestFullscreen && !target.webkitRequestFullscreen)) return Promise.resolve('unavailable');
  return new Promise((resolve) => {
    const settle = (answer: FullscreenAnswer): void => {
      clearTimeout(timer);
      stopChange();
      for (const type of REFUSED) document.removeEventListener(type, refused);
      resolve(answer);
    };
    const refused = (): void => settle('denied');
    const stopChange = onFullscreenChange(() => {
      if (fullscreenElement()) settle('entered');
    });
    for (const type of REFUSED) document.addEventListener(type, refused);
    const timer = setTimeout(() => {
      undoLateEntry();
      settle('denied');
    }, FULLSCREEN_ANSWER_MS);
    try {
      const options: FullscreenOptions = { navigationUI: 'hide' };
      const asked = target.requestFullscreen ? target.requestFullscreen(options) : target.webkitRequestFullscreen?.(options);
      // The prefixed call answers through the events alone.
      asked?.then(() => settle('entered'), refused);
    } catch {
      refused();
    }
  });
}

/** Leaves full screen; while the window moves between screens, once it has settled. */
export function leaveFullscreen(): Promise<void> {
  return screenMoves().askExit() ? Promise.resolve() : exitNow();
}
