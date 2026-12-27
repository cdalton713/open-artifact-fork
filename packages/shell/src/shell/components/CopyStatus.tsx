/**
 * How this computer works on a published artifact, in the bar beside its title (`ModeMark.tsx`): "Local copy · 3 changes
 * not synced · synced 10 min ago", and Sync beside it. Its menu says what went wrong and what to do, or whose the
 * artifact is; the next step; for the person's own, a local copy or live; the site's page. The times move on by
 * themselves; the state comes from the daemon's events (`copy-actions.ts`).
 */

import { CloudAlert, CloudCheck, CloudDownload, CloudOff, CloudUpload, ExternalLink, GitMerge, LoaderCircle, LogIn, PencilOff, RefreshCw, TriangleAlert } from 'lucide-react';
import type { ReplicaState, ReplicaStatus } from '@openartifactsai/protocol';
import { Button, MenuItem, MenuSeparator, cn } from '@openartifactsai/ui';
import { ago } from '../../lib/format.ts';
import { t } from '../../lib/i18n.ts';
import { copyCount, copyLine, copyNote, copyProblem, liveOnly, shownState } from '../../lib/local-copy.ts';
import { openExternal } from '../bridge.ts';
import { openConflicts, said, signInToCopySite, syncCopy, workOn } from '../copy-actions.ts';
import { useNow } from '../hooks.ts';
import { useShell } from '../store.ts';
import { CopyConflicts } from './CopyConflicts.tsx';
import { ModeHead, ModeMark, Ways } from './ModeMark.tsx';

/** The state's icon; it turns while a sync runs. */
export function StateIcon({ state, className }: { state: ReplicaState; className: string }) {
  if (state === 'syncing') return <LoaderCircle className={cn(className, 'animate-spin motion-reduce:animate-none')} />;
  const Icon = { synced: CloudCheck, changed: CloudUpload, behind: CloudDownload, conflict: TriangleAlert, offline: CloudOff, signed_out: CloudOff, failed: CloudAlert, read_only: PencilOff }[state];
  return <Icon className={className} />;
}

/** The next step for the copy: sync, settle the conflicts, or sign in (`short` on the button); one that runs already cannot be pressed. */
function nextStep(status: ReplicaStatus, running: boolean): { label: string; short: string; icon: typeof RefreshCw; run: () => void } {
  const count = status.conflicts.length;
  if (!running && status.state === 'conflict') return { label: t(count === 1 ? 'localCopySettleOne' : 'localCopySettle', { count }), short: t('localCopySettleShort'), icon: GitMerge, run: openConflicts };
  if (!running && status.state === 'signed_out') return { label: t('localCopySignIn', { site: status.siteName }), short: t('localCopySignInShort'), icon: LogIn, run: signInToCopySite };
  return { label: t('localCopySyncNow'), short: t('localCopySync'), icon: RefreshCw, run: () => void syncCopy() };
}

/** The mark, its menu and the Sync button; nothing for an artifact that is not published. */
export function CopyStatus() {
  const copy = useShell((state) => state.copy);
  const now = useNow();
  const { status } = copy;
  if (!status) return null;
  const site = status.siteName;
  const state = shownState(copy)!;
  const live = status.mode === 'live';
  const running = state === 'syncing';
  const line = copyLine(copy);
  const main = line ? t(line.main.key, line.main.vars) : null;
  const synced = status.syncedAt ? t('localCopySyncedAt', { when: ago(status.syncedAt, now) }) : t('localCopyNeverSynced');
  const time = !line || line.time ? synced : null;
  const problem = copyProblem(status);
  // Live, and its site is away: the daemon can bring no newest version here to switch to.
  const refusal = liveOnly(status) ?? (live && state === 'offline' ? { key: 'localCopySwitchLater' as const, vars: { site } } : null);
  const step = nextStep(status, running);
  const Step = step.icon;
  // Live work syncs by itself; signed out, there is something to do.
  const steps = !live || state === 'signed_out';
  const manual = !problem && !live && status.policy === 'manual' ? ` ${t('localCopyManual')}` : '';
  // The button stands out as the person is needed: least while both sides match, most when only they can go on.
  const needed = state === 'conflict' || state === 'signed_out';
  const quiet = state === 'synced' || state === 'syncing' || state === 'read_only';
  return (
    <div data-shell-copy={state} data-shell-copy-mode={status.mode} className="flex min-w-0 shrink-[4] items-center gap-1 max-sm:shrink-0">
      <ModeMark mode={status.mode} busy={running} main={main} time={time} tone={line?.tone ?? 'quiet'} count={copyCount(status)} problem={problem ? t(problem.key, problem.vars) : undefined}>
        <ModeHead
          line={[main, time].filter(Boolean).join(' · ')}
          note={(problem ? t(problem.key, problem.vars) : said(copyNote(status))) + manual}
          tone={problem ? (status.state === 'failed' ? 'danger' : 'attention') : undefined}
          state={problem ? status.state : undefined}
        />
        {!steps ? null : (
          <MenuItem icon={<Step className="size-3.5" />} disabled={running} onSelect={step.run} data={{ 'data-copy-step': '' }}>
            {running ? t('localCopySyncing') : step.label}
          </MenuItem>
        )}
        <MenuSeparator />
        {/* Somebody else's is worked on live on its page there, which the item under this opens. */}
        {status.owner ? null : (
          <>
            {refusal ? <p className="m-0 px-2 py-1.5 text-xs leading-4 text-fg-muted">{t(refusal.key, refusal.vars)}</p> : <Ways mode={status.mode} site={site} onPick={(mode) => void workOn(mode)} />}
            <MenuSeparator />
          </>
        )}
        <MenuItem icon={<ExternalLink className="size-3.5" />} onSelect={() => openExternal(status.url)} data={{ 'data-copy-open-site': '' }}>
          {t('localCopyOpenSite', { site })}
        </MenuItem>
      </ModeMark>
      {!steps ? null : (
        <Button
          size="md"
          variant={needed ? 'primary' : quiet ? 'ghost' : 'secondary'}
          title={running ? t('localCopySyncing') : step.label}
          aria-disabled={running || undefined}
          data-copy-sync=""
          className={cn('rounded-full max-sm:hidden', running && 'pointer-events-none opacity-45')}
          icon={<Step className="size-3.5" />}
          onClick={() => (running ? undefined : step.run())}
        >
          {step.short}
        </Button>
      )}
      <span role="status" className="sr-only" data-copy-said="">
        {copy.said}
      </span>
      <CopyConflicts />
    </div>
  );
}
