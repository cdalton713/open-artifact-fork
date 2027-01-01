/**
 * A doc's length by tab, in docs-core's `countWords`: what the page adds to the tab it shows for the whole doc's
 * count, and what another artifact's page reads of a doc without showing it.
 */
import { type ChipLookup, tabWords } from '@openartifactsai/docs-core';
import type { DocStore } from './store.ts';

export interface TabLength {
  id: string;
  name: string;
  /** The tab this one is a subtab of. */
  subtabOf?: string;
  rev: number;
  words: number;
}

export interface DocLength {
  /** Raised by every write to the doc. */
  head: number;
  /** When the doc was last written to. */
  updated: string;
  /** Every tab's words together. */
  words: number;
  /** The tabs in the order the doc shows them. */
  tabs: TabLength[];
}

/** What the doc's chips name: its dropdown options, its tabs, and the people `person` knows. */
export function docChips(store: DocStore, person: (id: string) => string | null): ChipLookup {
  const { enums, tabs } = store.manifest;
  return {
    option: (list, index) => (Object.hasOwn(enums, list) ? (enums[list]!.options[index]?.name ?? null) : null),
    tab: id => (Object.hasOwn(tabs, id) ? tabs[id]!.name : null),
    person,
  };
}

export function docLength(store: DocStore, chips: ChipLookup): DocLength {
  const tabs = store.tabIds().map((id): TabLength => {
    const tab = store.tab(id);
    const doc = store.doc(id);
    return { id, name: tab.name, ...(tab.subtabOf ? { subtabOf: tab.subtabOf } : {}), rev: doc.rev, words: tabWords(doc, chips) };
  });
  return { head: store.manifest.head, updated: store.manifest.updated, words: tabs.reduce((sum, tab) => sum + tab.words, 0), tabs };
}
