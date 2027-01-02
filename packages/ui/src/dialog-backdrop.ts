/** One dialog replacing another keeps the page as dark as it was: the new backdrop's fade goes on from where the old one was. */

/** When the page went dark for each dialog shown. */
const darkSince = new WeakMap<Element, number>();
let replaced: { popup: Element; since: number } | null = null;

/** The dialog's popup is leaving the page: while still open, for the one that takes its place now. */
export function noteDialogLeft(popup: Element): void {
  const since = darkSince.get(popup);
  if (since === undefined || !popup.hasAttribute('data-open')) return;
  const left = { popup, since };
  replaced = left;
  queueMicrotask(() => {
    if (replaced === left) replaced = null;
  });
}

/** The dialog's popup came onto the page at `now` (the page's timeline, ms). */
export function noteDialogShown(popup: Element, now: number): void {
  if (darkSince.has(popup)) return;
  const old = replaced;
  const continues = old !== null && old.popup.ownerDocument === popup.ownerDocument && old.popup.hasAttribute('data-nested') === popup.hasAttribute('data-nested');
  darkSince.set(popup, continues ? old.since : now);
  const backdrop = popup.parentElement?.querySelector<HTMLElement>(':scope > [data-dialog-backdrop][data-starting-style]');
  if (!continues || !backdrop) return;
  replaced = null;
  // The fade starts from the style in force before the attribute goes: have it computed.
  void getComputedStyle(backdrop).opacity;
  backdrop.removeAttribute('data-starting-style');
  for (const fade of backdrop.getAnimations()) fade.currentTime = now - old.since;
}
