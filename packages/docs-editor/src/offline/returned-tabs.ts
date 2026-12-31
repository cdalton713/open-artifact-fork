/** Tells the person that a tab they deleted is back, and whose offline edits brought it. */
import { toast } from '@openartifactsai/ui';
import { uiText } from '@openartifactsai/ui/language';
import { docClient } from '../app/doc-client.ts';
import { showTab } from '../app/start.ts';
import { getDocs, useDocs } from '../app/store.ts';
import { readDeletedTabs } from '../tabs/DeletedTabsDialog.tsx';
import { withSubtabs } from '../tabs/deleted.ts';
import { returnedWords } from './left-tab.ts';
import { type DeletionScope, noteDeletion, ownDeletions } from './own-deletions.ts';

function browserStore(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function scope(): DeletionScope | null {
  const { me, project, writable } = getDocs();
  return me && project && writable ? { me: me.id, doc: project.id } : null;
}

const files = () => getDocs().project?.files ?? [];

/** Tabs are gone from the doc: which of them the person deleted. */
async function noteGone(ids: readonly string[]): Promise<void> {
  const at = scope();
  if (!at) return;
  const deleted = withSubtabs(await readDeletedTabs().catch(() => []));
  for (const { id, by } of deleted) if (ids.includes(id)) noteDeletion(browserStore(), at, id, by?.id === at.me);
  await tellReturned();
}

/** Who brought a tab back for the edits they had made in it offline. */
async function broughtBackBy(id: string): Promise<{ id: string; name: string } | null> {
  const { value } = await docClient().call({ member: { verb: 'read', object: 'project', payload: { kind: 'restored', id } } });
  return (value as { restored?: { by: { id: string; name: string } } | null } | undefined)?.restored?.by ?? null;
}

async function tellReturned(): Promise<void> {
  const at = scope();
  if (!at) return;
  const mine = () => ownDeletions(browserStore(), at);
  for (const id of mine()) {
    if (!files().some(file => file.id === id)) continue;
    const by = await broughtBackBy(id).catch(() => undefined);
    // Out of sight it waits; another look, or another window, may have told it meanwhile.
    if (by === undefined || (by && by.id !== at.me && document.hidden) || !mine().includes(id)) continue;
    noteDeletion(browserStore(), at, id, false);
    const tab = files().find(file => file.id === id);
    if (!by || by.id === at.me || !tab) continue;
    toast.add({
      id: `returned-${id}`,
      type: 'info',
      title: returnedWords(tab.name || uiText('Untitled'), by.name),
      timeout: 0,
      actionProps: { children: uiText('Show'), onClick: () => showTab(id) },
    });
  }
}

export function watchReturnedTabs(): void {
  let listed = files().map(({ id }) => id);
  const look = () => void tellReturned();
  useDocs.subscribe(({ project, writable }, before) => {
    if (project === before.project && writable === before.writable) return;
    const now = files().map(({ id }) => id);
    const gone = listed.filter(id => !now.includes(id));
    const more = now.some(id => !listed.includes(id));
    listed = now;
    if (gone.length) void noteGone(gone);
    else if (more || writable !== before.writable) look();
  });
  document.addEventListener('visibilitychange', look);
  look();
}
