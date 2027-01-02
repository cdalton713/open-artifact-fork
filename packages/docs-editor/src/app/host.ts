/**
 * The page that shows this doc inside itself (an artifact's page with the doc in an embed): what it asks of the doc,
 * and what the doc tells it.
 *
 * It asks with the embed's input, a record with any of:
 *  - `tab`: the id of the tab to show. The doc shows it, and changes tab when the input names another one; the same
 *    id said again changes nothing, so a person who followed a link to another tab stays there. While the page names
 *    a tab the doc shows no tab list of its own: the list is the page's.
 *  - `tools: 'writing'`: keep what someone writing for hours needs in sight, in a doc they may edit: the toolbar at
 *    the foot of the page, Editing or Suggesting, and whether their words are saved.
 *  - `askAgent: false`: the doc offers no Ask Agent of its own (at the end of the toolbar, in the @ menu, under an
 *    empty doc). A page with its own way to ask an agent says so, so the person meets one way, not two.
 *  - `ask`: a mark of the page's own for this asking, a string of up to 64 characters or a whole number. The doc
 *    says it back as `asked` in what it tells from then on, so the page knows which of its askings a message is
 *    after; and an input with another mark than the one before is a new asking, so it opens the tab it names even
 *    when the input before named the same one.
 *  - `heading`: a heading of that tab (of the tab shown, when the input names none) to go to: its id, or its place
 *    among the tab's headings counting from 0. The doc opens the section it is folded in, brings it to the top and
 *    puts the cursor at its start, without taking the keyboard from the page. As with `tab`, the same heading said
 *    again goes nowhere unless the input carries another mark. A heading is not named by its words: a page may show
 *    a doc its author cannot read (a site looks the doc up for the viewer), and an answer to "is there a heading
 *    that reads so" would tell it the text.
 *  - `headings: true`: the doc tells the tab's headings too (below).
 *
 * The doc tells it `{doc: {tab, words, documentWords, rev, saved, state}}` when any of them changes: the tab it
 * shows, that tab's length as it is typed and the whole doc's (docs-core's `countWords`; `documentWords` is null
 * until the server has counted the other tabs), the tab's rev on the server, and whether every word typed is saved.
 * `punctuation` and `documentPunctuation` are how many of those words are punctuation marks, for a page that shows
 * the length without them. With them `asked`, the mark of the last input heard when it had one, and `missing`, the tab the input names while
 * the doc has no such tab (an id no tab has, or words that are not an id): the doc then stays at the tab it shows.
 * `missingHeading` is the heading the input names while the tab it names is shown and has none such.
 *
 * To a page that asked with `headings: true` it also tells `headings`, the shown tab's headings in order, each
 * `{id, level, words, punctuation}` with the length from it to the next heading (docs-core's `tabHeadings`, without
 * the headings' words, for the reason above: the owner's page reads those with `artifacts`), and `heading`, the id
 * of the one the cursor stands under (null above the first). These speak when the cursor crosses a heading, which
 * is why a page has to ask for them.
 */
import { type HeadingLength, type TextLength, tabOfRef } from '@openartifactsai/docs-core';
import { create } from 'zustand';
import type { SyncStatus } from '../sync/tab-sync.ts';

/** The page's mark for one asking. */
export type AskMark = string | number;

export interface HostAsk {
  tab: string | null;
  /** What the input gave as its tab when that is not the id of a tab: said back as `missing`. */
  unknown: string | null;
  writing: boolean;
  /** False when the page keeps asking the agent to itself. */
  askAgent: boolean;
  ask: AskMark | null;
  /** The heading to go to: its id, or its place among the tab's headings from 0. */
  heading: string | number | null;
  /** The page wants the tab's headings told. */
  headings: boolean;
}

/** The longest mark the doc says back. */
export const ASK_MARK_MAX = 64;

const markOf = (value: unknown): AskMark | null =>
  (typeof value === 'string' && value.length > 0 && value.length <= ASK_MARK_MAX) || (typeof value === 'number' && Number.isSafeInteger(value)) ? (value as AskMark) : null;

/** What an input asks for. Anything it does not say, or says some other way, is not asked. */
export function hostAsk(input: unknown): HostAsk {
  const asked = typeof input === 'object' && input !== null && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const tab = tabOfRef(asked.tab);
  const unknown = tab === null && typeof asked.tab === 'string' && asked.tab.length > 0 ? asked.tab.slice(0, ASK_MARK_MAX) : null;
  return { tab, unknown, writing: asked.tools === 'writing', askAgent: asked.askAgent !== false, ask: markOf(asked.ask), heading: headingAsked(asked.heading), headings: asked.headings === true };
}

const headingAsked = (value: unknown): string | number | null =>
  (typeof value === 'string' && value.length > 0 && value.length <= ASK_MARK_MAX) || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) ? (value as string | number) : null;

/** The heading an asking names among a tab's: by its place, or by its id. */
export function askedHeading<H extends { id: string }>(headings: readonly H[], asked: string | number): H | null {
  return (typeof asked === 'number' ? headings[asked] : headings.find(heading => heading.id === asked)) ?? null;
}

/** A heading as the doc tells it to the page that shows it: its length, not its words. */
export type HeadingTold = Omit<HeadingLength, 'text'>;

