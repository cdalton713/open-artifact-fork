/**
 * Where the focus goes around an open dialog: Tab from outside lands on its first control, and closing it gives the
 * focus back to what opened it, also when that took the focus a moment late or when the dialog replaced another one.
 */
import { tabbableElements } from './focusables.ts';

/** On every dialog's popup. */
const DIALOG = '[data-modal-dialog]';
const GUARD = '[data-base-ui-focus-guard]';
const PORTAL = '[data-base-ui-portal]';

interface PlaceInPage {
  readonly isConnected: boolean;
}

/** The parts of an element the return of focus reads. */
export interface FocusPlace extends PlaceInPage {
  matches(selector: string): boolean;
  closest(selector: string): FocusPlace | null;
  contains(other: PlaceInPage | null): boolean;
}

/** The parts of a page the return of focus reads. */
export interface FocusPage<Place extends FocusPlace> extends Pick<EventTarget, 'addEventListener'> {
  readonly activeElement: Place | null;
  readonly body: FocusPlace | null;
  readonly defaultView: { requestAnimationFrame(run: () => void): number } | null;
}

/** Remembers, for one dialog, where its focus came from. */
export interface FocusReturn<Place extends FocusPlace> {
  /** The dialog's popup, once it is on the page. */
  shows(popup: FocusPlace): void;
  /** Call as the dialog opens, before anything in it takes the focus. */
  opens(page: FocusPage<Place>): void;
  /** Call as it closes, or leaves the page while open. */
  closes(): void;
  /**
   * What gets the focus: `false` for nothing (it has already gone elsewhere), `true` when nothing remembered is left
   * on the page.
   */
  target(page: FocusPage<Place>): Place | boolean;
}

/** Keeps the dialogs of a page in touch, so that one replacing another takes over what the other would have returned to. */
export function createFocusReturns<Place extends { closest(selector: string): Place | null } & FocusPlace>() {
  /** What each dialog returns to, nearest first: its opener, the dialog around that, then what that one returns to. */
  const returns = new WeakMap<FocusPlace, () => readonly Place[]>();
  const closing = new WeakSet<FocusPlace>();
  let handedOver: readonly Place[] = [];

  const focused = (page: FocusPage<Place>): Place | null => (page.activeElement === page.body ? null : page.activeElement);
  const from = (opener: Place): readonly Place[] => {
    const around = opener.closest(DIALOG);
    const further = around === null ? [] : (returns.get(around)?.() ?? []);
    if (around === null) return [opener];
    return closing.has(around) ? further : [opener, around, ...further];
  };
  const stays = (place: Place): boolean => {
    const around = place.closest(DIALOG);
    return place.isConnected && (around === null || !closing.has(around));
  };

  return function createFocusReturn(): FocusReturn<Place> {
    let popup: FocusPlace | null = null;
    let places: readonly Place[] = [];
    let settle: (() => void) | null = null;

    /** The first thing outside the dialog to be focused within two frames is what opened it. */
    const watchForOpener = (page: FocusPage<Place>): void => {
      const seen: Place[] = [];
      const watching = new AbortController();
      settle = () => {
        settle = null;
        watching.abort();
        const opener = seen.find((place) => !popup?.contains(place));
        if (opener) places = from(opener);
      };
      const note = () => {
        const place = focused(page);
        if (place !== null && !place.matches(GUARD)) seen.push(place);
      };
      page.addEventListener('focusin', note, { capture: true, signal: watching.signal });
      page.defaultView?.requestAnimationFrame(() => page.defaultView?.requestAnimationFrame(() => settle?.()));
    };

    return {
      shows(next) {
        popup = next;
        closing.delete(next);
        returns.set(next, () => places);
      },
      opens(page) {
        const opener = focused(page);
        places = opener === null ? handedOver : from(opener);
        if (places.length === 0) watchForOpener(page);
      },
      closes() {
        settle?.();
        if (popup !== null) closing.add(popup);
        const left = places;
        handedOver = left;
        queueMicrotask(() => {
          if (handedOver === left) handedOver = [];
        });
      },
      target(page) {
        settle?.();
        const at = focused(page);
        if (at !== null && !(popup?.closest(PORTAL) ?? popup)?.contains(at)) return false;
        return places.find(stays) ?? true;
      },
    };
  };
}

/** For the dialogs of this window. */
export const createFocusReturn = createFocusReturns<Element>();

/** Where Tab goes first in `root`: in a group of radio buttons, the chosen one. */
function firstStop(root: HTMLElement): HTMLElement | undefined {
  const stops = tabbableElements(root);
  const [first] = stops;
  if (!first?.matches('input[type="radio"]')) return first;
  const { name, form } = first as HTMLInputElement;
  return stops.find((stop) => stop.matches('input[type="radio"]:checked') && (stop as HTMLInputElement).name === name && (stop as HTMLInputElement).form === form) ?? first;
}

/**
 * While `popup` is open, Tab from outside it lands on its first tab stop (Base UI's guard before the popup sends it to
 * the last one, which stays right for Shift+Tab); with no tab stop, on what had the focus in it last, or on itself.
 * Returns the function that stops.
 */
export function landOnFirstStop(popup: HTMLElement): () => void {
  const page = popup.ownerDocument;
  const listening = new AbortController();
  const options = { capture: true, signal: listening.signal };
  let backwards = false;
  let last: HTMLElement | null = null;
  const land = (event: FocusEvent): void => {
    const target = event.target as HTMLElement;
    if (popup.contains(target)) last = target;
    const enters = target.matches(GUARD) && target === popup.previousElementSibling && !popup.contains(event.relatedTarget as Node | null);
    if (!enters || backwards || !popup.hasAttribute('data-open') || popup.hasAttribute('data-nested-dialog-open')) return;
    const stop = firstStop(popup) ?? (last?.isConnected ? last : popup);
    // A frame's own page decides what is focused in it.
    if (stop.localName === 'iframe') return;
    event.stopImmediatePropagation();
    stop.focus();
  };
  page.addEventListener('focusin', land, options);
  page.addEventListener('keydown', (event) => { backwards = event.key === 'Tab' && event.shiftKey; }, options);
  page.addEventListener('pointerdown', () => { backwards = false; }, options);
  page.defaultView?.addEventListener('focus', () => { backwards = false; }, { signal: listening.signal });
  return () => listening.abort();
}
