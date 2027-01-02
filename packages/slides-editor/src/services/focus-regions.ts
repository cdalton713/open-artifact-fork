/**
 * F6 on the page: finds the regions of `lib/focus-regions.ts`, moves the
 * focus from one to the next (each gives it back to the control that had it
 * last), closes what popped up over them first, and notes that the focus was
 * moved this way, since Delete on the thumbnails goes by it.
 *
 * The key is taken on its way down, at the document: after the strip has noted
 * it at the window, before the notifications and the comment tools, which
 * listen for F6 on their own, get to see it.
 */

import { flushSync } from 'react-dom';
import { focusAnnotateToolbar } from '@openartifactsai/editor-kit';
import { isComposingKey, toastsTakeKey } from '@openartifactsai/ui';
import { activeEditor, focusEditor } from '../components/TextEditor.tsx';
import { NO_LANDING_ATTRIBUTE, ROW_ATTRIBUTE } from '../lib/focus-landing.ts';
import { FOCUS_REGIONS, escapesToStage, regionsToTry, thumbsTakeDelete, walkOf, type FocusRegion, type RegionStep, type ToastVisit } from '../lib/focus-regions.ts';
import { OVERLAY_SELECTOR, anyOverlayOpen, hasModalDialog, hasOpenOverlay } from '../lib/open-overlay.ts';
import { deckOrder, useDeck } from '../state/deck.ts';
import { useView } from '../state/view.ts';
import { setClipboardRegion } from './clipboard.ts';
import { useComments } from './comments.ts';

/** A field of a popup that holds words Enter would keep: walking away keeps them. */
const UNSAVED = '[data-open-artifacts-unsaved]';

const THUMBS = '[data-open-artifacts-thumbs]';
const COMMENT_TOOLS = '[data-annotate-toolbar]';
const TOAST_COLUMN = '[data-toast-viewport]';
const TOAST = '[data-toast]:not([data-ending-style])';

/** What each region is on the page. A popup's own format controls are not the strip. */
const ROOTS: Record<FocusRegion, string> = {
  start: '[data-open-artifacts-start-card]',
  notice: '[data-open-artifacts-banners]',
  stage: '[data-open-artifacts-stage], [data-open-artifacts-grid-columns], [data-open-artifacts-canvas-engine]',
  format: '[data-open-artifacts-format-bar]:not([data-base-ui-portal] *)',
  foot: `[data-open-artifacts-foot-row], ${COMMENT_TOOLS}`,
  end: '[data-open-artifacts-end-row]',
  pager: '[data-open-artifacts-pager]',
  thumbs: '[data-rail-position]',
  edge: '[data-slide-edge-lines]',
  panel: '[data-open-artifacts-properties]',
  toasts: TOAST_COLUMN,
};
const ANY_ROOT = Object.values(ROOTS).join(', ');

/** What takes the focus. A separator sizes its panel: Tab gets there, F6 does not start there. */
const CONTROLS =
  'button:not(:disabled), a[href], input:not(:disabled, [type="hidden"]), select:not(:disabled), textarea:not(:disabled), [contenteditable="true"], [tabindex]:not([tabindex="-1"], [role="separator"])';

/** The control a region starts at, where that isn't its first: the lines themselves, the first property. */
const FIRST: Partial<Record<FocusRegion, string>> = {
  edge: '[data-edge-lines-door]',
  panel: `[${ROW_ATTRIBUTE}] :not([${NO_LANDING_ATTRIBUTE}])`,
};

/** The visit to the notifications that is on, and the ones F6 has been to: each calls it once. */
const visited = new WeakSet<Element>();
let visit: ToastVisit | null = null;

/** The control that had the focus last, by region. */
const last = new Map<FocusRegion, HTMLElement>();
/** What had the focus last outside every popup. */
let underPopups: HTMLElement | null = null;
/** The last F6 is newer than the last press with a pointer. */
let walked = false;

/** The region `node` is in, the innermost when one holds another; null for none. */
function regionOf(node: Element | null): FocusRegion | null {
  const root = node?.closest(ANY_ROOT);
  return (root && FOCUS_REGIONS.find((id) => root.matches(ROOTS[id]))) ?? null;
}

const allOf = (selector: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(selector)];
const isShown = (el: HTMLElement): boolean => el.getClientRects().length > 0 && el.closest('[inert], [hidden], [aria-hidden="true"]') === null;

