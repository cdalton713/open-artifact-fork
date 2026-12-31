/**
 * Where the person was reading, given back when the page loads again: after a change of its files, a reload of the tab,
 * and on the next visit. The place is not a number of pixels but what was on the screen, so it holds when the page got
 * longer above it, or the window another width. What arrives late (pictures, parts a script draws) moves the page
 * under the place, which is put right until the page has settled or the person does something.
 */

import { boot, find, hash, hasFragment, inFront, isRecord, loaded, named, pagePath, parsed, pathTo, readStored, scrollWindowTo, store, tab } from './frame.ts';

/** Something that was on the screen, and where. */
export interface PlaceMark {
  /** The number of its words, 0 for too few to know it by. */
  words: number;
  /** Its top, in px below the screen's. */
  top: number;
  tag: string;
  /** It was the `nth` (from 0) of the `of` elements with its tag. */
  nth: number;
  of: number;
  /** The selector that found it in that version of the page. */
  path?: string;
}
/** What is kept of the window's place: the page it is on, its top, and what was on the screen then. */
export interface KeptPlace {
  p: string;
  y: number;
  marks?: PlaceMark[];
}

const TAB_KEY = tab ? `open-artifacts:scroll:${tab}` : 'open-artifacts:scroll';
/** Where the person last was in this artifact, kept in their browser. */
const LAST_KEY = named.keep === true && boot.id ? `open-artifacts:last-scroll:${boot.id}` : null;
const SAVE_MS = 150;
/** The page's first half minute, in which its place is still put right. */
const SETTLE_MS = 30_000;
const MAX_MARKS = 3;
/** The rows the screen is looked at in. */
const ROWS = 8;
/** An element is known by this much of its words, and not at all by fewer than the least. */
const WORDS_KEPT = 120;
const WORDS_LEAST = 12;
/** Of a tag this common, no single element is looked for by its words. */
const TOO_MANY = 5000;
const TEXT_BLOCKS = 'p,h1,h2,h3,h4,h5,h6,li,pre,blockquote,tr,dt,dd,figcaption,summary';

const isRoot = (el: Element): boolean => el === document.body || el === document.documentElement;
const isPicture = (el: Element): el is HTMLImageElement => el.localName === 'img';

/** The number an element's words have (a picture's or a frame's: the end of its address first), 0 for too few of them. */
export function wordsNumber(el: Element): number {
  const address = el.getAttribute('src');
  let text = address ? address.slice(-WORDS_KEPT) : '';
  const nodes = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  // Five times what is kept: indented markup is mostly blanks.
  while (text.length < WORDS_KEPT * 5 && nodes.nextNode()) text += nodes.currentNode.nodeValue ?? '';
  const words = text.slice(0, WORDS_KEPT * 5).replace(/\s+/g, ' ').trim().slice(0, WORDS_KEPT);
  return address || words.length >= WORDS_LEAST ? hash(words) || 1 : 0;
}

/** Stays where it is while the page scrolls (a header fixed or stuck to the top): no place to measure from. */
function pinned(el: Element): boolean {
  for (let at: Element | null = el; at && !isRoot(at); at = at.parentElement) {
    const { position } = getComputedStyle(at);
    if (position === 'fixed' || position === 'sticky') return true;
  }
  return false;
}
/** In a box that is scrolled itself: its place says nothing of the window's. */
function inScrolledBox(el: Element): boolean {
  for (let box = el.parentElement; box && !isRoot(box); box = box.parentElement) if (box.scrollTop) return true;
  return false;
}

/** What to know a place on the screen by: the text around it, else the nearest thing that shows something of its own. */
function shownAt(x: number, y: number): Element | null {
  const front = document.elementsFromPoint(x, y).find((el) => !pinned(el));
  if (!front || isRoot(front)) return null;
  const block = front.closest(TEXT_BLOCKS);
  if (block && wordsNumber(block)) return block;
  const saysSomething = (el: Element): boolean =>
    isPicture(el) || el === block || Array.prototype.some.call(el.childNodes, (node: Node) => node.nodeType === Node.TEXT_NODE && !!node.nodeValue?.trim());
  for (let el: Element | null = front; el && !isRoot(el); el = el.parentElement) if (saysSomething(el)) return el;
  // Nothing but boxes: one that is no wrapper of the whole page still has a place.
  return front.getBoundingClientRect().height <= innerHeight * 2 ? front : null;
}

