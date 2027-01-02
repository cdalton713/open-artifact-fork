/**
 * Whether the main pointer is a finger, and whether the screen is a phone's.
 * Touch screens present with one Play button and a show's Exit drops its word.
 */

import { useSyncExternalStore } from 'react';
import { isPhone as onPhone } from '../lib/present-start.ts';

const QUERY = '(pointer: coarse)';

/** True when the main pointer is coarse (a finger) right now. */
export function isCoarsePointer(): boolean {
  return typeof matchMedia === 'function' && matchMedia(QUERY).matches;
}

/** True on a phone, however it is held. */
export function isPhone(): boolean {
  return onPhone(isCoarsePointer(), screen);
}

function subscribe(listener: () => void): () => void {
  if (typeof matchMedia !== 'function') return () => {};
  const list = matchMedia(QUERY);
  list.addEventListener('change', listener);
  return () => list.removeEventListener('change', listener);
}

/** {@link isCoarsePointer}, re-rendering when it changes. */
export function useCoarsePointer(): boolean {
  return useSyncExternalStore(subscribe, isCoarsePointer, () => false);
}
