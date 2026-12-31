/** What the tab list does: each sends its call, then shows the tab it made or lands on, or says what went wrong. */
import type { DiskDoc } from '@openartifactsai/docs-core';
import { announce } from '@openartifactsai/editor-kit';
import type { DocFile, DocMember } from '@openartifactsai/runtime/doc-api';
import { toast } from '@openartifactsai/ui';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { CallDenied, docClient } from '../app/doc-client.ts';
import { session } from '../app/session.ts';
import { linkNotCopied, writeText } from '../selbar/copy-link.ts';
import { docLinkBase } from '../selbar/navigate.ts';
import { showTab } from '../app/start.ts';
import { returnToKeptScroll } from '../app/tab-scroll.ts';
import { getDocs, orderedTabs, useDocs } from '../app/store.ts';
import { heldOffline } from '../offline/held.ts';
import { closeCommentList } from '../comments/list-view.ts';
import { deleteMembers, duplicateMembers, mintedTab, moveMember, newTabMembers, renameMember } from './members.ts';
import { expandRow, getTabsUi, setTabsUi } from './state.ts';
import { type DropZone, type MoveStep, type TabMove, deletePlan, dropMove, leavesNoTab, movePatch, positionOf, stepMove, tabTree } from './tree.ts';

export const LAST_TAB_WORDS = uiText('A document needs at least one tab');

const files = (): DocFile[] => getDocs().project?.files ?? [];

function wordsOf(error: unknown, fallback: string): string {
  if (error instanceof CallDenied) {
    if (error.reason === 'last_tab') return LAST_TAB_WORDS;
    if (error.reason === 'not_your_session') return uiText('Your access to this document ended.');
    if (error.reason === 'absent') return uiText('That tab has since been deleted.');
  }
  return error instanceof Error && error.message ? error.message : fallback;
}

/** Runs one tab write at a time; a failure is shown under the list and as a toast. */
async function write<T>(fallback: string, run: () => Promise<T>): Promise<T | null> {
  if (getTabsUi().busy || heldOffline()) return null;
  setTabsUi({ busy: true, error: null });
  try {
    return await run();
  } catch (error) {
    const words = wordsOf(error, fallback);
    setTabsUi({ error: words });
    toast.add({ title: words, type: 'error' });
    return null;
  } finally {
    setTabsUi({ busy: false });
  }
}

const send = (members: DocMember[]) => docClient().call(members.length === 1 ? { member: members[0]! } : { batch: members });

/** A new tab at the end (or the last subtab of `parent`); it opens, and its name is ready to type over. */
export async function createTab(parent?: string, rename = true): Promise<string | null> {
  return write(uiText('Couldn’t add the tab.'), async () => {
    const before = files();
    const made = newTabMembers(before, parent);
    const id = mintedTab(await send(made.members));
    if (!id) throw new Error(uiText('Could not create the tab — the server accepted it but named no id. Reload and try again.'));
    if (before.length === 1) setTabsUi({ secondTab: id });
    if (parent) expandRow(parent);
    showTab(id);
    if (rename) setTabsUi({ renaming: { id, draft: made.name } });
    return id;
  });
}

/** How long a new name may show before the doc lists it. */
const LISTING_WAIT_MS = 5000;

/** Shows a tab's new name until the doc lists it; answers how to put the listed one back. */
function showNewName(id: string, name: string): () => void {
  setTabsUi(state => ({ newNames: { ...state.newNames, [id]: name } }));
  const done = () => {
    stop();
    clearTimeout(timer);
    if (getTabsUi().newNames[id] !== name) return;
    const { [id]: _listed, ...rest } = getTabsUi().newNames;
    setTabsUi({ newNames: rest });
  };
  const stop = useDocs.subscribe(() => {
    if (files().find(file => file.id === id)?.name === name) done();
  });
  const timer = setTimeout(done, LISTING_WAIT_MS);
  return done;
}

export async function renameTab(id: string, name: string): Promise<void> {
  const file = files().find(item => item.id === id);
  const trimmed = name.trim();
  if (!file || !trimmed || trimmed === (getTabsUi().newNames[id] ?? file.name)) return;
  const undo = showNewName(id, trimmed);
  if (!(await write(uiText('Couldn’t rename the tab.'), () => send([renameMember(id, trimmed)])))) undo();
}