export const useHost = create<HostAsk>(() => ({ tab: null, unknown: null, writing: false, askAgent: true, ask: null, heading: null, headings: false }));

/**
 * Takes an input as it comes (the Shell says the last one again after each load, and may say one twice): keeps what
 * it asks, and has `show` open the tab it names when that is another tab than the input before named, or when the
 * input carries another mark than the one before: a new asking. `show` hears whether the tab is to open at the place
 * kept for it (no heading is asked for). Then has `go` take the doc to the heading the input names, when it names
 * another heading than the input before, another tab, or carries another mark.
 */
export function hearHost(input: unknown, show: (tab: string, kept: boolean) => void, go: (heading: string | number, tab: string | null) => void = () => {}): void {
  const ask = hostAsk(input);
  const before = useHost.getState();
  if ((Object.keys(ask) as (keyof HostAsk)[]).some(key => ask[key] !== before[key])) useHost.setState(ask);
  const again = ask.ask !== null && ask.ask !== before.ask;
  if (ask.tab && (ask.tab !== before.tab || again)) show(ask.tab, ask.heading === null);
  if (ask.heading !== null && ask.unknown === null && (ask.heading !== before.heading || ask.tab !== before.tab || again)) go(ask.heading, ask.tab);
}

export type SavedState = 'saved' | 'saving' | 'unsaved' | 'reconnecting' | 'stopped' | 'readonly';

/** The doc's save state from its open tabs': the worst of them. */
export function savedState(saving: Readonly<Record<string, SyncStatus>>, writable: boolean): SavedState {
  const states = Object.values(saving);
  if (states.includes('stopped')) return 'stopped';
  if (states.includes('unsaved')) return 'unsaved';
  if (states.includes('reconnecting')) return 'reconnecting';
  if (states.includes('saving') || states.includes('syncing')) return 'saving';
  return writable ? 'saved' : 'readonly';
}

export interface DocTold {
  tab: string;
  words: number;
  documentWords: number | null;
  /** Of `words`, the punctuation marks counted one each. */
  punctuation: number;
  /** Of `documentWords`; null with it. */
  documentPunctuation: number | null;
  rev: number;
  saved: boolean;
  state: SavedState;
  /** The mark of the last input heard, when it had one. */
  asked?: AskMark;
  /** The tab the input names, while the doc has no such tab. */
  missing?: string;
  /** The heading the input names, while the tab it names is shown and has none such. */
  missingHeading?: string | number;
  /** The shown tab's headings with the length under each, for a page that asked with `headings: true`. */
  headings?: HeadingTold[];
  /** With `headings`: the id of the heading the cursor stands under; null above the first. */
  heading?: string | null;
}

/** What the doc tells the page, from what it shows now. */
export function docTold(facts: {
  tab: string;
  words: number;
  punctuation?: number;
  others: number | TextLength | null;
  rev: number;
  state: SavedState;
  asked?: AskMark | null;
  missing?: string | null;
  missingHeading?: string | number | null;
  /** The tab's headings and the one the cursor is under, when the page asked for them. */
  headings?: { all: readonly HeadingLength[]; at: string | null } | null;
}): DocTold {
  const { tab, words, punctuation = 0, rev, state, asked, missing, missingHeading, headings } = facts;
  const others = typeof facts.others === 'number' ? { words: facts.others, punctuation: 0 } : facts.others;
  return {
    tab,
    words,
    documentWords: others === null ? null : others.words + words,
    punctuation,
    documentPunctuation: others === null ? null : others.punctuation + punctuation,
    rev,
    saved: state === 'saved' || state === 'readonly',
    state,
    ...(asked !== null && asked !== undefined ? { asked } : {}),
    ...(missing ? { missing } : {}),
    ...(missingHeading !== null && missingHeading !== undefined ? { missingHeading } : {}),
    ...(headings ? { headings: headings.all.map(({ id, level, words, punctuation }) => ({ id, level, words, punctuation })), heading: headings.at } : {}),
  };
}

/** The tab an asking names that the doc does not have: an id none of its tabs has, or words that are no tab's id. */
export const missingTab = (ask: Pick<HostAsk, 'tab' | 'unknown'>, tabs: readonly { id: string }[]): string | null =>
  ask.tab === null ? ask.unknown : tabs.some(tab => tab.id === ask.tab) ? null : ask.tab;

/** How long the doc's facts rest before they are told, so typing tells a few times a second at most. */
export const TELL_MS = 200;

/**
 * Tells `emit` what `read` gives now, and again `TELL_MS` after `changed` is called, when it differs from what was
 * told last. `read` gives null while there is nothing to tell (no tab shown yet). Returns `changed`.
 */
export function tellWhenChanged(read: () => DocTold | null, emit: (told: { doc: DocTold }) => void, wait: (run: () => void, ms: number) => unknown = setTimeout): () => void {
  let last = '';
  let waiting = false;
  const tell = () => {
    waiting = false;
    const told = read();
    const text = told ? JSON.stringify(told) : '';
    if (!told || text === last) return;
    last = text;
    emit({ doc: told });
  };
  tell();
  return () => {
    if (waiting) return;
    waiting = true;
    wait(tell, TELL_MS);
  };
}
