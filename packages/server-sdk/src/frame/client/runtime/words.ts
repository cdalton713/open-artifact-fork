/**
 * Finds the element of a comment again by its words. A page that changed may have other words at the path the comment
 * was put on, and the words themselves somewhere else.
 */

/** What an anchor keeps of its element: the tag, and a print of its words when it has enough of them. */
export interface WordMark {
  tag: string;
  print?: string;
}

const MOST_CHARS = 4096;
/** Fewer characters than this make no print: too many elements would share it. */
const FEWEST_CHARS = 8;
/** The words are printed by every run of this many characters. */
const RUN = 4;
/** Prints this many bits apart, or fewer, are of the same words, edited. */
const SAME_WORDS = 20;
/** How many bits closer the words of another element must be before the comment moves to it. */
const MUCH_CLOSER = 10;
/** The most one search through the page reads. */
const MOST_ELEMENTS = 4096;
const MOST_SEARCHED_CHARS = 262_144;
/** A changed page is searched again after this long; the pause doubles while a search takes the comment nowhere new. */
const SEARCH_PAUSE_MS = 500;
const LONGEST_PAUSE_MS = 8000;

/** Hexadecimal digits of a print. */
const PRINT_LENGTH = 16;
/** A path that is an id alone. */
const OWN_ID = /^#[\w-]+$/;
const FNV_PRIME = 0x01000193;
const PRINT_SEEDS = [0x01000193, 0x811c9dc5];

/**
 * 64 bits for a text, as 16 hex digits: similar texts give prints that differ in few bits. Each run of characters votes
 * on every bit with its hash, and the majority sets it. Empty for a text too short to tell from others.
 */
export function printOf(text: string): string {
  const words = text.slice(0, MOST_CHARS).replace(/\s+/g, ' ').trim();
  if (words.length < FEWEST_CHARS) return '';
  return PRINT_SEEDS.map((seed) => {
    const votes = new Array<number>(32).fill(0);
    for (let end = RUN; end <= words.length; end++) {
      let hash = seed;
      for (let i = end - RUN; i < end; i++) hash = Math.imul(hash ^ words.charCodeAt(i), FNV_PRIME);
      for (let bit = 0; bit < 32; bit++) votes[bit]! += hash & (1 << bit) ? 1 : -1;
    }
    const bits = votes.reduce((sum, vote, bit) => (vote > 0 ? sum | (1 << bit) : sum), 0);
    return (bits >>> 0).toString(16).padStart(8, '0');
  }).join('');
}

/** How many bits two prints differ in; Infinity when either is missing. */
export function bitsApart(a: string, b: string): number {
  if (a.length !== 16 || b.length !== 16) return Infinity;
  let apart = 0;
  for (const at of [0, 8]) {
    for (let diff = parseInt(a.slice(at, at + 8), 16) ^ parseInt(b.slice(at, at + 8), 16); diff; diff &= diff - 1) apart++;
  }
  return apart;
}

export function markOf(el: Element): WordMark {
  const print = printOf(el.textContent ?? '');
  return { tag: el.localName, ...(print ? { print } : {}) };
}

/** The mark an anchor carries, when it is well formed. */
export function readMark(value: unknown): WordMark | null {
  if (typeof value !== 'object' || value === null) return null;
  const { tag, print } = value as Record<string, unknown>;
  if (typeof tag !== 'string' || !/^[a-z][\w.-]{0,63}$/i.test(tag)) return null;
  return { tag, ...(typeof print === 'string' && print.length === PRINT_LENGTH && !/[^\da-f]/.test(print) ? { print } : {}) };
}

/** Another element of the page with the words of a mark, and how many bits apart they are. */
export interface Lookalike {
  el: Element;
  apart: number;
}

/**
 * Whether a comment leaves the element at its path (`apart` bits from its words, null when there is none) for another.
 * Exactly its words, in one place only, take it: unless the path starts at an id (`home`), the element there has nearly
 * the same words, and the other is outside that id. Words that are only alike must be in one place too, and much closer.
 */
