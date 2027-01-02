/**
 * The focus the page had when the person turned to the Shell (its title menu, a dialog, the Ask pane) and came back.
 *
 * The browser forgets it: once another document has the focus, nothing in this one has. A text field the person was
 * typing in waits for the window's next focus (client/page.ts keeps what waits). Any other control gets it back only
 * when the shell says that the person came back from something of its own (`__frame_return_focus`): a button that
 * opened a dialog does, a button pressed long before the person clicked elsewhere does not.
 */

import { fromShell } from './frame.ts';

/** An element that lost the focus to nothing this long before the window did lost it to the same move. */
const SAME_MOVE_MS = 250;
/** The shell may ask before the browser has told this window about its focus. */
const ASKED_AHEAD_MS = 1000;

/** What client/page.ts keeps for the window's next focus. */
export interface NextFocus {
  wait(el: Element): void;
  takesTyping(el: Element): boolean;
}

const nothingFocused = (): boolean => document.activeElement === null || document.activeElement === document.body;
/** Another document inside the page has its own focus to give back. */
const holdsDocument = (el: Element): boolean => ['iframe', 'object', 'embed'].includes(el.localName);

function focusQuietly(el: Element): void {
  try {
    (el as HTMLElement).focus({ preventScroll: true });
  } catch {
    // no longer takes the focus
  }
}

/** Remembers what had the focus as the window lost it. Answers how to forget it (the shell keeps the keyboard). */
export function giveFocusBack(next: NextFocus): () => void {
  let dropped: { el: Element; at: number } | null = null;
  let pressing = false;
  let control: Element | null = null;
  let askedAt = -Infinity;
  const forget = (): void => {
    dropped = control = null;
    askedAt = -Infinity;
  };
  const giveControl = (): void => {
    const el = control;
    if (!el?.isConnected || !nothingFocused()) return;
    forget();
    focusQuietly(el);
  };

  document.addEventListener('focusout', (ev) => {
    const el = ev.composedPath()[0];
    // A press on a bare part of the page takes the focus away for good.
    dropped = ev.relatedTarget === null && !pressing && el instanceof Element ? { el, at: ev.timeStamp } : null;
  }, true);
  document.addEventListener('focusin', forget, true);
  addEventListener('blur', (ev) => {
    const recent = dropped && ev.timeStamp - dropped.at <= SAME_MOVE_MS ? dropped.el : null;
    const el = nothingFocused() ? recent : document.activeElement;
    forget();
    if (!el || el === document.body || holdsDocument(el)) return;
    if (next.takesTyping(el)) next.wait(el);
    else control = el;
  });
  addEventListener('focus', () => {
    if (Date.now() - askedAt <= ASKED_AHEAD_MS) setTimeout(giveControl, 0);
  });
  addEventListener('pointerdown', (ev) => {
    if (!ev.isTrusted) return;
    pressing = true;
    control = null;
  }, true);
  for (const type of ['pointerup', 'pointercancel']) addEventListener(type, () => (pressing = false), true);
  addEventListener('keydown', (ev) => {
    if (ev.isTrusted) control = null;
  }, true);
  fromShell.set('__frame_return_focus', () => {
    if (document.hasFocus()) giveControl();
    else askedAt = Date.now();
  });
  return forget;
}
