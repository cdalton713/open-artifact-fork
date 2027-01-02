/**
 * What a person wrote in a tab someone deleted before it arrived. When it is worth it the tab comes back, with the edits
 * where they were made. Else they are put in a new tab, and a note says so; they stay in the write-ahead log, so a tab
 * brought back later gets them too, and the new tab then goes, if it is as it was.
 */
import { type Block, docFromDisk } from '@openartifactsai/docs-core';
import { toast } from '@openartifactsai/ui';
import { uiText } from '@openartifactsai/ui/language';
import { CallDenied, docClient, type LostTab, onLostTab } from '../app/doc-client.ts';
import { session } from '../app/session.ts';
import { showTab } from '../app/start.ts';
import { getDocs, useDocs } from '../app/store.ts';
import { parseAnchor } from '../comments/anchor.ts';
import { isNetworkError } from '../comments/outbox.ts';
import { docComments } from '../comments/store.ts';
import { keepWords } from '../saving/kept-words.ts';
import { droppedNotice } from '../saving/words.ts';
import { suggestingNow } from '../suggest/mode.ts';
import { erasedIn } from '../sync/erased.ts';
import { leftBehind } from '../sync/left-behind.ts';
import { textOfOps } from '../sync/tab-sync.ts';
import { browserTabWal, type TabWal } from '../sync/wal.ts';
import { readDeletedTabs } from '../tabs/DeletedTabsDialog.tsx';
import { withSubtabs } from '../tabs/deleted.ts';
import { deleteMembers, filledTabMembers, mintedTab } from '../tabs/members.ts';
import { deletePlan, parentOf } from '../tabs/tree.ts';
import { TAB_NOT_RESTORED, backWithEdits, broughtBackWords, comesBack, leftTabBlocks, leftTabName, leftTabWords } from './left-tab.ts';
import { proposeOnce } from './propose-once.ts';

/** How long until a new tab the server couldn't be reached for is asked for again. */
const AGAIN_MS = 2000;
const RESTORED_MS = 12_000;
/** How long the note may wait for the log to say the edits are kept. */
const LOGGED_MS = 2000;
/** How often a tab that is back looks for the edits this page has let go of, and how many times before it slows down. */
const LOOK_MS = 100;
const LOOKS = 50;

/** The new tab, and the rev it was filled at (null: an earlier page did, and someone may have used it since). */
interface NewTab {
  id: string;
  rev: number | null;
}

const files = () => getDocs().project?.files ?? [];
/** Deleted tabs whose edits are in a new one, or on their way there. */
const taken = new Set<string>();
/** The names this page gave new tabs: the doc may not list them yet. */
const named = new Set<string>();

const pause = (ms: number) => new Promise<void>(done => setTimeout(done, ms));

/** What `ask` answers, however long the server takes to be reached. */
async function reached<T>(ask: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      return await ask();
    } catch (error) {
      if (error instanceof CallDenied || !isNetworkError(error)) throw error;
      await pause(AGAIN_MS);
    }
  }
}

/** Makes the new tab. The one an earlier try asked for, or an earlier page, may be there already: it has the name. */
async function make(name: string, blocks: Block[], proposed: boolean): Promise<NewTab> {
  const earlier = files().some(file => file.name === name);
  let id: string | null = null;
  return reached(async () => {
    id ??= files().find(file => file.name === name)?.id ?? mintedTab(await docClient().call({ batch: filledTabMembers(files(), name, proposed ? [] : blocks) }));
    if (!id) throw new Error('the new tab has no id');
    if (proposed) await proposeOnce((await docClient().tab(id)).sync, blocks);
    return { id, rev: earlier ? null : (await session().doc.read(id)).rev };
  });
}

/** A tab as the list of deleted tabs has it. */
interface DeletedAs {
  name: string;
  /** Who deleted it. */
  actor?: string;
  /** What a note calls them, when that isn't the viewer. */
  by?: string;
}

