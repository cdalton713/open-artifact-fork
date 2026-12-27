/**
 * Where each tab was being read: going back to a tab, reloading the page or opening the doc again returns there. Only
 * a tab opened by name returns; a link or a comment that goes to a place scrolls there itself. Turning Viewing on or
 * off, which draws the text anew, stays on the words being read.
 *
 * A place is the blocks at the top of the window, by their ids, so it holds when the text above them changes. This
 * browser tab's own place comes first, then the one last read in this browser. An editor inside a card keeps neither.
 */
import { editorInCard, storedJson } from '@openartifactsai/editor-kit';

/** How long a tab may take to draw its kept place. */
const SETTLE_MS = 5000;
/** How soon after a scroll the place is written down. */
const SAVE_MS = 150;
/** The person has taken the scrolling over. */
const TAKEN_OVER = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
/** Blocks kept for a place: the later ones stand in for the first when it has gone. */
const KEPT_BLOCKS = 3;

/** A block at the top of the window, and how far into it the window starts (negative: the block starts lower). */
type Anchor = [block: string, into: number];
/** Tab id to its place; a tab at its top has an empty one. */
type Places = Record<string, Anchor[]>;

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
    const anchor: Anchor = [block.dataset.bid!, Math.round(line - box.top)];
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
  for (const [bid, into] of place) {
    const block = scroller.querySelector(`[data-bid="${CSS.escape(bid)}"]`);
    const shown = block && shownFor(block);
    if (shown) return Math.round(scroller.scrollTop + shown.getBoundingClientRect().top - scroller.getBoundingClientRect().top + (shown === block ? into : 0));
  }
  return null;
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
  const placesIn = (storage: () => Storage) => storedJson<Places>(`open-artifacts:tab-scroll:${artifactId}`, readPlaces, storage);
  const stores = artifactId && !editorInCard() ? [placesIn(() => globalThis.sessionStorage), placesIn(() => globalThis.localStorage)] : [];
  const kept = () => stores.map(store => store.read()?.[tab]).find(place => place) ?? [];
  const going = asked ? asked.place ?? kept() : [];
  if (!stores.length && !going.length) return () => {};

  // Set while the text is still drawing down to the kept place: what scrolls meanwhile is not the person's.
  let observer: ResizeObserver | undefined;
  let settle: ReturnType<typeof setTimeout> | undefined;
  const stopReturning = () => {
    observer?.disconnect();
    observer = undefined;
    clearTimeout(settle);
    for (const type of TAKEN_OVER) scroller.removeEventListener(type, arrived);
  };
  const arrived = () => {
    asked = null;
    stopReturning();
  };
  const approach = () => {
    const top = topOf(scroller, going);
    if (top === null) return;
    scroller.scrollTop = top;
    if (scroller.scrollHeight - scroller.clientHeight >= top) arrived();
  };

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
    if (observer) return;
    read = anchorsAt(scroller);
    save ??= setTimeout(write, SAVE_MS);
  };

  scroller.addEventListener('scroll', onScroll, { passive: true });
  addEventListener('pagehide', write);
  if (going.length) {
    observer = new ResizeObserver(approach);
    observer.observe(page);
    for (const type of TAKEN_OVER) scroller.addEventListener(type, arrived, { passive: true });
    settle = setTimeout(arrived, SETTLE_MS);
  }
  return () => {
    write();
    stopReturning();
    scroller.removeEventListener('scroll', onScroll);
    removeEventListener('pagehide', write);
  };
}
