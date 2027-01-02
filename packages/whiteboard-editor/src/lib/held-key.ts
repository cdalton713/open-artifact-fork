/**
 * A key that closes a panel is often still down when focus lands somewhere
 * else, where its repeats would type or press something.
 */

/** The parts of a key event {@link heldKeyEvent} reads. */
export interface HeldKeyInput {
  type: string;
  key: string;
  repeat: boolean;
}

/** What a key event means while `held` may still be down: a repeat of it to drop, the end of the hold, or something else. */
export function heldKeyEvent(held: string, event: HeldKeyInput): 'drop' | 'end' | 'other' {
  if (event.key !== held) return 'other';
  const repeats = event.type === 'keypress' || (event.type === 'keydown' && event.repeat);
  return repeats ? 'drop' : 'end';
}

/** Drops what `key` still sends until it is let go of, pressed again, or the window loses focus. */
export function dropHeldKey(key: string): void {
  const hold = new AbortController();
  const listening = { capture: true, signal: hold.signal };
  const onKey = (event: KeyboardEvent): void => {
    const meaning = heldKeyEvent(key, event);
    if (meaning === 'end') hold.abort();
    if (meaning !== 'drop') return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  window.addEventListener('keydown', onKey, listening);
  window.addEventListener('keypress', onKey, listening);
  window.addEventListener('keyup', onKey, listening);
  window.addEventListener('blur', () => hold.abort(), { signal: hold.signal });
}