/** Focuses `el` with its ring, wherever the last press came from; false when it would not take the focus. */
function focusShown(el: HTMLElement): boolean {
  const how: FocusOptions & { focusVisible: boolean } = { preventScroll: true, focusVisible: true };
  el.focus(how);
  return document.activeElement === el;
}

/** Focuses an element that takes no focus of its own; it can have it until the focus goes elsewhere on the page. */
function focusBorrowed(el: HTMLElement): boolean {
  if (!el.hasAttribute('tabindex')) {
    el.tabIndex = -1;
    const lent = new AbortController();
    const giveBack = (): void => {
      // Still the page's focus: only the window lost it.
      if (document.activeElement === el) return;
      el.removeAttribute('tabindex');
      lent.abort();
    };
    el.addEventListener('blur', giveBack, { signal: lent.signal });
  }
  return focusShown(el);
}

/** Where the focus may land in a region, the likeliest first: what had it last, where the region starts, then its controls in order. */
function landingsIn(id: FocusRegion): HTMLElement[] {
  const controls = allOf(ROOTS[id]).flatMap((root) => [...root.querySelectorAll<HTMLElement>(CONTROLS)]).filter((el) => regionOf(el) === id && isShown(el));
  const start = FIRST[id];
  const likely = [controls.find((el) => el === last.get(id)), start === undefined ? undefined : controls.find((el) => el.matches(start))];
  return [...likely.filter((el) => el !== undefined), ...controls];
}

/** Puts the focus on the slide, or back in the text being typed; what is selected stays selected. */
export function landOnStage(): boolean {
  setClipboardRegion('stage');
  if (activeEditor()) {
    focusEditor();
    return true;
  }
  const stage = allOf(ROOTS.stage).find(isShown);
  return stage !== undefined && focusBorrowed(stage);
}

/** The list takes the focus, not a thumbnail: the arrow keys and Delete then act on the slides. */
function landOnThumbs(): boolean {
  const list = allOf(`${ROOTS.thumbs} ${THUMBS}`).find(isShown);
  if (!list) return false;
  useView.getState().endTextEdit();
  if (!focusBorrowed(list)) return false;
  setClipboardRegion('slides');
  return true;
}

/** Moves the focus into a region. False when it isn't showing or has nothing to focus. */
function enter(id: FocusRegion): boolean {
  if (id === 'stage') return landOnStage();
  if (id === 'thumbs') return landOnThumbs();
  // The strip is out of sight while the edge lines' card is open.
  if (id === 'format' && useView.getState().edgeCardOpen) return false;
  if (!(id === 'foot' && focusAnnotateToolbar(document)) && !landingsIn(id).some(focusShown)) return false;
  setClipboardRegion('stage');
  return true;
}

/** Notes that F6 goes to the notifications now, and from where. */
function visitToasts(from: FocusRegion | null, step: RegionStep): void {
  visit = { from, step };
  for (const card of allOf(TOAST)) visited.add(card);
}

/** Walks one step from `at` to the next region that takes the focus. True when that is the notifications, which are not focused here. */
function walkToToasts(at: FocusRegion | null, step: RegionStep): boolean {
  for (const id of regionsToTry(at, step, visit)) {
    if (id === 'toasts' && document.querySelector(TOAST)) {
      visitToasts(at, step);
      return true;
    }
    if (id !== 'toasts' && enter(id)) {
      visit = null;
      return false;
    }
  }
  return false;
}

/* ------------------------------- popups ------------------------------- */

const openPopups = (): HTMLElement[] => allOf(OVERLAY_SELECTOR).filter((el) => anyOverlayOpen([el], (popup) => popup.contains(document.activeElement)));

/** Presses a key in a popup. The editor's own shortcuts don't see it: Escape would clear the selection too. */
function pressIn(el: Element, key: 'Enter' | 'Escape'): void {
  const stop = (event: Event): void => event.stopPropagation();
  document.addEventListener('keydown', stop);
  flushSync(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }));
  });
  document.removeEventListener('keydown', stop);
}

