/**
 * The parts of the page by name: what its own navigation offers, its tabs, headings and named sections. An address
 * can name one in words (`#open-orders` for the heading "Open orders") though nothing on the page has that id; the
 * reader is taken there as they would go themselves, by the page's own buttons.
 */

import { bringIntoView } from './into-view.ts';
import { isOn, isTab, onShow, press, pressable, reveal, whenShown } from './reveal.ts';

const MAX_ENTRIES = 100;
const MAX_PARTS = 2000;
/** How long the page has to switch views after one of its navigation entries was pressed. */
const SWITCH_MS = 500;

const HEADINGS = ['[role=heading]', ...[1, 2, 3, 4, 5, 6].map((level) => `h${level}`)].join();
const SECTIONS = ['article', 'aside', 'div', 'figure', 'footer', 'form', 'section', 'table'].map((name) => `${name}[id]`).join();

const every = (selector: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(selector)];
const wordsOf = (text: string): string[] => text.toLowerCase().split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean);

/** What a person reads on an element. The count at the end of a tab is a word of its own ("Open 12", not "Open12"). */
function labelOf(el: HTMLElement): string {
  const text = (onShow(el) ? el.innerText : (el.textContent ?? '')).trim();
  const count = isTab(el) ? (el.lastElementChild?.textContent ?? '') : '';
  return /^\d+$/.test(count) && text.endsWith(count) ? `${text.slice(0, -count.length)} ${count}` : text;
}
/** An entry's own words, without those of an icon or a badge inside it. */
const ownText = (el: Element): string => [...el.childNodes].map((node) => (node instanceof Text ? node.data : ' ')).join('');

// ---- the page's own navigation ---------------------------------------------------------------------------------------

/** What marks the entry the reader is at; on a list, the mark may be on the item around the link. */
const CURRENT = ['nav .active', 'nav .on', 'nav [aria-current=""]', '[aria-current=true]', '[aria-current=page]'].join();
const entryIn = (el: Element): Element => (el.localName === 'li' && el.firstElementChild) || el;

/** Where an entry leads, as its own markup has it: a link's address, or everything in a button's data. */
const leadsTo = (el: Element): [name: string, value: string][] =>
  [...el.attributes].filter(({ name }) => (el.localName === 'a' ? name === 'href' : name.startsWith('data-'))).map(({ name, value }) => [name, value]);
const sameLead = (a: Element, b: Element): boolean => String(leadsTo(a)) === String(leadsTo(b));

