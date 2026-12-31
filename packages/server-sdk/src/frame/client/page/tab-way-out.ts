/**
 * The way out of a page that keeps Tab to itself (an editor that indents with it, a widget that walks its own parts):
 * Escape twice in a row, then Tab. A board that shows the page as a live card then takes the keyboard back, as it does
 * for an Escape the page made nothing of, and the page's scripts cannot take it again until the person returns.
 */

import { post } from './frame.ts';

const ESCAPES = 2;
/** A script that calls focus() this soon after Tab moves the focus with that key itself. */
const MOVED_BY_TAB_MS = 500;
/** How long the board has to take the keyboard once it was told. */
const LEAVE_MS = 1000;
const MODIFIER_KEYS = ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn'];

export interface WayOut {
  /** Tells the board to take the keyboard. */
  leave(): void;
  /** What each focus() of a script asks first. */
  mayTakeFocus(): boolean;
}

export function openTabWayOut(): WayOut {
  let escapes = 0;
  let tabAt = -Infinity;
  /** The page did something with a Tab since the person last pressed or left: with this one, or the one before. */
  let keepsTab = false;
  let toldAt = -Infinity;
  let left = false;

  const leave = (): void => {
    toldAt = Date.now();
    post({ __frame_embed_escape: true });
  };
  const startOver = (ev: Event): void => {
    if (!ev.isTrusted) return;
    escapes = 0;
    keepsTab = false;
  };
  const back = (ev: Event): void => {
    if (ev.isTrusted) left = false;
  };

  addEventListener(
    'keydown',
    (ev: KeyboardEvent) => {
      if (!ev.isTrusted || ev.repeat || MODIFIER_KEYS.includes(ev.key)) return;
      left = false;
      toldAt = -Infinity;
      if (ev.key === 'Escape' && !ev.isComposing && ev.keyCode !== 229) {
        escapes++;
        tabAt = -Infinity;
        return;
      }
      const asked = escapes >= ESCAPES && !document.fullscreenElement;
      escapes = 0;
      if (ev.key !== 'Tab' || ev.ctrlKey || ev.altKey || ev.metaKey) {
        tabAt = -Infinity;
        return;
      }
      tabAt = Date.now();
      const keptBefore = keepsTab;
      setTimeout(() => {
        if (ev.defaultPrevented) keepsTab = true;
        if (asked && (keepsTab || keptBefore)) leave();
      }, 0);
    },
    true,
  );
  addEventListener('pointerdown', startOver, true);
  addEventListener('blur', (ev) => {
    startOver(ev);
    if (Date.now() - toldAt <= LEAVE_MS) left = true;
    toldAt = -Infinity;
  });
  for (const type of ['pointerdown', 'click']) addEventListener(type, back, true);
  addEventListener('focus', back);

  return {
    leave,
    mayTakeFocus() {
      if (Date.now() - tabAt < MOVED_BY_TAB_MS) keepsTab = true;
      return !left || document.hasFocus();
    },
  };
}