/** Up to three marks of what is on the screen now, the surest first. */
export function marksOnScreen(): PlaceMark[] {
  const seen = new Set<Element>();
  const marks: PlaceMark[] = [];
  if (!innerWidth || !innerHeight) return marks;
  for (let row = 0; row < ROWS; row++) {
    for (const column of [2, 4]) {
      const el = shownAt(innerWidth / column, (innerHeight * row) / ROWS + 1);
      if (!el || seen.has(el) || inScrolledBox(el)) continue;
      seen.add(el);
      const words = wordsNumber(el);
      const tag = el.tagName;
      if (words && marks.some((mark) => mark.words === words && mark.tag === tag)) continue;
      const path = pathTo(el);
      if (!words && !path) continue;
      const alike = document.getElementsByTagName(tag);
      marks.push({ words, top: Math.round(el.getBoundingClientRect().top), tag, nth: Array.prototype.indexOf.call(alike, el), of: alike.length, ...(path ? { path } : {}) });
    }
  }
  // Words over a path, what starts on the screen over what is cut at its top, and text over a picture.
  const doubt = (mark: PlaceMark): number => (mark.words ? 0 : 4) + (mark.top < 0 ? 1 : 0) + (mark.tag === 'IMG' ? 1 : 0);
  return marks.sort((a, b) => doubt(a) - doubt(b)).slice(0, MAX_MARKS);
}

/** The innermost element with these words: `null` when several beside each other have them, `undefined` for none. */
function withWords(alike: HTMLCollectionOf<Element>, words: number): Element | null | undefined {
  if (!words || alike.length >= TOO_MANY) return undefined;
  let only: Element | undefined;
  for (const el of alike) {
    if (wordsNumber(el) !== words) continue;
    if (only && !only.contains(el)) return null;
    only = el;
  }
  return only;
}

/** The window's top that shows `el` where the mark was, or null when the page does not show it, or not in its flow. */
function topAt(el: Element | null | undefined, mark: PlaceMark): number | null {
  if (!el) return null;
  const pictures = isPicture(el) ? [el] : [...el.getElementsByTagName('img')];
  // They are part of the place: one that waits to be scrolled to would move it later.
  for (const picture of pictures) picture.loading = 'eager';
  const box = el.getBoundingClientRect();
  if ((!box.height && !isPicture(el)) || el.checkVisibility?.() === false || pinned(el) || inScrolledBox(el)) return null;
  return Math.max(0, Math.round(box.top + scrollY - mark.top));
}

/**
 * Where the window's top belongs for these marks, or null when none of them is on the page. A mark is found by its
 * words, or by an id of its own. Failing that, by its number among its kind (edited, but as many of them as before),
 * and last by where it was in the document.
 */
export function topFor(marks: readonly PlaceMark[]): number | null {
  let counted: number | null = null;
  let guessed: number | null = null;
  for (const mark of marks) {
    // The edited text is nearer to what was read than a picture beside it.
    if (mark.tag === 'IMG' && counted !== null) break;
    const alike = document.getElementsByTagName(mark.tag);
    const same = withWords(alike, mark.words);
    const byId = mark.path && !mark.path.includes(' > ') ? find(mark.path) : null;
    const top = topAt(same ?? byId, mark);
    if (top !== null) return top;
    if (alike.length === mark.of) counted ??= topAt(alike[mark.nth], mark);
    guessed ??= topAt(find(mark.path), mark);
  }
  return counted ?? guessed;
}

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isMark = (value: unknown): value is PlaceMark =>
  isRecord(value) && [value.words, value.top, value.nth, value.of].every(isFiniteNumber) && typeof value.tag === 'string' && (value.path === undefined || typeof value.path === 'string');

/** What was read back from storage, when it is a place. */
export function keptPlace(value: unknown): KeptPlace | null {
  if (!isRecord(value) || typeof value.p !== 'string' || !isFiniteNumber(value.y) || value.y < 0) return null;
  const marks = Array.isArray(value.marks) ? value.marks.filter(isMark).slice(0, MAX_MARKS) : [];
  return { p: value.p, y: value.y, ...(marks.length ? { marks } : {}) };
}

/** A picture on its way that will push down what is on the screen: nothing holds its height yet. */
function willPush(picture: HTMLImageElement): boolean {
  if (picture.complete) return false;
  const [box] = picture.getClientRects();
  if (!box || box.height || box.top >= innerHeight) return false;
  // One the browser fetches only near the screen stays as it is while it is away from it.
  return picture.loading !== 'lazy' || (box.bottom >= 0 && box.right >= 0 && box.left < innerWidth);
}

function readLast(): unknown {
  if (!LAST_KEY) return null;
  try {
    return JSON.parse(window.localStorage.getItem(LAST_KEY) ?? 'null');
  } catch {
    return null;
  }
}
function storeLast(place: KeptPlace): void {
  if (!LAST_KEY) return;
  try {
    window.localStorage.setItem(LAST_KEY, JSON.stringify(place));
  } catch {
    // full, or no storage in this context
  }
}

