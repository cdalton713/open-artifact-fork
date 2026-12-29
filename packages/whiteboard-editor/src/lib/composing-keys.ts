/**
 * Keys an input method is using. While a person composes text (Chinese,
 * Japanese, Korean…), the Enter, Escape or Tab they press picks or drops a
 * candidate; the page must not also act on it (submit a field, close a
 * popup, move focus). One listener ahead of every other keeps such keys
 * from the page's handlers; the browser and the input method still get
 * them. The board's own text editor reads composition itself and is left
 * alone.
 *
 * Pure DOM: unit-tested with plain event targets.
 */

import { isComposingKey, type ComposingLike } from '@openartifactsai/ui/keys';
import { FIND_BAR_ATTR } from '../find/find-dom.ts';

/** The keys an input method may be using. */
export const COMPOSING_KEYS: ReadonlySet<string> = new Set(['Enter', 'Escape', 'Tab']);

/** What the guard reads of a key press. */
export interface ComposingKeyPress extends ComposingLike {
  key: string;
  target: EventTarget | null;
}

const modifiers = new Set(['Shift', 'Alt', 'Control', 'Meta', 'AltGraph', 'Fn', 'CapsLock', 'Unidentified']);

export function firstTypingKey(event: Pick<KeyboardEvent, 'key' | 'code' | 'keyCode' | 'isComposing'>): 'wait' | 'compose' | 'key' {
  if (event.code === 'Space') return 'wait';
  if (modifiers.has(event.key) && event.keyCode !== 229) return 'wait';
  return event.keyCode === 229 || event.isComposing ? 'compose' : 'key';
}

/** The search field's Go action commits even after Hangul on Android Chrome. */
export function findKeyPending({ key, keyCode, isComposing, target }: ComposingLike): boolean {
  if (key !== 'Enter' && isComposing) return true;
  return isComposingKey({ isComposing, keyCode, target });
}

/** Whether a key press belongs to the input method and is kept from the page (`ownsComposition`: a target that reads composition itself). */
export function isInputMethodKey(event: ComposingKeyPress, ownsComposition: (target: EventTarget | null) => boolean): boolean {
  if (!COMPOSING_KEYS.has(event.key) || ownsComposition(event.target)) return false;
  const { target } = event;
  if (target && 'closest' in target && typeof target.closest === 'function' && target.closest(`[${FIND_BAR_ATTR}]`)) return findKeyPending(event);
  return isComposingKey(event);
}

/** Keeps input-method key presses from the page's handlers (see the module comment); returns a function that stops. */
export function guardComposingKeys(host: EventTarget, ownsComposition: (target: EventTarget | null) => boolean): () => void {
  const onKey = (event: Event): void => {
    if (!('key' in event) || typeof event.key !== 'string') return;
    const press: ComposingKeyPress = {
      key: event.key,
      target: event.target,
      isComposing: 'isComposing' in event && event.isComposing === true,
      keyCode: 'keyCode' in event && typeof event.keyCode === 'number' ? event.keyCode : 0,
    };
    if (isInputMethodKey(press, ownsComposition)) event.stopImmediatePropagation();
  };
  host.addEventListener('keydown', onKey, { capture: true });
  return () => host.removeEventListener('keydown', onKey, { capture: true });
}