async function deletedAs(id: string): Promise<DeletedAs | null> {
  const known = withSubtabs(await readDeletedTabs()).find(tab => tab.id === id);
  if (!known) return null;
  const { by } = known;
  return { name: known.name || uiText('Untitled'), ...(by ? { actor: by.id } : {}), ...(by && by.id !== getDocs().me?.id ? { by: by.agent ? uiText('Agent') : by.name } : {}) };
}

/** Whether the person wrote in a deleted tab after `rev` from another page, or through their agent. */
async function wroteElsewhere(id: string, since: number): Promise<boolean> {
  const { value } = await docClient().call({ member: { verb: 'read', object: 'project', payload: { kind: 'deleted', id, since } } });
  return (value as { wroteElsewhere?: boolean } | undefined)?.wroteElsewhere === true;
}

/** Asks for a deleted tab back, for the edits made in it. */
async function undelete(id: string): Promise<void> {
  try {
    await docClient().call({ member: { verb: 'create', object: 'file', payload: { undelete: id, offlineEdits: true } } });
  } catch (error) {
    if (!(error instanceof CallDenied) || error.reason !== 'already_restored') throw error;
  }
}

/** Shows a tab that is back, and sends what waited for it, however long that takes. False: the tab went again first. */
async function sendLeft(id: string, wal: TabWal | null, show: boolean): Promise<boolean> {
  const { sync } = await reached(() => docClient().tab(id));
  if (show) showTab(id);
  let listed = false;
  for (let looks = 0; ; looks++) {
    await sync.takeLeft();
    await sync.settled();
    if (!(await wal?.waits())) return true;
    const here = files().some(file => file.id === id);
    if (listed && !here) return false;
    listed ||= here;
    await pause(looks < LOOKS ? LOOK_MS : AGAIN_MS);
  }
}

/** Brings the tab back for the edits, when it {@link comesBack}, unless someone did already. Whether it is back. */
async function broughtBack({ id, edits, offline, rev, shown, wal }: LostTab): Promise<boolean> {
  if (!wal || !offline || !getDocs().writable) return false;
  await wal.flushed(LOGGED_MS);
  // Only what the log keeps is there for the tab to take over.
  if (wal.trouble) return false;
  const typed = textOfOps(edits.flatMap(({ ops }) => ops));
  const listed = () => files().find(file => file.id === id);
  let was: DeletedAs | null = null;
  let asked = false;
  try {
    was = await reached(() => deletedAs(id));
    if (was) {
      const { actor } = was;
      const due = (wroteElsewhere: boolean) => comesBack({ typed, me: getDocs().me?.id, by: actor, wroteElsewhere, inView: !document.hidden });
      if (!due(false) || !due(await reached(() => wroteElsewhere(id, rev)))) return false;
      await reached(() => undelete(id));
      asked = true;
    }
  } catch {
    // The server won't give it back.
  }
  if (!asked && !listed()) return false;
  // From here the tab takes the edits over.
  wal.close();
  const name = was?.name ?? listed()?.name ?? uiText('Untitled');
  if (await sendLeft(id, wal, shown).catch(() => false)) toast.add({ id: `back-${id}`, type: 'info', title: broughtBackWords(name, was?.by), timeout: 0 });
  return true;
}

/** The new tab goes again, unless someone has since used it. */
async function dropUntouched({ id, rev }: NewTab, name: string): Promise<void> {
  const file = files().find(item => item.id === id);
  if (!file || file.name !== name || files().some(item => parentOf(files(), item.id) === id)) return;
  if (docComments.store.getState().threads.some(thread => parseAnchor(thread.anchor).tab === id)) return;
  if (rev === null || (await session().doc.read(id)).rev !== rev) return;
  await docClient().call({ batch: deleteMembers(deletePlan(files(), id, false)) });
}

interface Kept {
  made: NewTab;
  /** The new tab's name. */
  as: string;
  /** The deleted tab, when it can come back with the edits. */
  returns: DeletedAs | null;
}