/** Keeps the window's place while the person reads, and gives it back as the page loads. */
export function keepReadingPlace(): void {
  /** The place the window is held to until the page has settled; null once the person takes over. */
  let held: KeptPlace | null = null;
  /** Where the window was last put for it. */
  let putAt = 0;
  let layout: ResizeObserver | null = null;
  let anchoringWas = '';
  let ownScroll = false;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  /** The window's top as it last scrolled, and the place last looked for on the screen (the stored one may be the next version's by now). */
  let lastTop = 0;
  let lastPlace: KeptPlace | null = null;

  const keep = (place: KeptPlace): void => {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    store(TAB_KEY, place);
    storeLast(place);
  };
  const save = (): void => {
    const y = Math.round(scrollY);
    lastPlace = { p: pagePath, y, ...(y > 0 ? { marks: marksOnScreen() } : {}) };
    keep(lastPlace);
  };
  /** The place as the page goes. A frame that is taken away has no layout any more, and its window is at 0: the last marks then, as far as the window has scrolled since. */
  const saveLeaving = (): void => {
    if (Math.abs(scrollY - lastTop) < 1) return save();
    const y = Math.round(lastTop);
    const { y: before = 0, marks: known } = lastPlace ?? {};
    const marks = y > 0 ? known?.map((mark) => ({ ...mark, top: mark.top + before - y })) : undefined;
    keep({ p: pagePath, y, ...(marks ? { marks } : {}) });
  };
  const saveSoon = (): void => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, SAVE_MS);
  };

  const unwatch = (): void => {
    if (!layout) return;
    layout.disconnect();
    layout = null;
    document.documentElement.style.overflowAnchor = anchoringWas;
  };
  const letGo = (): void => {
    held = null;
    unwatch();
  };
  /** Looks for sizes that change, with the browser's own anchoring off: the two would move the window twice. */
  const watchLayout = (): void => {
    if (layout) return;
    const root = document.documentElement;
    anchoringWas = root.style.overflowAnchor;
    root.style.overflowAnchor = 'none';
    layout = new ResizeObserver(putRight);
    layout.observe(root);
    for (const part of document.body?.children ?? []) layout.observe(part);
    for (const picture of document.images) if (!picture.complete) layout.observe(picture);
  };

  const put = (): void => {
    putAt = scrollY;
    if (!held) return;
    // Not laid out (a frame not shown yet): nothing has a place to measure, and nothing can scroll.
    if (!innerHeight) return;
    const marked = topFor(held.marks ?? []);
    const top = marked ?? held.y;
    if (Math.round(scrollY) !== top) scrollWindowTo(top);
    ownScroll ||= scrollY !== putAt;
    putAt = scrollY;
    held = { ...held, y: top };
    store(TAB_KEY, held);
    if ((marked === null && putAt < top - 1) || [...document.images].some(willPush)) watchLayout();
    else unwatch();
  };
  /** The page changed under the place: put it right, unless the window is no longer where it was put. */
  function putRight(): void {
    if (held && Math.abs(scrollY - putAt) < 1 && performance.now() < SETTLE_MS) put();
    else letGo();
  }

  addEventListener(
    'scroll',
    () => {
      if (ownScroll) {
        ownScroll = false;
        return;
      }
      lastTop = scrollY;
      letGo();
      saveSoon();
    },
    { passive: true },
  );
  for (const type of ['pointerdown', 'keydown']) addEventListener(type, letGo, { capture: true, passive: true });
  addEventListener('pagehide', () => {
    if (saveTimer !== undefined) saveLeaving();
  });

  void parsed.then(() => {
    const here = keptPlace(readStored(TAB_KEY));
    // A browser tab new to the artifact goes back to where the person last was in it.
    const kept = here ?? keptPlace(readLast());
    // Another page of the artifact (or one never scrolled) starts at the top.
    if (!kept || kept.p !== pagePath) {
      store(TAB_KEY, { p: pagePath, y: 0 });
      return;
    }
    // A fragment says where to be.
    if (hasFragment()) return;
    if (!here) store(TAB_KEY, kept);
    held = kept;
    put();
    // The frame gets its size later (its tab was opened in the background), however long that takes.
    if (!innerHeight) addEventListener('resize', put, { once: true });
    void loaded.then(putRight);
  });

  // The version before this one is still in front, and the person scrolls on there.
  const follow = (ev: StorageEvent): void => {
    if (ev.key !== TAB_KEY || document.readyState === 'loading' || hasFragment()) return;
    const place = keptPlace(readStored(TAB_KEY));
    if (place?.p !== pagePath) return;
    held = place;
    put();
  };
  addEventListener('storage', follow);
  // Its last word comes as it is taken away. After that, what is stored is by a version behind this one.
  void inFront.then(() => setTimeout(() => removeEventListener('storage', follow), 2 * SAVE_MS));

  // A picture or a frame that arrived may stand where the place was named: name it again.
  let arrivals: ReturnType<typeof setTimeout> | undefined;
  document.addEventListener(
    'load',
    () => {
      clearTimeout(arrivals);
      arrivals = setTimeout(() => {
        const kept = keptPlace(readStored(TAB_KEY));
        if (kept?.y && !layout && innerHeight && saveTimer === undefined && Math.abs(kept.y - scrollY) < 1) save();
      }, SAVE_MS);
    },
    true,
  );

  // A window opened in the background has no height yet: it goes to its fragment once it has one.
  if (!innerHeight) {
    addEventListener(
      'resize',
      () => {
        if (document.readyState === 'complete') document.querySelector(':target')?.scrollIntoView({ behavior: 'instant' });
      },
      { once: true },
    );
  }
}
