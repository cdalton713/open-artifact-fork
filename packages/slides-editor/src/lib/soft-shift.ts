/**
 * Whether Shift is meant on a key press. The on-screen keyboard of an iPad or
 * iPhone holds Shift by itself to capitalize the start of a line, so there it
 * counts only once a real Shift key was seen going down.
 */

import { isTouchApple, type TouchDevice } from './touch-apple.ts';

interface ShiftEvent {
  type: string;
  key?: string;
  shiftKey?: boolean;
}

/** Whether a real Shift is held after `event`, given whether it was before. */
export function shiftHeldAfter(held: boolean, event: ShiftEvent): boolean {
  if (event.type === 'blur') return false;
  const kept = held && event.shiftKey === true;
  return kept || (event.type === 'keydown' && event.key === 'Shift');
}

const watched = new WeakMap<Window, { held: boolean }>();

/** Follows the real Shift key in `view`, once per window. */
export function watchShift(view: Window): void {
  if (watched.has(view)) return;
  const state = { held: false };
  watched.set(view, state);
  const follow = (event: Event): void => {
    state.held = shiftHeldAfter(state.held, event);
  };
  for (const type of ['keydown', 'keyup', 'touchstart', 'blur']) view.addEventListener(type, follow, { capture: true, passive: true });
}

export interface ShiftPress {
  key: string;
  shiftKey: boolean;
}

/** What is being typed into, as far as Enter with Shift depends on it. */
export interface TypedPlace {
  empty: boolean;
  /** Some of its text is selected. */
  selecting: boolean;
}

/** Whether `event` has Shift held on purpose. `place` matters to Enter only: with text and a bare caret, Shift+Enter still breaks the line. */
export function isShiftMeant(event: ShiftPress, device: TouchDevice, held: boolean, place: TypedPlace): boolean {
  if (!event.shiftKey || held || !isTouchApple(device)) return event.shiftKey;
  if (event.key === 'Tab') return false;
  return event.key !== 'Enter' || !(place.empty || place.selecting);
}

/** {@link isShiftMeant} for a key pressed in `el`. */
export function shiftMeant(event: KeyboardEvent, el: HTMLElement): boolean {
  const view = el.ownerDocument.defaultView;
  if (!view) return event.shiftKey;
  const selection = el.ownerDocument.getSelection();
  return isShiftMeant(event, view.navigator, watched.get(view)?.held ?? false, {
    empty: el.textContent === '',
    selecting: selection !== null && !selection.isCollapsed,
  });
}