async function restore(lost: LostTab, { made, as, returns }: Kept & { returns: NonNullable<Kept['returns']> }): Promise<void> {
  told.delete(lost.id);
  try {
    await undelete(lost.id);
  } catch {
    toast.add({ title: TAB_NOT_RESTORED, type: 'error' });
    return tell(lost, { made, as, returns });
  }
  if (!(await sendLeft(lost.id, lost.wal, true).catch(() => false))) return;
  toast.add({ title: backWithEdits(returns.name), type: 'success', timeout: RESTORED_MS });
  await dropUntouched(made, as).catch(() => undefined);
}

const noteOf = (id: string) => `left-tab-${id}`;
/** The deleted tabs a note offers to bring back. */
const told = new Set<string>();

function tell(lost: LostTab, kept: Kept): void {
  const { returns, made } = kept;
  if (returns) told.add(lost.id);
  toast.add({
    id: noteOf(lost.id),
    type: 'info',
    title: leftTabWords(returns?.name ?? null, returns?.by),
    timeout: 0,
    ...(returns
      ? { actionProps: { children: uiText('Restore tab'), onClick: () => void restore(lost, { ...kept, returns }) } }
      : lost.shown
        ? {}
        : { actionProps: { children: uiText('Show'), onClick: () => showTab(made.id) } }),
  });
}

/** Nothing of them can be put in a tab: their words, if any, stay at the top of the page. */
function letGo({ edits, wal }: LostTab, error?: unknown): void {
  const words = textOfOps(edits.flatMap(({ ops }) => ops));
  if (words) {
    const tab = getDocs().activeTab;
    if (tab) keepWords(tab, words);
    toast.add(droppedNotice(words, error instanceof CallDenied ? error.reason : undefined, !!tab));
  }
  wal?.forget();
  wal?.close();
}

/** `into`: the name of the tab an earlier page was putting the same edits in. */
async function keep(lost: LostTab, into?: string): Promise<void> {
  const { id, wal } = lost;
  if (taken.has(id)) return wal?.close();
  taken.add(id);
  const left = leftBehind(lost.edits, docClient().writer, textOfOps, erasedIn(id));
  const blocks = leftTabBlocks(left);
  if (!blocks.length) return letGo(lost);
  if (await broughtBack(lost)) return;
  const as = into ?? leftTabName(lost.at, wal?.life ?? docClient().writer.sess, [...files().map(file => file.name), ...named]);
  named.add(as);
  wal?.goesInto(as);
  await wal?.flushed(LOGGED_MS);
  let made: NewTab;
  try {
    made = await make(as, blocks, left.suggested || suggestingNow());
  } catch (error) {
    return letGo(lost, error);
  }
  wal?.setAside();
  await wal?.flushed(LOGGED_MS);
  // From here whoever opens the tab again takes the edits over.
  wal?.close();
  if (lost.shown) {
    await docClient().tab(made.id).catch(() => undefined);
    showTab(made.id);
  }
  tell(lost, { made, as, returns: wal && !wal.trouble ? await deletedAs(id).catch(() => null) : null });
}

/** Edits a page closed since left for a tab that was deleted. */
export async function keepStray(id: string): Promise<void> {
  if (taken.has(id)) return;
  const wal = browserTabWal(id, docClient().writer.sess);
  const entries = ((await wal?.recover()) ?? []).filter(entry => !entry.aside);
  if (!entries.length) return wal?.close();
  const edits = entries.map(({ ops, base }) => ({ ops, base: base ? docFromDisk(base) : null }));
  const names = new Set(entries.map(entry => entry.into));
  // A tab the person came to with these edits is for them to bring back.
  await keep({ id, edits, at: entries.at(-1)!.at, offline: false, rev: 0, wal, shown: false }, names.size === 1 ? entries[0]!.into : undefined);
}

/** Puts what waits for a deleted tab in a tab of its own, from now on. */
export function watchDeletedTabs(): void {
  onLostTab(lost => void keep(lost));
  useDocs.subscribe(({ project }) => {
    for (const { id } of project?.files ?? []) {
      taken.delete(id);
      if (told.delete(id)) toast.close(noteOf(id));
    }
  });
}