/** A copy of the tab right after it, which opens. */
export async function duplicateTab(id: string): Promise<void> {
  await write(uiText('Couldn’t duplicate the tab.'), async () => {
    await docClient().settled();
    const read = await session().doc.read(id);
    const before = files();
    const made = duplicateMembers(before, id, read.doc as unknown as DiskDoc);
    if (!made) throw new Error(uiText('This tab no longer exists.'));
    const answer = await send(made.members);
    const copy = mintedTab(answer);
    if (copy) {
      if (Array.isArray(answer.acks) && answer.acks.some(ack => ack?.linkedDrawings))
        toast.add({ title: uiText('Some charts are still linked. Editing them changes the originals.'), type: 'warning' });
      if (before.length === 1) setTabsUi({ secondTab: copy });
      showTab(copy);
    }
  });
}

/** Deletes a tab (and its subtabs, unless they are kept); when the open tab goes, the first one left opens. */
export async function deleteTab(id: string, keepSubtabs: boolean): Promise<void> {
  const before = files();
  const plan = deletePlan(before, id, keepSubtabs);
  if (!plan.deleteIds.length) return;
  if (leavesNoTab(before, plan)) {
    setTabsUi({ error: LAST_TAB_WORDS });
    return;
  }
  await write(uiText('Couldn’t delete the tab.'), async () => {
    await send(deleteMembers(plan));
    const active = getDocs().activeTab;
    if (active && plan.deleteIds.includes(active)) {
      const next = tabTree(files().filter(file => !plan.deleteIds.includes(file.id)))[0];
      if (next) showTab(next.id);
    }
  });
}

type Moved = (pos: number, size: number) => string;

const movedUp: Moved = (pos, size) => uiFormat`Moved up, ${pos} of ${size}`;
const movedDown: Moved = (pos, size) => uiFormat`Moved down, ${pos} of ${size}`;

const MOVED_WORDS: Record<MoveStep, { top: Moved; nested: Moved }> = {
  up: { top: movedUp, nested: movedUp },
  down: { top: movedDown, nested: movedDown },
  into: { top: (pos, size) => uiFormat`Moved in one level, tab ${pos} of ${size}`, nested: (pos, size) => uiFormat`Moved in one level, subtab ${pos} of ${size}` },
  out: { top: (pos, size) => uiFormat`Moved out one level, tab ${pos} of ${size}`, nested: (pos, size) => uiFormat`Moved out one level, subtab ${pos} of ${size}` },
};

async function moveTo(id: string, move: TabMove): Promise<boolean> {
  const patch = movePatch(files(), id, move);
  if (!patch) return false;
  const done = await write(uiText('Couldn’t move the tab.'), () => send([moveMember(patch)]));
  if (done === null) return false;
  if (move.parent) expandRow(move.parent);
  return true;
}

/** One step from the tab's menu: up, down, into the tab above, or out a level. */
export async function stepTab(id: string, step: MoveStep): Promise<void> {
  const move = stepMove(tabTree(files()), id, step);
  if (!move || !(await moveTo(id, move))) return;
  const place = positionOf(tabTree(files()), id);
  if (place) {
    announce(MOVED_WORDS[step][place.parentId === undefined ? 'top' : 'nested'](place.pos, place.size));
  }
}

/** A tab dragged onto another: before it, after it, or into it. */
export async function dropTab(id: string, targetId: string, zone: DropZone): Promise<void> {
  if (id === targetId) return;
  const move = dropMove(tabTree(files()), targetId, zone);
  if (move) await moveTo(id, move);
}

/** A tab dragged to the end of the list: last at the top level. */
export async function dropTabAtEnd(id: string): Promise<void> {
  await moveTo(id, { parent: undefined, beforeId: undefined });
}

/** This page's address, opening on tab `id`. */
export function tabLink(id: string): string {
  const url = docLinkBase();
  url.searchParams.delete('tab');
  url.hash = id;
  return url.toString();
}

export async function copyTabLink(id: string): Promise<void> {
  try {
    await writeText(tabLink(id));
    toast.add({ title: uiText('Link copied'), type: 'success' });
  } catch (error) {
    toast.add({ title: linkNotCopied(error), description: tabLink(id), type: 'error' });
  }
}

/** Shows a tab from the list; the open tab clicked again keeps its place. Another tab closes the comments list. */
export function openTab(id: string): void {
  setTabsUi({ error: null });
  const other = id !== getDocs().activeTab;
  if (!showTab(id) || !other) return;
  closeCommentList();
  returnToKeptScroll(id);
}

/** Moves to the next (`1`) or previous (`-1`) tab in list order, wrapping around. */
export function stepOpenTab(delta: 1 | -1): boolean {
  const ordered = orderedTabs(files());
  if (ordered.length < 2) return false;
  const active = getDocs().activeTab;
  const at = ordered.findIndex(tab => tab.id === active);
  const next = ordered[(at < 0 ? 0 : at + delta + ordered.length) % ordered.length];
  if (!next || next.id === active) return false;
  openTab(next.id);
  if (getDocs().activeTab === next.id) announce(next.name);
  return true;
}
