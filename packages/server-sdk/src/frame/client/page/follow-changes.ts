/**
 * The person asked for a change from beside the page, and stays where they are while the agent works: when a new version
 * comes, the page goes to what changed most. Only as long as they leave it alone: a scroll, a key or a press since they
 * asked, and the page stays where they put it.
 */

import { fromShell, hash, isRecord, loaded, pagePath, readStored, store, unstore } from './frame.ts';
import { bringIntoView, canBeSeen } from './into-view.ts';

const KEY = 'open-artifacts:follow';
/** A version that comes later than this after the last one is looked at on its own. */
const FOLLOW_MS = 600_000;
/** After the page is shown, for what it draws itself; and after its load when the shell never shows it. */
const DRAWN_MS = 700;
const LOADED_MS = 3000;
const MAX_BLOCKS = 3000;
const BLOCKS = 'p,h1,h2,h3,h4,h5,h6,tr,dt,dd,pre,figcaption,summary';
const NOT_READ = 'script,style,textarea';

/** What the page was when the person asked, by the numbers of its texts. */
interface Followed {
  /** The person's request, by its id. */
  asked: string;
  at: number;
  page: string;
  version: string;
  /** The person scrolled, typed or pressed since. */
  busy?: true;
  texts?: number[];
}

interface Block {
  el: Element;
  text: number;
  length: number;
}

/** The paragraph, heading or row a text is in, else the element straight around it; null for what nobody reads there. */
function blockOf(text: Node): Element | null {
  const inside = text.parentElement;
  return !inside || inside.closest(NOT_READ) ? null : (inside.closest(BLOCKS) ?? inside);
}

/** The texts of the page by the block they are in; null for a page of too many to compare. */
export function textBlocks(): Block[] | null {
  const wordsOf = new Map<Element, string[]>();
  const all = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (all.nextNode()) {
    const words = all.currentNode.nodeValue?.match(/\S+/g);
    const el = words && blockOf(all.currentNode);
    if (!el) continue;
    const list = wordsOf.get(el) ?? [];
    if (!list.length && wordsOf.size === MAX_BLOCKS) return null;
    for (const word of words) list.push(word);
    wordsOf.set(el, list);
  }
  return Array.from(wordsOf, ([el, words]) => {
    const text = words.join(' ');
    return { el, text: hash(text), length: text.length };
  });
}

/** The longest of the texts that were not there before; none when most of the page is new, as that has no one place to go to. */
export function largestChange(before: readonly number[], blocks: readonly Block[], seen: (el: Element) => boolean = canBeSeen): Element | null {
  const known = new Set(before);
  const changed = blocks.filter(({ text }) => !known.has(text));
  if (changed.length * 2 > blocks.length) return null;
  return changed.sort((a, b) => b.length - a.length).find(({ el }) => seen(el))?.el ?? null;
}

const version = (): string => location.pathname.split('/')[2] ?? '';

function readFollowed(): Followed | null {
  const value = readStored(KEY);
  if (!isRecord(value) || typeof value.asked !== 'string' || typeof value.at !== 'number' || typeof value.version !== 'string') return null;
  if (value.page !== pagePath || Date.now() - value.at > FOLLOW_MS) return null;
  const texts = Array.isArray(value.texts) ? value.texts.filter((text) => typeof text === 'number') : null;
  return { asked: value.asked, at: value.at, page: pagePath, version: value.version, ...(value.busy === true ? { busy: true } : {}), ...(texts ? { texts } : {}) };
}

/**
 * Follows the person's request the shell names (`__frame_asked`, its `id` null once none is being worked on) through the
 * versions of the page it brings. `known`: what init said of it, when init came before this script started.
 */
export function followChanges(known?: unknown): void {
  const last = readFollowed();
  /** The version before this one, until this page has gone to what changed since. */
  let coming = last && last.version !== version() ? last : null;
  let asked = last?.asked ?? null;
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const note = (request: string): void => {
    const texts = textBlocks()?.map(({ text }) => text);
    store(KEY, { asked: request, at: Date.now(), page: pagePath, version: version(), ...(texts ? { texts } : {}) } satisfies Followed);
  };
  const show = (): void => {
    if (!coming || !document.body) return;
    const { texts, asked: request } = coming;
    const busy = readFollowed()?.busy === true;
    coming = null;
    // Asked again since: this version is what the next one is compared with.
    const answered = asked === request;
    const change = answered && !busy && texts ? largestChange(texts, textBlocks() ?? []) : null;
    if (settled) unstore(KEY);
    else if (!answered || !busy) note(asked ?? request);
    if (change) bringIntoView(change);
  };
  const showIn = (ms: number): void => {
    clearTimeout(timer);
    timer = setTimeout(show, ms);
  };

  fromShell.set('__frame_size_poke', () => coming && showIn(DRAWN_MS));
  const follow = (id: unknown): void => {
    const request = typeof id === 'string' ? id : null;
    settled = !request;
    // The version that is coming in is still the request's.
    if (settled && !coming) unstore(KEY);
    if (!request || request === asked) return;
    asked = request;
    if (!coming) note(request);
  };
  fromShell.set('__frame_asked', ({ id }) => follow(id));
  if (known !== undefined) follow(known);
  if (coming) void loaded.then(() => coming && !timer && showIn(LOADED_MS));

  const left = (ev: Event): void => {
    const now = ev.isTrusted ? readFollowed() : null;
    if (now && !now.busy) store(KEY, { ...now, texts: undefined, busy: true });
  };
  for (const type of ['wheel', 'touchmove', 'keydown', 'pointerdown']) addEventListener(type, left, { capture: true, passive: true });
}
