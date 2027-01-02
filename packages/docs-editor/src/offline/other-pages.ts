/**
 * Edits that other pages of this browser keep for the doc. What a page closed since left goes out from here, whichever
 * tab it is for; while an open page's edits can't be shown here, or don't arrive, a note says so.
 */
import { toast } from '@openartifactsai/ui';
import { docClient } from '../app/doc-client.ts';
import { getDocs, useDocs } from '../app/store.ts';
import { isNetworkError } from '../comments/outbox.ts';
import { readOthersEdits, tellsOpenPages } from '../sync/wal.ts';
import { isCutOff, servedHere, useConnection } from './connection.ts';
import { keepStray } from './deleted-tab.ts';
import { cutOff, nextOtherPages, NO_OTHER_PAGES, type OtherPages } from './face.ts';
import { otherPagesWords } from './words.ts';

const NOTE_ID = 'other-pages';

/** Tabs whose edits have had their turn: what is left for them waits for the next connection. */
const tried = new Set<string>();
/** The look under way, or the one to come. */
const looks: { every: number; busy: boolean; next?: ReturnType<typeof setTimeout> } = { every: 2000, busy: false };
let known = NO_OTHER_PAGES;

async function send(tab: string): Promise<void> {
  const client = docClient();
  if (!getDocs().project?.files.some(file => file.id === tab)) {
    tried.add(tab);
    return keepStray(tab);
  }
  const open = client.openTabOf(tab);
  if (open) return open.sync.takeLeft();
  // Opening it sends what waits for it.
  await client.tab(tab).catch(error => {
    if (!isNetworkError(error)) tried.add(tab);
  });
}

function say(next: OtherPages): void {
  const before = known.says;
  known = next;
  if (next.says === before) return;
  if (next.says) toast.add({ id: NOTE_ID, type: 'info', title: otherPagesWords(next.says, servedHere()), timeout: 0 });
  else toast.close(NOTE_ID);
}

async function look(): Promise<void> {
  if (looks.busy) return;
  clearTimeout(looks.next);
  if (!getDocs().writable) return say(NO_OTHER_PAGES);
  looks.busy = true;
  const found = await readOthersEdits().catch(() => null);
  const left = found?.left.filter(tab => !tried.has(tab)) ?? [];
  if (!isCutOff()) for (const tab of left) await send(tab).catch(() => undefined);
  looks.busy = false;
  if (found) say(nextOtherPages(known, { edits: found.open, cutOff: isCutOff(), inView: !document.hidden }, Date.now()));
  if (tellsOpenPages() && (isCutOff() || left.length || found?.open.length)) looks.next = setTimeout(() => void look(), looks.every);
}

/** Looks now, and again when the person comes back to the page or its connection changes. */
export function watchOtherPages(): void {
  void look();
  if (!tellsOpenPages()) return;
  window.addEventListener('focus', () => void look());
  document.addEventListener('visibilitychange', () => void look());
  useDocs.subscribe((state, before) => {
    if (state.writable !== before.writable) void look();
  });
  useConnection.subscribe((state, before) => {
    if (cutOff(state.link.face) === cutOff(before.link.face)) return;
    tried.clear();
    void look();
  });
}
