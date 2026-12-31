/**
 * The keys a page made nothing of. A board that shows the page as a live card takes the keyboard back on an unused
 * Escape, so the person who went into the page with the keyboard comes out the same way; a show turns its slides on the
 * others.
 */

import type { CardKey } from '@openartifactsai/protocol';
import { outward, scrollsAny } from './scroll-room.ts';

const FIELD = 'input:not([type=checkbox],[type=radio],[type=range],[type=button],[type=submit],[type=reset],[type=image]),textarea,select';
const CLOSES = ['dialog:modal', '[popover]:not([popover=manual]):popover-open'];
const EVERY_CHANGE = { subtree: true, childList: true, attributes: true, characterData: true };
/** Who typed a character a moment ago means a space as the next one. */
const SPACE_AFTER_TYPING_MS = 2000;

/** Which way a key scrolls: along which axis, and to which side. Space goes on as Page Down does. */
const SCROLLS: Record<CardKey, { sideways: boolean; by: 1 | -1 }> = {
  ArrowLeft: { sideways: true, by: -1 },
  ArrowRight: { sideways: true, by: 1 },
  ArrowUp: { sideways: false, by: -1 },
  ArrowDown: { sideways: false, by: 1 },
  PageUp: { sideways: false, by: -1 },
  PageDown: { sideways: false, by: 1 },
  ' ': { sideways: false, by: 1 },
};

const withRoles = (elements: string, roles: string): string => [elements, ...roles.split(' ').map((role) => `[role=${role}]`)].join();
/** Controls with a use for every key passed on, for Space, and for the arrows. */
const ANSWERS_ALL = withRoles('audio,video,input[type=range]', 'application combobox grid listbox menu menubar slider spinbutton textbox tree treegrid');
const ANSWERS_SPACE = withRoles('a[href],button,input,summary', 'button checkbox link radio switch tab');
const ANSWERS_ARROWS = withRoles('input[type=radio]', 'radio tab');

/** A person's plain press: no modifier, not one of an input method and not one held down. */
export function isPlainPress(event: KeyboardEvent): boolean {
  if (!event.isTrusted || event.repeat || event.isComposing || event.keyCode === 229) return false;
  return !(event.metaKey || event.ctrlKey || event.altKey || event.shiftKey);
}

/** Something is open that the browser itself closes on Escape. */
export function closesSomething(roots: ParentNode[]): boolean {
  if (document.fullscreenElement || document.pointerLockElement) return true;
  return CLOSES.some((selector) => {
    try {
      return roots.some((root) => root.querySelector(selector) !== null);
    } catch {
      return false;
    }
  });
}

function typesIn(target: EventTarget | undefined): boolean {
  if (document.designMode === 'on') return true;
  return target instanceof Element && (target.closest(FIELD) !== null || (target instanceof HTMLElement && target.isContentEditable));
}

/**
 * What the element does with keys cannot be told from outside: it draws its text itself (an `EditContext`), it is a
 * custom element that shows no shadow root, or it holds the focus though nothing says it can.
 */
function keepsKeysToItself(target: Element): boolean {
  if ('editContext' in target && target.editContext) return true;
  if (target.shadowRoot) return false;
  return target.localName.includes('-') || (target instanceof HTMLElement && target.tabIndex < 0 && !target.matches('html,body,[tabindex]'));
}

function answers(path: Element[], key: CardKey): boolean {
  const more = key === ' ' ? ANSWERS_SPACE : key.startsWith('Arrow') ? ANSWERS_ARROWS : null;
  return path.some((at) => at.matches(ANSWERS_ALL) || (more !== null && at.matches(more)));
}

function focusedElement(): Element | null {
  let at = document.activeElement;
  while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
  return at;
}

/** A change the press made in the page; marks of focus, and what the root and the body carry, are none. */
const countsAsUse = ({ attributeName, target }: MutationRecord): boolean =>
  attributeName === null || (!attributeName.includes('focus') && target !== document.documentElement && target !== document.body);