/** The element an entry leads to, if the page has it already. */
function placeOf(entry: Element): HTMLElement | null {
  for (const [, value] of leadsTo(entry)) {
    const place = document.getElementById(value.replace(/^#/, ''));
    if (place) return place;
  }
  return null;
}

/** The entries of the list that `current` is in: marked up as it is, each leading somewhere of its own. */
function listAround(current: Element): Element[] {
  const item = current.parentElement?.localName === 'li' ? current.parentElement : current;
  const names = (el: Element): string => String(leadsTo(el).map(([name]) => name));
  const list = [...(item.parentElement?.children ?? [])].slice(0, MAX_ENTRIES).map(entryIn);
  return list.filter((el) => {
    const alike = names(el) !== '' && names(el) === names(current) && [...el.classList].every((name) => current.classList.contains(name));
    return alike && list.every((other) => other === el || !sameLead(other, el));
  });
}

const isCurrent = (entry: Element): boolean => every(CURRENT).some((el) => sameLead(entryIn(el), entry));

/** The buttons and fragment links that switch what the page shows. */
function navigation(): HTMLElement[] {
  const switches = (el: Element): el is HTMLElement =>
    pressable(el) && !isTab(el) && (el.localName === 'button' ? !el.hasAttribute('aria-pressed') : el.localName === 'a' && /^#./.test(el.getAttribute('href') ?? ''));
  const entries = new Set([...every(CURRENT).map(entryIn).flatMap(listAround), ...every('nav a')]);
  return [...entries].filter(switches).slice(0, MAX_ENTRIES).filter((el) => {
    if (!onShow(el)) return false;
    // What only scrolls to a place of the page is found as that place.
    const place = placeOf(el);
    return !place || (el.localName !== 'a' && !onShow(place)) || isCurrent(el);
  });
}

/** The heading with the fewest words that has all of the name's. */
function headingNamed(name: string[]): HTMLElement | null {
  let found: HTMLElement | null = null;
  let fewest = Infinity;
  for (const heading of every(HEADINGS)) {
    const words = wordsOf(labelOf(heading));
    if (words.length >= fewest || !onShow(heading) || !name.every((word) => words.includes(word))) continue;
    found = heading;
    fewest = words.length;
  }
  return found;
}

/** Goes to a navigation entry's view and to its place there, if it names one or a heading has its name. */
function follow(entry: HTMLElement, name: string[], wanted: () => boolean): void {
  const arrive = (switched: boolean): void => {
    const place = placeOf(entry);
    // A view that came with the press is read from its start.
    const to = place && onShow(place) ? place : switched ? null : headingNamed(name);
    if (to && wanted()) bringIntoView(to, { instant: true });
  };
  if (isCurrent(entry)) return arrive(false);
  if (entry.localName === 'a') location.replace(new URL(entry.getAttribute('href') ?? '', location.href).href);
  else press(entry);
  setTimeout(() => arrive(isCurrent(entry)), SWITCH_MS);
}

// ---- all of them, and finding one ------------------------------------------------------------------------------------

interface Part {
  element: HTMLElement;
  /** Names it goes by, each as words: read off the page, or from its id. */
  names: string[][];
  /** What a person reads there, when that is a heading or a tab: it may be named by some of its words. */
  heading?: string[];
  show(wanted: () => boolean): void;
}

/** The part itself, or the one the page drew in its place. */
function still(element: HTMLElement): HTMLElement {
  if (element.isConnected) return element;
  return (element.id ? document.getElementById(element.id) : every(element.localName).find((el) => el.textContent === element.textContent)) ?? element;
}

function open(element: HTMLElement, wanted: () => boolean): void {
  reveal(element);
  whenShown(
    () => still(element),
    (el) => {
      // A tab that did not take the press shows nothing of its own.
      if (el && wanted() && (el.getAttribute('aria-selected') !== 'false' || isOn(el))) bringIntoView(el, { instant: true });
    },
  );
}

function parts(): Part[] {
  const entries: Part[] = navigation().map((element) => {
    const label = wordsOf(labelOf(element));
    return { element, names: [label, wordsOf(ownText(element))], show: (wanted) => follow(element, label, wanted) };
  });
  const labelled = (element: HTMLElement): Part => {
    const heading = wordsOf(labelOf(element));
    return { element, names: [heading, wordsOf(element.id)], heading, show: (wanted) => open(element, wanted) };
  };
  const tabs = every('button,[role=tab]').filter((el) => isTab(el) && pressable(el));
  const rest = [
    ...tabs.filter((tab) => tab.hasAttribute('aria-controls')).map(labelled),
    ...every(HEADINGS).map(labelled),
    ...every(SECTIONS).map((element): Part => ({ element, names: [wordsOf(element.id)], show: (wanted) => open(element, wanted) })),
    ...tabs.filter((tab) => !tab.hasAttribute('aria-controls')).map(labelled),
  ];
  // Of two with the same name, the one on show.
  const showing = new Set(rest.filter(({ element }) => onShow(element)));
  return [...entries, ...showing, ...rest.filter((part) => !showing.has(part))].slice(0, MAX_PARTS);
}

/** The part called exactly that, else the heading or tab with the fewest words that has all of the name's. */
function partNamed(name: string[]): Part | null {
  let found: Part | null = null;
  for (const part of parts()) {
    if (part.names.some((words) => String(words) === String(name))) return part;
    if (!part.heading || !name.every((word) => part.heading?.includes(word))) continue;
    if (!found?.heading || part.heading.length < found.heading.length) found = part;
  }
  return found;
}

/**
 * Takes the reader to the part `name` means; `top` is the start of the page and of every box in it. False: the page has
 * no such part. `wanted`: whether the reader still goes there, asked once the page has shown it.
 */
export function showPart(name: string, wanted: () => boolean): boolean {
  const words = wordsOf(name);
  const part = words.length ? partNamed(words) : null;
  if (part) {
    part.show(wanted);
    return true;
  }
  if (name !== 'top') return false;
  for (const box of every('*')) if (box.scrollTop > 0) box.scrollTo({ top: 0, behavior: 'instant' });
  return true;
}
