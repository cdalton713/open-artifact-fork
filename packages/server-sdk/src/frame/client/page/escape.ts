/**
 * An Escape the page made nothing of, for the shell: it closes what the shell has open over the page (a card, the
 * comments list) and ends comment mode, wherever the keyboard is.
 */

import { post } from './frame.ts';

const withModifier = (ev: KeyboardEvent): boolean => ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey;

/**
 * Tells the shell (`__frame_escape`) once every listener of the page has run, unless one of them prevented the key.
 * `answered`: the key has a use of its own where it was pressed, so it is not the shell's.
 */
export function passEscapeOn(answered: (ev: KeyboardEvent) => boolean): void {
  /** Read before the page's listeners run: they may close what the key was for. */
  let spoken: KeyboardEvent | null = null;
  addEventListener(
    'keydown',
    (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || !ev.isTrusted) return;
      if (document.pointerLockElement) {
        // The page holds the pointer: the key gives it back to the person, and does nothing else.
        document.exitPointerLock();
        ev.preventDefault();
        ev.stopImmediatePropagation();
        return;
      }
      spoken = ev.repeat || ev.isComposing || ev.keyCode === 229 || withModifier(ev) || answered(ev) ? ev : null;
    },
    true,
  );
  addEventListener('keydown', (ev: KeyboardEvent) => {
    if (ev.key !== 'Escape' || ev === spoken || !ev.isTrusted) return;
    setTimeout(() => {
      if (!ev.defaultPrevented) post({ __frame_escape: true });
    }, 0);
  });
}
