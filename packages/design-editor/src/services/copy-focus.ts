/**
 * Keeps the keyboard with an artboard that was copied: from the focused
 * title (or a menu or dialog about to hand focus back to one), focus moves to
 * the copy's title, and back to the original's when an undo takes the copy
 * away. A key or a press while waiting keeps focus where the person put it.
 */

import { keyboardNode, rememberTitleSource, titleOf } from './canvas-focus.ts';

const TITLE = '[data-board-title]';
const OVERLAY = '[role="dialog"]:not([data-toast]), [role="alertdialog"]:not([data-toast]), [role="menu"]';
/** How long a menu or dialog is given to hand focus back, and the copy's title to show. */
const WAIT_MS = 1500;

const boardOf = (element: Element | null | undefined): string | null => element?.closest<HTMLElement>(TITLE)?.dataset.boardTitle ?? null;

/** Call right after artboards were copied: `copies[i]` is the copy of `originals[i]`. */
export function followCopies(originals: readonly string[], copies: readonly string[]): void {
  if (typeof document === 'undefined' || !copies.length) return;
  // A pointer-selected title is still the destination of a duplicate command on that same board.
  const title = boardOf(document.activeElement);
  const from = title && originals.includes(title) ? title : boardOf(keyboardNode());
  if (from === null && !document.activeElement?.closest(OVERLAY)) return;
  const until = performance.now() + WAIT_MS;
  let frame = 0;
  const stop = (): void => {
    cancelAnimationFrame(frame);
    window.removeEventListener('keydown', stop, true);
    window.removeEventListener('pointerdown', stop, true);
  };
  const move = (): void => {
    // Back on a title: the one it started from, or the one a menu returned to.
    const at = boardOf(document.activeElement);
    const copy = at === null ? undefined : (copies[originals.indexOf(at)] ?? copies[0]);
    const title = copy === undefined ? null : titleOf(copy);
    if (title && at && (from === null || at === from)) {
      stop();
      title.focus({ preventScroll: true });
      rememberTitleSource(title, at);
    } else if (performance.now() > until || (from !== null && at !== from)) stop();
    else frame = requestAnimationFrame(move);
  };
  window.addEventListener('keydown', stop, true);
  window.addEventListener('pointerdown', stop, true);
  frame = requestAnimationFrame(move);
}
