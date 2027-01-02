/**
 * Where each tab was being read: going back to a tab, reloading the page or opening the doc again returns there. Only
 * a tab opened by name returns, and shows from its top when no place is kept for it; a link or a comment that goes to
 * a place scrolls there itself. Turning Viewing on or off, which draws the text anew, stays on the words being read,
 * and so does a window that gets another width, which wraps the lines anew: a phone unfolded, folded or turned.
 *
 * A place is the blocks at the top of the window, by their ids, so it holds when the text above them changes. This
 * browser tab's own place comes first, then the one last read in this browser. An editor inside a card keeps neither;
 * one whose page asked for the writing tools keeps the places for as long as that page shows it, so going to another
 * chapter and back returns to the line being written.
 */
import { editorInCard, storedJson } from '@openartifactsai/editor-kit';
import { useHost } from './host.ts';

/** How long a tab may take to draw its kept place. */
const SETTLE_MS = 5000;
/** How long the text may take to settle once the window has another width: an unfolding screen passes through a few. */
const TURN_MS = 1000;
/** How soon after a scroll the place is written down. */
const SAVE_MS = 150;
/** The person has taken the scrolling over. */
const TAKEN_OVER = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
/** Blocks kept for a place: the later ones stand in for the first when it has gone. */
const KEPT_BLOCKS = 3;

/** A block at the top of the window, how far into it the window starts (negative: the block starts lower), and how tall it was. */
type Anchor = [block: string, into: number, height?: number];
/** Tab id to its place; a tab at its top has an empty one. */
type Places = Record<string, Anchor[]>;

/** The places of a doc shown for writing inside another artifact's page: that page's visit, kept nowhere else. */
const visits = new Map<string, Places>();
const inVisit = (artifactId: string) => ({ read: (): Places | null => visits.get(artifactId) ?? null, write: (places: Places): void => void visits.set(artifactId, places) });

const isAnchor = (value: unknown): value is Anchor => Array.isArray(value) && typeof value[0] === 'string' && typeof value[1] === 'number';

function readPlaces(value: unknown): Places | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, Anchor[]] => Array.isArray(entry[1]) && entry[1].every(isAnchor)));
}

/** The innermost block the top of the window cuts through, then the next ones to start below it. */
function anchorsAt(scroller: HTMLElement): Anchor[] {
  if (scroller.scrollTop <= 0) return [];
  const line = scroller.getBoundingClientRect().top;
  let cut: Anchor | undefined;
  const below: Anchor[] = [];
  for (const block of scroller.querySelectorAll<HTMLElement>('[data-bid]')) {
    const box = block.getBoundingClientRect();
    if (box.bottom <= line) continue;
    const anchor: Anchor = [block.dataset.bid!, Math.round(line - box.top), Math.round(box.height)];
    if (box.top <= line) cut = anchor;
    else if (below.push(anchor) === KEPT_BLOCKS) break;
  }
  return (cut ? [cut, ...below] : below).slice(0, KEPT_BLOCKS);
}

const isDrawn = (element: Element) => element.getClientRects().length > 0;

/** What shows of a block: itself, or the heading of the folded section it is in. */
function shownFor(block: Element): Element | null {
  if (isDrawn(block)) return block;
  let at = block.closest('.doc-text > *');
  while (at && !isDrawn(at)) at = at.previousElementSibling;
  return at;
}

/** The scroll position of a kept place now, or null while none of its blocks is drawn. */
function topOf(scroller: HTMLElement, place: readonly Anchor[]): number | null {
  for (const [bid, into, height] of place) {
    const block = scroller.querySelector(`[data-bid="${CSS.escape(bid)}"]`);
    const shown = block && shownFor(block);
    if (!shown) continue;
    const box = shown.getBoundingClientRect();
    // Its lines may wrap in another number now: as large a part of it is above the window.
    const above = into > 0 && height ? (into * box.height) / height : into;
    return Math.round(scroller.scrollTop + box.top - scroller.getBoundingClientRect().top + (shown === block ? above : 0));
  }
  return null;
}

/** With its scrollbar: one that shows or goes on the window narrows the text a little, but the screen is the same. */
const windowWidth = () => window.innerWidth;

/**
 * Safari (27.2) holds on to the scroll position it had through a change of the window's size: it sets it again at every
 * later layout, so a smooth scroll to a heading goes nowhere while the list it was chosen from closes. It lets go once
 * the position is set anew.
 */
function freeScroll(scroller: HTMLElement): void {
  const top = scroller.scrollTop;
  scroller.scrollTop = top > 0 ? top - 1 : 1;
  const moved = scroller.scrollTop;
  requestAnimationFrame(() => {
    if (scroller.scrollTop === moved) scroller.scrollTop = top;
  });
}

