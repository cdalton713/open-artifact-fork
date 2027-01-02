/** The keys of a person commenting: Enter on what the page itself made reachable, and Alt held over the page. */

import { visibleMiddle } from './boxes.ts';

/** Roles and elements that do something of their own on Enter. */
const ENTER_ROLES = 'button link checkbox radio switch combobox listbox option menu menubar menuitem grid gridcell searchbox slider spinbutton tab tablist textbox toolbar tree treeitem treegrid application'
  .split(' ')
  .map((role) => `[role~="${role}"]`)
  .join(',');
const ANSWERS_ENTER = `a[href],area[href],button,input,select,textarea,summary,audio,video,iframe,object,embed,${ENTER_ROLES}`;
const NOT_FOR_COMMENTS = '[contenteditable]:not([contenteditable="false" i]),[data-comment-pass],[data-uncommentable],[inert]';
/** `keyCode` of a key an input method took. */
const IME_KEY = 229;

/** An element the page put in the tab order itself, that does nothing on Enter by what it is. */
function isPlainStop(el: Element): boolean {
  if (el === document.body || el === document.documentElement || !el.hasAttribute('tabindex')) return false;
  // A custom element with a closed inside may well answer the key.
  if (el.localName.includes('-') && !el.shadowRoot) return false;
  return !el.matches(ANSWERS_ENTER) && !el.closest(NOT_FOR_COMMENTS);
}

/** A change that shows the page did something with a key, not that something was focused. */
const isAnswer = (change: MutationRecord): boolean => change.type !== 'attributes' || (!change.attributeName?.includes('focus') && change.target !== document.documentElement && change.target !== document.body);

/** Calls `unanswered` after a key event the page let pass: not prevented, nothing changed by it, the focus where it was. */
function whenUnanswered(ev: KeyboardEvent, unanswered: () => void): void {
  const focused = document.activeElement;
  let answered = false;
  const watch = new MutationObserver((changes) => (answered ||= changes.some(isAnswer)));
  watch.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  const after = (same: Event): void => {
    if (same !== ev) return;
    answered ||= watch.takeRecords().some(isAnswer);
    if (!answered && !ev.defaultPrevented && document.activeElement === focused) unanswered();
  };
  window.addEventListener(ev.type, after);
  // By then the event has passed, or the page stopped it on its way.
  setTimeout(() => {
    window.removeEventListener(ev.type, after);
    watch.disconnect();
  });
}

/**
 * Enter on an element the page gave a `tabindex` comments on its middle, unless the page answers the key: `press` gets
 * the element and that point once both key events have passed unanswered. `ready` says whether comments are placed now.
 */
export function enterOnOwnStops(ready: () => boolean, press: (el: Element, x: number, y: number) => void, signal: AbortSignal): void {
  let pending: (() => void) | null = null;
  let clicked = 0;
  window.addEventListener('click', () => clicked++, { capture: true, signal });
  window.addEventListener('keydown', (ev) => {
    pending = null;
    const el = ev.target;
    if (ev.key !== 'Enter' || ev.repeat || ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey || ev.isComposing || ev.keyCode === IME_KEY) return;
    if (!ready() || !(el instanceof Element) || !isPlainStop(el)) return;
    const before = el.getBoundingClientRect();
    const clicks = clicked;
    whenUnanswered(ev, () => {
      pending = () => {
        if (clicked !== clicks) return;
        const box = el.getBoundingClientRect();
        // One the page has just moved is on its way to where the page wants it.
        if (!visibleMiddle(el) && box.x === before.x && box.y === before.y) el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        const at = visibleMiddle(el);
        if (at) press(el, at.x, at.y);
      };
    });
  }, { capture: true, signal });
  window.addEventListener('keypress', (ev) => {
    const place = pending;
    pending = null;
    if (place && ev.key === 'Enter') whenUnanswered(ev, place);
  }, { capture: true, signal });
}

export interface AltHeld {
  /** Whether holding Alt may start commenting now. */
  ready(): boolean;
  /** Alt is held over the page, or not any more. */
  held(on: boolean): void;
}

/**
 * Alt, alone and held over the page, comments for as long as it is down, with the comment mode off. The page can keep
 * the key with `data-comment-alt="off"` on its root element.
 */
export function watchAlt({ ready, held }: AltHeld): void {
  let over: Element | null = null;
  let on = false;
  const set = (next: boolean): void => {
    if (next === on) return;
    on = next;
    held(on);
  };
  const alone = (ev: KeyboardEvent | PointerEvent): boolean => ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey;
  const takes = (el: Element | null): boolean =>
    !!el && !document.pointerLockElement && document.documentElement.getAttribute('data-comment-alt') !== 'off' && !el.closest(`input,textarea,select,${NOT_FOR_COMMENTS}`);
  window.addEventListener('pointermove', (ev) => {
    over = ev.pointerType === 'mouse' && ev.target instanceof Element ? ev.target : null;
    if (on && !ev.altKey) set(false);
  }, { capture: true, passive: true });
  window.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Alt') return set(false);
    const typing = ev.target instanceof Element && ev.target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false" i])');
    if (alone(ev) && !typing && takes(over) && ready()) set(true);
  }, { capture: true });
  window.addEventListener('keyup', (ev) => {
    if (ev.key === 'Alt') set(false);
  }, { capture: true });
  window.addEventListener('blur', (ev) => {
    if (ev.target === window) set(false);
  });
  document.documentElement?.addEventListener('pointerleave', () => {
    over = null;
    set(false);
  });
}
