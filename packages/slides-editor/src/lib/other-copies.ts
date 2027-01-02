/**
 * Runs `forget` when something is copied or cut in the page, before the page's
 * own handlers see it. An event that is already handled has not changed what
 * was copied. Returns the uninstaller.
 */
export function onOtherCopies(page: EventTarget, forget: () => void): () => void {
  const seen = (event: Event): void => {
    if (!event.defaultPrevented) forget();
  };
  for (const kind of ['copy', 'cut']) page.addEventListener(kind, seen, true);
  return () => {
    for (const kind of ['copy', 'cut']) page.removeEventListener(kind, seen, true);
  };
}
