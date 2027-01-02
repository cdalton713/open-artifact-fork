/**
 * This computer's copy of a published artifact, on its page: nothing of it shows in the bar, where the menu under the
 * title says how it stands (`WorkMode.tsx`). Here are what a screen reader hears as a sync ends, the list of what both
 * sides changed, and one message when the copy waits for the person ({@link useTrouble}), as nothing else would say it.
 */

import { CloudAlert, CloudCheck, CloudDownload, CloudOff, CloudUpload, GitMerge, LoaderCircle, LogIn, PencilOff, RefreshCw, TriangleAlert } from 'lucide-react';
import type { ReplicaState, ReplicaStatus } from '@openartifactsai/protocol';
import { cn, toast } from '@openartifactsai/ui';
import { useEffect, useRef } from 'react';
import { t } from '../../lib/i18n.ts';
import { copyLine, copyProblem, copyTrouble, shownState } from '../../lib/local-copy.ts';
import { openConflicts, signInToCopySite, syncCopy } from '../copy-actions.ts';
import { useShell } from '../store.ts';
import { CopyConflicts } from './CopyConflicts.tsx';

/** The state's icon; it turns while a sync runs. */
export function StateIcon({ state, className }: { state: ReplicaState; className: string }) {
  if (state === 'syncing') return <LoaderCircle className={cn(className, 'animate-spin motion-reduce:animate-none')} />;
  const Icon = { synced: CloudCheck, changed: CloudUpload, behind: CloudDownload, conflict: TriangleAlert, offline: CloudOff, signed_out: CloudOff, failed: CloudAlert, read_only: PencilOff }[state];
  return <Icon className={className} />;
}

/** The next step for the copy: sync, settle the conflicts, or sign in (`short` on a button). */
export function nextStep(status: ReplicaStatus, running: boolean): { kind: 'sync' | 'settle' | 'sign-in'; label: string; short: string; icon: typeof RefreshCw; run: () => void } {
  const count = status.conflicts.length;
  if (!running && status.state === 'conflict') return { kind: 'settle', label: t(count === 1 ? 'localCopySettleOne' : 'localCopySettle', { count }), short: t('localCopySettleShort'), icon: GitMerge, run: openConflicts };
  if (!running && status.state === 'signed_out') return { kind: 'sign-in', label: t('localCopySignIn', { site: status.siteName }), short: t('localCopySignInShort'), icon: LogIn, run: signInToCopySite };
  return { kind: 'sync', label: t('localCopySyncNow'), short: t('localCopySync'), icon: RefreshCw, run: () => void syncCopy() };
}

/**
 * Says once that the copy waits for the person, with the step to take: conflicts to settle, a sign-in, or a sync that
 * failed. It stays until it is closed or no longer true, and comes again only after the copy was well in between.
 */
function useTrouble(status: ReplicaStatus | null, state: ReplicaState | null): void {
  const told = useRef<{ trouble: ReplicaState; toast: string } | null>(null);
  useEffect(() => {
    // What was true before a sync is until it ends.
    if (state === 'syncing') return;
    const trouble = status && copyTrouble(status);
    if (told.current && told.current.trouble !== trouble) {
      toast.close(told.current.toast);
      told.current = null;
    }
    if (!status || !trouble || told.current) return;
    const step = nextStep(status, false);
    const line = copyLine({ status, running: null });
    const problem = copyProblem(status);
    told.current = {
      trouble,
      toast: toast.add({
        type: 'warning',
        timeout: 0,
        title: [t('localCopyName'), line ? t(line.main.key, line.main.vars) : null].filter(Boolean).join(' · '),
        ...(problem ? { description: t(problem.key, problem.vars) } : {}),
        actionProps: { children: step.short, onClick: step.run },
      }),
    };
  }, [status, state]);
}

export function CopyStatus() {
  const copy = useShell((state) => state.copy);
  const state = shownState(copy);
  useTrouble(copy.status, state);
  if (!copy.status || !state) return null;
  return (
    <>
      <span role="status" className="sr-only" data-shell-copy={state} data-shell-copy-mode={copy.status.mode}>
        {copy.said}
      </span>
      <CopyConflicts />
    </>
  );
}
