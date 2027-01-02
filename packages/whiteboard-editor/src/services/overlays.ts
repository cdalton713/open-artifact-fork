/** What is open over the board right now: a modal dialog or full screen, and menus and panels that close on Escape. */

/** A modal dialog, by the mark the shared dialogs carry or by its role. One on its way out is not, nor is a toast. */
const MODAL = ':is([data-modal-dialog], [role="dialog"][aria-modal="true"], [role="alertdialog"]):not([data-toast]):not([data-closed])';
const POPUP = ':is([role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"]):not([data-toast])';
const OPEN_POPUP = `${POPUP}[data-open]`;

/** Whether a modal dialog is open. */
export function modalOpen(doc: Document = document): boolean {
  return doc.querySelector(MODAL) !== null;
}

/** Whether a modal dialog or full screen has the page to itself. */
export function pageTaken(doc: Document = document): boolean {
  return doc.fullscreenElement != null || modalOpen(doc);
}

/** Whether a menu, list or panel is open over the page. */
export function popupOpen(doc: Document = document): boolean {
  return doc.querySelector(OPEN_POPUP) !== null;
}

/** Whether a menu, list or panel is open or still fading out: it hands the focus back only once it is gone. */
export function popupShowing(doc: Document = document): boolean {
  return popupOpen(doc) || doc.querySelector(`${POPUP}[data-ending-style]`) !== null;
}

/**
 * Closes the menu or panel in front as Escape pressed on it would. A field being typed in there is left first, so
 * what was typed is taken and the field does not keep the Escape for itself.
 */
export function closePopupInFront(doc: Document = document): void {
  const view = doc.defaultView;
  const focused = doc.activeElement;
  const popup = focused?.closest(OPEN_POPUP) ?? [...doc.querySelectorAll(OPEN_POPUP)].at(-1);
  if (view === null || popup === undefined) return;
  if (focused instanceof view.HTMLElement && popup.contains(focused) && focused.matches('input, textarea, [contenteditable]:not([contenteditable="false"])')) focused.blur();
  if (popup.isConnected) popup.dispatchEvent(new view.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
}
