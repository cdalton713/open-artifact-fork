/** Restoring from version history: what holds it back, the toast that says how it went, and its Undo. */

import { toast } from '@openartifactsai/ui';
import { useStyleEditor } from '../design/style.ts';
import { useEditFlow } from '../drafts/edit-flow.ts';
import { useDraftFlow } from '../drafts/flow.ts';
import { seeShared, useSharedDraft } from '../drafts/shared-flow.ts';
import { UNDO_TOAST_LABEL } from '../drafts/words.ts';
import { CHANGED_SINCE_MESSAGE, IS_NOW_MESSAGE, RESTORE_FAILED_MESSAGE, restoredVersionMessage } from './describe.ts';
import { historyCapability, openVersion, restoreVersionNow, useVersionHistory } from './store.ts';

const PROBLEM_MS = 10_000;

/**
 * Restoring waits while something else holds the page: hand edits, unsaved style changes, a draft being saved, or
 * the agent's turn on the draft held here.
 */
export function useRestoreHeld(): boolean {
  const editing = useEditFlow((state) => state.phase !== 'off');
  const styling = useStyleEditor((state) => state.pending !== null);
  const saving = useDraftFlow((state) => state.saving);
  const waiting = useDraftFlow((state) => state.view.waiting);
  const publishing = useSharedDraft((state) => state.publishing !== null);
  return editing || styling || saving || waiting || publishing;
}

function problem(title: string): void {
  toast.add({ title, type: 'error', timeout: PROBLEM_MS });
}

/** Goes back to `before`, unless something newer than the restore (`made`) has arrived. */
async function undoRestore(made: number, before: number): Promise<void> {
  const history = historyCapability();
  if (history === null) return;
  try {
    const listing = await history.list();
    if (listing.versions[0]?.n !== made) return problem(CHANGED_SINCE_MESSAGE);
  } catch {
    return problem(RESTORE_FAILED_MESSAGE);
  }
  const outcome = await restoreVersionNow(before);
  if (outcome.problem !== null) problem(outcome.problem);
}

/** Restores version `n`, leaves its preview and says so, with Undo when the restore is now the newest version. */
export async function restoreAndTell(n: number): Promise<void> {
  const { versions } = useVersionHistory.getState();
  const version = versions?.find((item) => item.n === n);
  const before = versions?.[0]?.n;
  if (version === undefined) return;
  seeShared(false);
  const outcome = await restoreVersionNow(n);
  if (outcome.problem !== null) return problem(outcome.problem);
  openVersion(null);
  const made = outcome.version;
  if (made === null) return void toast.add({ title: IS_NOW_MESSAGE });
  toast.add({
    title: restoredVersionMessage(Date.parse(version.at)),
    ...(before === undefined ? {} : { actionProps: { children: UNDO_TOAST_LABEL, onClick: () => void undoRestore(made, before) } }),
  });
}
