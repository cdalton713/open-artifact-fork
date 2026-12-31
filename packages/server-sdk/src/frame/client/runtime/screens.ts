/**
 * Which screen a page shows, for a page that swaps what it shows on one address. A comment on the page itself, not on
 * something in it, belongs to the screen it was made on.
 */

import { childrenOf, isSeen } from './boxes.ts';

/** What tells a screen: the page's `#name` view, its first heading, and the item its navigation has selected. */
export interface ScreenMark {
  view?: string;
  heading?: string;
  item?: string;
}

const NAVIGATION = 'nav,aside,[role=navigation],[role=complementary],[role=tablist]';
const CONTROLS = 'a,button,[role=tab],[role=button],[role=menuitem]';
/** A class or state that marks the selected one of several. */
const SELECTED = /(?:^|[-_])(?:active|selected|current)(?:$|[-_])/i;
const FEWEST_ITEMS = 3;
const MOST_ITEMS = 20;
const MOST_CHARS = 60;

const letters = (el: Element | null | undefined): string => (el?.textContent ?? '').replace(/[^\p{L}]+/gu, ' ').trim().toLowerCase().slice(0, MOST_CHARS);

/** The address's fragment when it names a view: not a place in the page, and not a setting. */
function viewOf(hash: string): string {
  let name = hash.slice(1).split('?')[0]!;
  try {
    name = decodeURIComponent(name);
  } catch {
    // as it is written
  }
  return !name || /^comment-|[=&]/.test(name) || document.getElementById(name) || document.getElementsByName(name).length ? '' : name.slice(0, 128);
}

const isSelected = (el: Element): boolean =>
  ['page', 'step', 'true'].includes(el.getAttribute('aria-current') ?? '') || el.getAttribute('aria-selected') === 'true' || SELECTED.test(el.getAttribute('data-state') ?? '') || Array.from(el.classList).some((name) => SELECTED.test(name));

/** The words of the one item selected in a navigation of 3 to 20. */
function selectedItem(): string {
  for (const nav of document.querySelectorAll(NAVIGATION)) {
    const lists = new Map<Element, Element[]>();
    for (const control of nav.querySelectorAll(CONTROLS)) {
      // A control alone in its list item stands for the item.
      let item = control;
      while (item.parentElement && item.parentElement !== nav && childrenOf(item.parentElement).length === 1) item = item.parentElement;
      if (item.parentElement) lists.set(item.parentElement, [...(lists.get(item.parentElement) ?? []), item]);
    }
    for (const items of lists.values()) {
      const chosen = items.filter((item) => isSelected(item) || isSelected(item.querySelector(CONTROLS) ?? item));
      if (items.length >= FEWEST_ITEMS && items.length <= MOST_ITEMS && chosen.length === 1 && isSeen(chosen[0]!)) return letters(chosen[0]);
    }
  }
  return '';
}

export function screenNow(): ScreenMark {
  const view = viewOf(location.hash);
  const heading = letters(Array.from(document.querySelectorAll('h1,h2,h3,[role=heading]')).find((el) => letters(el) && isSeen(el)));
  const item = selectedItem();
  return { ...(view ? { view } : {}), ...(heading ? { heading } : {}), ...(item ? { item } : {}) };
}

export function readScreen(value: unknown): ScreenMark | null {
  if (typeof value !== 'object' || value === null) return null;
  const out: ScreenMark = {};
  for (const key of ['view', 'heading', 'item'] as const) {
    const part = (value as Record<string, unknown>)[key];
    if (typeof part === 'string' && part && part.length <= 128) out[key] = part;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Whether two marks are of different screens. Another view in the address is; else both the heading and the selected item
 * have to differ, since either may only have been edited.
 */
export function isOtherScreen(made: ScreenMark, now: ScreenMark): boolean {
  if ((made.view ?? '') !== (now.view ?? '')) return true;
  return !!made.item && !!now.item && made.item !== now.item && made.heading !== now.heading;
}
