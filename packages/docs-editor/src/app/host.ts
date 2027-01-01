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
 *
 * The doc tells it `{doc: {tab, words, documentWords, rev, saved, state}}` when any of them changes: the tab it
 * shows, that tab's length as it is typed and the whole doc's (docs-core's `countWords`; `documentWords` is null
 * until the server has counted the other tabs), the tab's rev on the server, and whether every word typed is saved.
 */
import { tabOfRef } from '@openartifactsai/docs-core';
import { create } from 'zustand';
import type { SyncStatus } from '../sync/tab-sync.ts';

export interface HostAsk {
  tab: string | null;
  writing: boolean;
}

/** What an input asks for. Anything it does not say, or says some other way, is not asked. */
export function hostAsk(input: unknown): HostAsk {
  const asked = typeof input === 'object' && input !== null && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  return { tab: tabOfRef(asked.tab), writing: asked.tools === 'writing' };
}

export const useHost = create<HostAsk>(() => ({ tab: null, writing: false }));

/**
 * Takes an input as it comes (the Shell says the last one again after each load, and may say one twice): keeps what
 * it asks, and has `show` open the tab it names when that is another tab than the input before named.
 */
export function hearHost(input: unknown, show: (tab: string) => void): void {
  const ask = hostAsk(input);
  const before = useHost.getState();
  if (ask.tab !== before.tab || ask.writing !== before.writing) useHost.setState(ask);
  if (ask.tab && ask.tab !== before.tab) show(ask.tab);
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
  rev: number;
  saved: boolean;
  state: SavedState;
}

/** What the doc tells the page, from what it shows now. */
export function docTold(facts: { tab: string; words: number; others: number | null; rev: number; state: SavedState }): DocTold {
  const { tab, words, others, rev, state } = facts;
  return { tab, words, documentWords: others === null ? null : others + words, rev, saved: state === 'saved' || state === 'readonly', state };
}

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