/** The tab to return to its place when it shows: the place given, or else the one kept. */
let asked: { tab: string; place?: Anchor[] } | null = null;

/** The tab about to show was opened by name, not at a place in it. */
export function returnToKeptScroll(tab: string): void {
  asked = { tab };
}

/** The tab shown is about to be drawn anew: it returns to the words being read now. */
export function returnToThisScroll(scroller: HTMLElement, tab: string): void {
  asked = { tab, place: anchorsAt(scroller) };
}

/** Keeps the place being read in the `tab` shown, and returns there first when asked; the result stops it. */
export function keepTabScroll(scroller: HTMLElement, page: HTMLElement, artifactId: string | null | undefined, tab: string): () => void {
  if (asked?.tab !== tab) asked = null;
  const inCard = editorInCard();
  const placesIn = (storage: () => Storage) => storedJson<Places>(`open-artifacts:tab-scroll:${artifactId}`, readPlaces, storage);
  const stores = !artifactId ? [] : !inCard ? [placesIn(() => globalThis.sessionStorage), placesIn(() => globalThis.localStorage)] : useHost.getState().writing ? [inVisit(artifactId)] : [];
  const kept = () => stores.map(store => store.read()?.[tab]).find(place => place) ?? [];
  const asking = asked ? asked.place ?? kept() : [];
  // Opened by name with no place kept: from its top. The text of the tab before may still be drawn, and a tab that
  // takes its place before the window is laid out again would be left where that one was read. A tab drawn anew
  // (`place` given, even when it names no block) stays where it is.
  if (asked && !asked.place && !asking.length) {
    scroller.scrollTop = 0;
    asked = null;
  }
  if (inCard && !stores.length && !asking.length) return () => {};

  // Set while the text is still drawing down to a place, or wrapping anew around it: what scrolls meanwhile is not the person's.
  let returning: { place: Anchor[]; turned: boolean; observer: ResizeObserver; settle: ReturnType<typeof setTimeout>; from: EventTarget } | undefined;
  const stopReturning = () => {
    if (!returning) return;
    returning.observer.disconnect();
    clearTimeout(returning.settle);
    for (const type of TAKEN_OVER) returning.from.removeEventListener(type, arrived, true);
    returning = undefined;
  };
  const arrived = () => {
    asked = null;
    const turned = returning?.turned;
    // Set without a scroll of its own when the window was there already.
    if (returning && !turned) here = anchorsAt(scroller);
    stopReturning();
    if (turned) freeScroll(scroller);
  };
  const approach = () => {
    const top = returning ? topOf(scroller, returning.place) : null;
    if (top === null) return;
    scroller.scrollTop = top;
    if (!returning!.turned && scroller.scrollHeight - scroller.clientHeight >= top) arrived();
  };
  const returnTo = (place: Anchor[], turned: boolean) => {
    stopReturning();
    // A heading chosen from the outline takes over from a turn as well, wherever that list is.
    const from = turned ? window : scroller;
    returning = { place, turned, from, observer: new ResizeObserver(approach), settle: setTimeout(arrived, turned ? TURN_MS : SETTLE_MS) };
    returning.observer.observe(page);
    for (const type of TAKEN_OVER) from.addEventListener(type, arrived, { capture: true, passive: true });
  };

  // The words at the top of the window, as last seen at this width.
  let width = windowWidth();
  let here = anchorsAt(scroller);
  const turn = new ResizeObserver(() => {
    if (windowWidth() === width) return;
    width = windowWidth();
    if (!returning || returning.turned) returnTo(here, true);
    approach();
  });

  // Read as the person scrolls, while this tab is the one drawn; written down a moment later.
  let read: Anchor[] | undefined;
  let save: ReturnType<typeof setTimeout> | undefined;
  const write = () => {
    clearTimeout(save);
    save = undefined;
    if (!read) return;
    for (const store of stores) store.write({ ...store.read(), [tab]: read });
    read = undefined;
  };
  const onScroll = () => {
    if (returning || windowWidth() !== width) return;
    read = here = anchorsAt(scroller);
    save ??= setTimeout(write, SAVE_MS);
  };

  scroller.addEventListener('scroll', onScroll, { passive: true });
  addEventListener('pagehide', write);
  turn.observe(scroller);
  if (asking.length) returnTo(asking, false);
  return () => {
    write();
    turn.disconnect();
    stopReturning();
    scroller.removeEventListener('scroll', onScroll);
    removeEventListener('pagehide', write);
  };
}
