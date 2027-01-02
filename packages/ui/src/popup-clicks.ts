/** The clicks around a popup that opens or closes on one of them: the rest of the same double or triple click is not a click of its own. */
import { createLastClick, createOpeningClickFilter, type DialogPart } from './clicks.ts';

/** When the click that closes `popup` (on a control in it, or beside it) is the first of a double click, the second does nothing. Serves as the popup's `ref`. */
export function watchClosingClick(popup: HTMLElement | null): (() => void) | undefined {
  const view = popup?.ownerDocument.defaultView;
  if (!popup || !view) return undefined;
  const last = createLastClick();
  const watching = new AbortController();
  view.addEventListener('click', (event) => {
    if (popup.hasAttribute('data-open')) last.note(event);
  }, { capture: true, signal: watching.signal });
  view.addEventListener('keydown', () => last.forget(), { capture: true, signal: watching.signal });
  const closing = new view.MutationObserver(() => {
    if (!popup.hasAttribute('data-open')) last.closed();
  });
  closing.observe(popup, { attributeFilter: ['data-open'] });
  return () => {
    watching.abort();
    closing.disconnect();
    last.closed();
  };
}

/** Until the first click of its own, an open dialog ignores the rest of the double click that opened it. Returns the function that stops. */
export function ignoreOpeningClicks(popup: HTMLElement): () => void {
  const page = popup.ownerDocument;
  const view = page.defaultView;
  if (!view) return () => {};
  const opening = createOpeningClickFilter(Date.now());
  const watching = new AbortController();
  const options = { capture: true, signal: watching.signal };
  const partAt = (target: Node): DialogPart => {
    if (popup.contains(target)) return 'popup';
    return target === page.documentElement || popup.closest('[data-base-ui-portal]')?.contains(target) ? 'backdrop' : 'outside';
  };
  const judge = (event: MouseEvent): void => {
    if (!opening.holds(event, partAt(event.target as Node), Date.now())) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  for (const type of ['mousedown', 'click', 'dblclick'] as const) view.addEventListener(type, judge, options);
  // A press on a disabled control sends no click to count.
  view.addEventListener('pointerdown', (event) => {
    if (event.target instanceof view.Element && event.target.closest(':disabled') !== null) opening.end();
  }, options);
  view.addEventListener('focus', () => opening.end(), { signal: watching.signal });
  return () => watching.abort();
}