export function betterPlace(here: { apart: number; path: string; home: Element | null }, others: Lookalike[]): Element | null {
  const near = here.apart <= SAME_WORDS;
  const equal = others.filter((other) => other.apart === 0);
  if (equal.length === 1 && !OWN_ID.test(here.path) && !(near && here.home && !here.home.contains(equal[0]!.el))) return equal[0]!.el;
  const alike = others.filter((other) => other.apart <= SAME_WORDS);
  return !near && alike.length === 1 && here.apart - alike[0]!.apart >= MUCH_CLOSER ? alike[0]!.el : null;
}

interface Search {
  others: Lookalike[];
  at: number;
  pause: number;
  /** The page's words changed since. */
  stale: boolean;
}

function query(path: string): Element | null {
  try {
    return document.querySelector(path);
  } catch {
    return null;
  }
}

/**
 * Looks comments' elements up, reading the page's words again only once they changed (`changed`). `again` is called when
 * a search was put off: the page changes too often to search it each time.
 */
export function wordFinder(again: () => void) {
  let prints = new WeakMap<Element, string>();
  const searches = new Map<string, Search>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const printAt = (el: Element): string => {
    let print = prints.get(el);
    if (print === undefined) prints.set(el, (print = printOf(el.textContent ?? '')));
    return print;
  };
  /** None on a page too large to read whole: one of several could be taken for the only one. */
  const lookalikes = (tag: string, print: string): Lookalike[] => {
    const all = document.getElementsByTagName(tag);
    if (all.length > MOST_ELEMENTS) return [];
    const found: Lookalike[] = [];
    let chars = MOST_SEARCHED_CHARS;
    for (const el of Array.from(all)) {
      chars -= Math.min(el.textContent?.length ?? 0, MOST_CHARS);
      if (chars < 0) return [];
      const apart = bitsApart(printAt(el), print);
      if (apart <= SAME_WORDS && !el.closest('[data-uncommentable]')) found.push({ el, apart });
    }
    return found;
  };
  const search = (tag: string, print: string): Lookalike[] => {
    const key = `${tag} ${print}`;
    const last = searches.get(key);
    const now = performance.now();
    if (last && (!last.stale || now < last.at + last.pause)) {
      if (last.stale) timer ??= setTimeout(() => ((timer = undefined), again()), last.at + last.pause - now);
      return last.others.filter((other) => other.el.isConnected);
    }
    const others = lookalikes(tag, print);
    const same = !!last && last.others.length === others.length && last.others.every((other, i) => other.el === others[i]!.el);
    searches.set(key, { others, at: now, pause: same ? Math.min(last.pause * 2, LONGEST_PAUSE_MS) : SEARCH_PAUSE_MS, stale: false });
    return others;
  };
  return {
    /** The page's text or elements changed. */
    changed: (): void => {
      prints = new WeakMap();
      for (const last of searches.values()) last.stale = true;
    },
    /** The element an anchor's path and mark are of now: at its path, or where its words went; null when neither is there. */
    find: (path: string, mark: WordMark | null): Element | null => {
      const el = query(path);
      if (!mark) return el;
      const here = el?.localName === mark.tag ? el : null;
      if (!mark.print || here === document.body) return here;
      const apart = here ? bitsApart(printAt(here), mark.print) : Infinity;
      // An id finds its element whatever words were edited in it.
      if (apart === 0 || (apart <= SAME_WORDS && OWN_ID.test(path))) return here;
      const id = /^#[\w-]+/.exec(path)?.[0];
      const other = betterPlace({ apart, path, home: id ? query(id) : null }, search(mark.tag, mark.print).filter((found) => found.el !== here));
      if (other) return other;
      // Words that keep changing (a clock, a score) are where the page says they are.
      return apart <= SAME_WORDS || here?.closest('[data-comment-live]') ? here : null;
    },
    stop: (): void => {
      clearTimeout(timer);
      timer = undefined;
      searches.clear();
      prints = new WeakMap();
    },
  };
}
