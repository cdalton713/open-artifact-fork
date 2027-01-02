/** Where the keyboard is while notifications come and go. */

const TOAST = '[data-toast]';
const LEAVING = '[data-ending-style]';

/** Whether F6 goes to the notifications now: one shows, and the focus is not in them yet. */
export function toastsTakeKey(doc: Document = document): boolean {
  return doc.querySelector(`${TOAST}:not(${LEAVING})`) !== null && !doc.activeElement?.closest('[data-toast-viewport]');
}

/**
 * Runs `close`, which takes `card` away, and moves the focus that was in the card to where it was before it came to the
 * notifications (`before`). It stays in another notification that took it.
 */
export function closeUnderFocus(card: Element, close: () => void, before: () => HTMLElement | null): void {
  const doc = card.ownerDocument;
  const held = card.contains(doc.activeElement);
  close();
  const next = doc.activeElement?.closest(TOAST) ?? card;
  const back = held && next === card ? before() : null;
  if (back?.isConnected) back.focus({ preventScroll: true });
}
