/** Tells the page that shows this doc inside itself what the doc holds now (see host.ts), as it changes. */
import type { ShellConnection } from '@openartifactsai/runtime';
import { useEditor } from '../editor/format.ts';
import { chipWordsOnPage } from '../find/controller.ts';
import { countDoc } from '../topbar/word-count.ts';
import { maybeDocClient, onTabWritten } from './doc-client.ts';
import { countTabs, otherTabsWords } from './doc-words.ts';
import { type DocTold, docTold, savedState, tellWhenChanged } from './host.ts';
import { getDocs, useDocs } from './store.ts';

/** The least time between two askings of the server for the other tabs' words, while someone else writes in them. */
const ASK_AGAIN_MS = 2000;

export function startTelling(shell: Pick<ShellConnection, 'embedEmit'>): void {
  let askedAt = 0;
  let waiting = false;
  let changed = () => {};
  // The other tabs' words as last counted, told while a newer count is on its way.
  let last: { tab: string; others: number } | null = null;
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
    const counted = otherTabsWords(project.files, activeTab);
    if (counted === null) ask();
    else last = { tab: activeTab, others: counted };
    const others = counted ?? (last?.tab === activeTab ? last.others : null);
    return docTold({ tab: activeTab, words: countDoc(editor.state.doc, [], chipWordsOnPage).tab.words, others, rev: open.sync.serverRev, state: savedState(saving, writable) });
  };
  changed = tellWhenChanged(read, told => shell.embedEmit?.(told));
  useDocs.subscribe(changed);
  useEditor.subscribe(changed);
  onTabWritten(changed);
}
