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
 *
 * The doc tells it `{doc: {tab, words, documentWords, rev, saved, state}}` when any of them changes: the tab it
 * shows, that tab's length as it is typed and the whole doc's (docs-core's `countWords`; `documentWords` is null
 * until the server has counted the other tabs), the tab's rev on the server, and whether every word typed is saved.
 * `punctuation` and `documentPunctuation` are how many of those words are punctuation marks, for a page that shows
 * the length without them. With them `asked`, the mark of the last input heard when it had one, and `missing`, the tab the input names while
 * the doc has no such tab (an id no tab has, or words that are not an id): the doc then stays at the tab it shows.
 */
import { type TextLength, tabOfRef } from '@openartifactsai/docs-core';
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
  return { tab, unknown, writing: asked.tools === 'writing', askAgent: asked.askAgent !== false, ask: markOf(asked.ask) };
}

export const useHost = create<HostAsk>(() => ({ tab: null, unknown: null, writing: false, askAgent: true, ask: null }));

/**
 * Takes an input as it comes (the Shell says the last one again after each load, and may say one twice): keeps what
 * it asks, and has `show` open the tab it names when that is another tab than the input before named, or when the
 * input carries another mark than the one before: a new asking.
 */
export function hearHost(input: unknown, show: (tab: string) => void): void {
  const ask = hostAsk(input);
  const before = useHost.getState();
  if (ask.tab !== before.tab || ask.unknown !== before.unknown || ask.writing !== before.writing || ask.askAgent !== before.askAgent || ask.ask !== before.ask) useHost.setState(ask);
  if (ask.tab && (ask.tab !== before.tab || (ask.ask !== null && ask.ask !== before.ask))) show(ask.tab);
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
}

/** What the doc tells the page, from what it shows now. */
export function docTold(facts: { tab: string; words: number; punctuation?: number; others: number | TextLength | null; rev: number; state: SavedState; asked?: AskMark | null; missing?: string | null }): DocTold {
  const { tab, words, punctuation = 0, rev, state, asked, missing } = facts;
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
