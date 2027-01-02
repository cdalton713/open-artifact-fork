/**
 * A doc's length by tab, in docs-core's `countWords`: what the page adds to the tab it shows for the whole doc's
 * count, and what another artifact's page reads of a doc without showing it.
 */
import { type ChipLookup, type HeadingLength, tabHeadings, tabLength } from '@openartifactsai/docs-core';
import type { DocStore } from './store.ts';

export interface TabLength {
  id: string;
  name: string;
  /** The tab this one is a subtab of. */
  subtabOf?: string;
  rev: number;
  words: number;
  /** Of `words`, the punctuation marks counted one each (in Chinese and Japanese text). */
  punctuation: number;
  /** Its headings with the length under each (docs-core's `tabHeadings`), when the reader asked for them. */
  headings?: HeadingLength[];
}

export interface DocLength {
  /** Raised by every write to the doc. */
  head: number;
  /** When the doc was last written to. */
  updated: string;
  /** Every tab's words together. */
  words: number;
  /** Every tab's counted punctuation marks together. */
  punctuation: number;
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

export function docLength(store: DocStore, chips: ChipLookup, { headings = false }: { headings?: boolean } = {}): DocLength {
  const tabs = store.tabIds().map((id): TabLength => {
    const tab = store.tab(id);
    const doc = store.doc(id);
    return { id, name: tab.name, ...(tab.subtabOf ? { subtabOf: tab.subtabOf } : {}), rev: doc.rev, ...tabLength(doc, chips), ...(headings ? { headings: tabHeadings(doc, chips) } : {}) };
  });
  const sum = (of: (tab: TabLength) => number) => tabs.reduce((total, tab) => total + of(tab), 0);
  return { head: store.manifest.head, updated: store.manifest.updated, words: sum(tab => tab.words), punctuation: sum(tab => tab.punctuation), tabs };
}
