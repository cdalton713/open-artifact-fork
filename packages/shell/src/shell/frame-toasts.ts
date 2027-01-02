/**
 * The Shell's toasts over the page: in the page's column of notices when the page says where (`toastPlace` in its
 * report, laid out by `lib/toast-place.ts`), so they cover neither its notices nor its controls; in the Shell's corner
 * otherwise, and while the page is hidden (still loading, or under a dialog of the Shell's). A toast under the pointer stays where it is until the pointer leaves it. The column is placed
 * with `--toast-top`, `--toast-end`, `--toast-width` and `--toast-room` on it (`Toaster` in `@openartifactsai/ui`).
 */

import { toastColumn, type ToastColumn } from '../lib/toast-place.ts';
import { useShell } from './store.ts';

const TOASTS = '[data-toast-viewport]';
/** The frame, or what holds it, hidden: while the page loads, and under a dialog of the Shell's. */
const HIDDEN = '[inert], [aria-hidden="true"]';
const PLACE_VARIABLES = ['--toast-top', '--toast-end', '--toast-width', '--toast-room'] as const;

/** Stops following the frame now followed. */
let unfollow: (() => void) | null = null;

function setColumn(viewport: HTMLElement, column: ToastColumn | null): void {
  if (column === null) {
    for (const name of PLACE_VARIABLES) viewport.style.removeProperty(name);
    return;
  }
  const values: Record<(typeof PLACE_VARIABLES)[number], number> = {
    '--toast-top': column.top,
    '--toast-end': column.end,
    '--toast-width': column.width,
    '--toast-room': column.room,
  };
  for (const name of PLACE_VARIABLES) {
    const text = `${Math.round(values[name])}px`;
    if (viewport.style.getPropertyValue(name) !== text) viewport.style.setProperty(name, text);
  }
}

function follow(frame: HTMLIFrameElement): () => void {
  const doc = frame.ownerDocument;
  const view = doc.defaultView;
  if (view === null) return () => {};
  const root = doc.documentElement;
  let waiting = false;

  const resized = new view.ResizeObserver(() => place());
  const hidden = new view.MutationObserver(() => place());

  const columnNow = (): ToastColumn | null => {
    const given = useShell.getState().report.toastPlace;
    if (!given || !frame.isConnected || frame.closest(HIDDEN) !== null) return null;
    const rect = frame.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const pageView = { width: root.clientWidth, height: root.clientHeight };
    const rtl = view.getComputedStyle(root).direction === 'rtl';
    return toastColumn(given, rect, pageView, rtl);
  };
  const place = (): void => {
    const viewport = doc.querySelector<HTMLElement>(TOASTS);
    if (viewport === null) return;
    waiting = viewport.querySelector('[data-toast]:hover') !== null;
    if (!waiting) setColumn(viewport, columnNow());
  };

  const unsubscribe = useShell.subscribe((state, previous) => {
    if (state.report.toastPlace !== previous.report.toastPlace) place();
  });
  resized.observe(frame);
  hidden.observe(doc.body, { subtree: true, attributes: true, attributeFilter: ['inert', 'aria-hidden'] });
  const controller = new AbortController();
  view.addEventListener('resize', place, { signal: controller.signal });
  doc.addEventListener('pointerover', () => { if (waiting) place(); }, { capture: true, signal: controller.signal });
  doc.documentElement.addEventListener('pointerleave', () => { if (waiting) place(); }, { signal: controller.signal });
  place();

  return () => {
    unsubscribe();
    resized.disconnect();
    hidden.disconnect();
    controller.abort();
    const viewport = doc.querySelector<HTMLElement>(TOASTS);
    if (viewport !== null) setColumn(viewport, null);
  };
}

/** Places the Shell's toasts over the page in `frame` from now on; `null` (the frame went) puts them back in the corner. */
export function placeToastsOver(frame: HTMLIFrameElement | null): void {
  unfollow?.();
  unfollow = frame === null ? null : follow(frame);
}