/** Closes every popup, keeping what was typed in it. False when one stays: its words can't be kept, or it won't close. */
function closePopups(): boolean {
  const unsaved = document.querySelector<HTMLElement>(UNSAVED);
  if (unsaved) {
    pressIn(unsaved, 'Enter');
    if (openPopups().some((popup) => popup.contains(unsaved))) return false;
  }
  // A field keeps its words as the focus leaves it.
  if (activeEditor()) focusEditor();
  else if (underPopups?.isConnected) underPopups.focus({ preventScroll: true });
  for (let left = 8; left > 0; left--) {
    const top = openPopups().at(-1);
    if (!top) return true;
    pressIn(top, 'Escape');
  }
  return openPopups().length === 0;
}

/** Popups are closing under a walk that goes on once they are gone. */
let closing = false;

/** Walks on from the region the open popups belong to, once they are gone: some hand the focus back only then. */
function walkFromPopup(step: RegionStep): void {
  const at = regionOf(underPopups);
  const popups = openPopups();
  if (!closePopups()) return;
  closing = true;
  // A popup fades out for a tenth of a second or so; one that stays longer is not waited for.
  let frames = 30;
  const goOn = (): void => {
    if (frames-- > 0 && popups.some((popup) => popup.getClientRects().length > 0)) return void requestAnimationFrame(goOn);
    setTimeout(() => {
      closing = false;
      // Not after a press elsewhere in the meantime.
      if (walked && !hasOpenOverlay() && walkToToasts(at, step)) allOf(TOAST_COLUMN).some(focusShown);
    }, 0);
  };
  requestAnimationFrame(goOn);
}

/* -------------------------------- keys -------------------------------- */

/** Whether the editor takes F6: not under a dialog or a show, and beside the slide unless a banner asks for something. */
function canWalk(): boolean {
  const view = useView.getState();
  if (view.presenting || useDeck.getState().status !== 'ready' || hasModalDialog()) return false;
  return view.mode === 'edit' || view.canvasEdit || landingsIn('notice').length > 0;
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'F6') return;
  walked = true;
  const step = walkOf(event);
  if (step === null || event.defaultPrevented || isComposingKey(event) || !canWalk()) return;
  const focused = document.activeElement;
  // On the comment tools F6 goes back to where the keyboard came from; with a comment open it goes to them.
  if (useComments.getState().on && (focused?.closest(COMMENT_TOOLS) || hasOpenOverlay())) return;
  if (!event.repeat && !closing) {
    const at = regionOf(focused);
    // A notification that just came up is next, wherever the focus is: the notifications take the key themselves.
    if (toastsTakeKey() && allOf(TOAST).some((card) => !visited.has(card))) return visitToasts(at, step);
    if (hasOpenOverlay()) walkFromPopup(step);
    else if (walkToToasts(at, step)) return;
  }
  event.preventDefault();
  event.stopPropagation();
}

function onFocusIn(event: FocusEvent): void {
  const el = event.target;
  if (!(el instanceof HTMLElement)) return;
  if (!el.closest(OVERLAY_SELECTOR)) underPopups = el;
  const id = regionOf(el);
  if (id && !el.matches(ROOTS[id])) last.set(id, el);
}

/** Has F6 walk through the regions until `signal` aborts. */
export function installFocusRegions(signal: AbortSignal): void {
  document.addEventListener('keydown', onKeyDown, { capture: true, signal });
  document.addEventListener('focusin', onFocusIn, { signal });
  document.addEventListener(
    'pointerdown',
    () => {
      walked = false;
      visit = null;
    },
    { capture: true, signal },
  );
}

/** The strip or the panel an Escape leaves for the slide, null when it is for something else. */
export function regionToLeave(event: KeyboardEvent): 'format' | 'panel' | null {
  if (event.defaultPrevented || hasOpenOverlay()) return null;
  const at = event.target instanceof Element ? regionOf(event.target) : null;
  return escapesToStage(event, at) ? at : null;
}

/** Whether a key comes from the strips, panels and lists around the slide, where Tab goes from control to control. */
export function pressedBesideStage(event: KeyboardEvent): boolean {
  const at = event.target instanceof Element ? regionOf(event.target) : null;
  return at !== null && at !== 'stage';
}

/** True for a Delete that is for the slide in the thumbnails F6 went to, not for the picked rows or columns of a table. */
export function thumbsOwnDelete(event: KeyboardEvent): boolean {
  const onThumbs = event.target instanceof Element && event.target.matches(THUMBS);
  return thumbsTakeDelete(event, { walked, onThumbs, slides: deckOrder(useDeck.getState()).length });
}
