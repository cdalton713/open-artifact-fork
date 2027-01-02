/** Tells the page that shows this doc inside itself what the doc holds now (see host.ts), as it changes. */
import type { ShellConnection } from '@openartifactsai/runtime';
import { useEditor } from '../editor/format.ts';
import { chipWordsOnPage } from '../find/controller.ts';
import { countDoc, countHeadings, headingAt, headingsIn } from '../topbar/word-count.ts';
import { maybeDocClient, onTabWritten } from './doc-client.ts';
import type { TextLength } from '@openartifactsai/docs-core';
import { countTabs, otherTabsLength } from './doc-words.ts';
import { type DocTold, askedHeading, docTold, missingTab, savedState, tellWhenChanged, useHost } from './host.ts';
import { getDocs, useDocs } from './store.ts';

/** The least time between two askings of the server for the other tabs' words, while someone else writes in them. */
const ASK_AGAIN_MS = 2000;

export function startTelling(shell: Pick<ShellConnection, 'embedEmit'>): void {
  let askedAt = 0;
  let waiting = false;
  let changed = () => {};
  // The other tabs' words as last counted, told while a newer count is on its way.
  let last: { tab: string; others: TextLength } | null = null;
  const ask = () => {
    const wait = askedAt + ASK_AGAIN_MS - Date.now();
    if (wait > 0) {
      if (!waiting) setTimeout(() => ((waiting = false), changed()), wait);
      waiting = true;
      return;
    }
    askedAt = Date.now();
    void countTabs().then(changed, () => {});
  };
  const read = (): DocTold | null => {
    const { activeTab, project, saving, writable } = getDocs();
    const editor = useEditor.getState();
    const open = activeTab ? maybeDocClient()?.openTabOf(activeTab) : null;
    if (!activeTab || !project || !open || editor.tab !== activeTab || !editor.state) return null;
    const counted = otherTabsLength(project.files, activeTab);
    if (counted === null) ask();
    else last = { tab: activeTab, others: counted };
    const others = counted ?? (last?.tab === activeTab ? last.others : null);
    const host = useHost.getState();
    const shown = countDoc(editor.state.doc, [], chipWordsOnPage).tab;
    const headings = host.headings || host.heading !== null ? headingsIn(editor.state.doc) : [];
    // The heading asked for is looked for in the tab the input names: while another tab shows, it is not missing yet.
    const sought = host.heading !== null && host.unknown === null && (host.tab === null || host.tab === activeTab);
    return docTold({
      tab: activeTab,
      words: shown.words,
      punctuation: shown.punctuation,
      others,
      rev: open.sync.serverRev,
      state: savedState(saving, writable),
      asked: host.ask,
      missing: missingTab(host, project.files),
      missingHeading: sought && !askedHeading(headings, host.heading!) ? host.heading : null,
      headings: host.headings ? { all: countHeadings(editor.state.doc, headings, chipWordsOnPage), at: headingAt(headings, editor.state.selection.head)?.id ?? null } : null,
    });
  };
  changed = tellWhenChanged(read, told => shell.embedEmit?.(told));
  useDocs.subscribe(changed);
  useHost.subscribe(changed);
  useEditor.subscribe(changed);
  onTabWritten(changed);
}