export interface UnusedKeys {
  /** Escape was pressed. */
  escape(): void;
  /** Another key was pressed. */
  key(key: CardKey): void;
  /** Whether anyone takes those other keys now. */
  wanted(): boolean;
}

/**
 * Tells of each key that nothing in the page took: no listener prevented it, no field or control there answers it, it
 * scrolls nothing and closes nothing, and after every listener ran the page is as it was, with focus where it was.
 * Where Tab cannot leave an element, Escape is the way out of it and is told of also from a field.
 */
export function watchUnusedKeys(unused: UnusedKeys): void {
  let typedAt = -Infinity;
  let pressed: KeyboardEvent | undefined;
  let focus: Element | null = null;
  let changes: MutationObserver | undefined;
  /** The element that kept Tab to itself and the focus with it. */
  let trapped: Element | null = null;
  /** The element the last press of the mouse was on: with nothing focused, the keys scroll there. */
  let pointed: Element | undefined;

  const drop = (): void => {
    changes?.disconnect();
    pressed = undefined;
  };
  const settle = (event: KeyboardEvent): void => {
    queueMicrotask(() => {
      if (event !== pressed) return;
      const used = changes?.takeRecords().some(countsAsUse) === true;
      drop();
      if (used || event.defaultPrevented || focus !== focusedElement()) return;
      const key = keyOf(event);
      if (key) unused.key(key);
      else unused.escape();
    });
  };
  const noteTab = (event: KeyboardEvent): void => {
    const held = focusedElement();
    setTimeout(() => {
      if (event.defaultPrevented && held === focusedElement()) trapped = held;
    });
  };
  /** The page may still use the key, for all that can be seen before it does. */
  const mayBeUsed = (event: KeyboardEvent, key: CardKey | null, path: EventTarget[], roots: ParentNode[]): boolean => {
    const target = path[0];
    if (!(target instanceof Element)) return true;
    if (key === null && trapped !== null && trapped === focusedElement()) return closesSomething(roots);
    if (typesIn(target) || keepsKeysToItself(target) || document.fullscreenElement) return true;
    if (key === null) return closesSomething(roots);
    if (key === ' ' && event.timeStamp - typedAt < SPACE_AFTER_TYPING_MS) return true;
    if (answers(path.filter((at) => at instanceof Element), key)) return true;
    const from = target === document.body && pointed?.isConnected ? pointed : target;
    return scrollsAny(outward(from), SCROLLS[key].sideways, SCROLLS[key].by);
  };

  window.addEventListener('pointerdown', (event) => {
    const [target] = event.composedPath();
    pointed = target instanceof Element ? target : undefined;
  }, true);
  window.addEventListener('focusout', () => (trapped = null), true);
  window.addEventListener(
    'keydown',
    (event) => {
      if (/^\S$/u.test(event.key)) typedAt = event.timeStamp;
      if (event.key === 'Tab') noteTab(event);
      const key = keyOf(event);
      if ((key ? !unused.wanted() : event.key !== 'Escape') || !isPlainPress(event)) return;
      drop();
      const path = event.composedPath();
      const roots = [document, ...path.filter((at) => at instanceof ShadowRoot)];
      if (mayBeUsed(event, key, path, roots)) return;
      pressed = event;
      focus = focusedElement();
      changes = new MutationObserver((records) => {
        if (records.some(countsAsUse)) drop();
      });
      for (const root of roots) changes.observe(root, EVERY_CHANGE);
      // Moved behind the listeners the page added since the last press.
      window.removeEventListener('keydown', settle);
      window.addEventListener('keydown', settle);
    },
    true,
  );
}

function keyOf(event: KeyboardEvent): CardKey | null {
  return Object.hasOwn(SCROLLS, event.key) ? (event.key as CardKey) : null;
}
