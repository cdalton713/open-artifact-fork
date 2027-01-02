/**
 * The AI mark's, its notice's and the AI models panel's calls to the daemon: this artifact's usage, its permissions
 * and the sources, and the person's changes to them (stop allowing, not this page, another source).
 */

import type { GrantsRevokeRequest, MediaArtifactRequest, SampleUsedEvent } from '@openartifactsai/protocol';
import { api, errorText } from '../lib/api.ts';
import { daemonServed, models as modelRoutes, modelsServed } from '../lib/models-backend.ts';
import { t } from '../lib/i18n.ts';
import { notThisPageOf } from '../lib/usage.ts';
import { useShell } from './store.ts';
import { noticeAfter, type NoticeStep } from './usage.ts';

/**
 * Whether this Shell can ask about models: a local Shell (the daemon's; not a type server's, not a cloud host's), or a
 * site's whose `sample` the viewer's key answers (this browser's, `lib/models-backend.ts`).
 */
function local(): boolean {
  return modelsServed(useShell.getState().boot);
}

/** Reads this artifact's usage (`usage.summary?id=`); a failure leaves what was there (the mark keeps its numbers). */
export async function loadUsage(): Promise<void> {
  const boot = useShell.getState().boot;
  if (!boot || !local()) return;
  try {
    const { artifacts } = await modelRoutes.usageSummary(boot.id);
    const summary = artifacts.find((a) => a.artifactId === boot.id) ?? null;
    useShell.getState().setUsage(summary);
    // The mark names the source by its label, not its ref.
    if (summary && summary.total.calls > 0 && !useShell.getState().usageModels) void loadUsageModels();
  } catch {
    /* an older daemon, or none: no mark */
  }
}

/** Reads the sources (`models.list`), for their names. */
export async function loadUsageModels(): Promise<void> {
  if (!local()) return;
  try {
    useShell.getState().setUsageModels(await modelRoutes.modelsList());
  } catch {
    /* names fall back to what the refs say */
  }
}

/** Reads everything the AI models panel shows. Resolves an error to show, or `''`. */
export async function loadUsagePanel(): Promise<string> {
  const boot = useShell.getState().boot;
  if (!boot || !local()) return '';
  const [usage, grants, models] = await Promise.allSettled([modelRoutes.usageSummary(boot.id), modelRoutes.grantsList(boot.id), modelRoutes.modelsList(), loadUsageMedia()]);
  const store = useShell.getState();
  if (usage.status === 'fulfilled') store.setUsage(usage.value.artifacts.find((a) => a.artifactId === boot.id) ?? null);
  if (grants.status === 'fulfilled') store.setUsageGrants(grants.value);
  if (models.status === 'fulfilled') store.setUsageModels(models.value);
  const failed = [usage, grants, models].find((r) => r.status === 'rejected');
  return failed ? t('usageCouldNotLoad', { error: errorText(failed.reason) }) : '';
}

/**
 * Reads the media sources (`media.list`) for the panel's media rows: the daemon's alone (a site has no media sources).
 * A daemon without them (an older one) leaves the rows out, and says nothing.
 */
async function loadUsageMedia(): Promise<void> {
  if (!daemonServed(useShell.getState().boot)) return;
  try {
    useShell.getState().setUsageMedia(await api.mediaList());
  } catch {
    useShell.getState().setUsageMedia(null);
  }
}

/** A change to this artifact's media (`media.artifact`: a kind's source, or forgetting a permission), then the panel read again. */
export async function changeMedia(request: MediaArtifactRequest): Promise<string> {
  try {
    await api.mediaArtifact(request);
  } catch (error) {
    return t('usageCouldNotChange', { error: errorText(error) });
  }
  await loadUsagePanel();
  return '';
}

let refresh: ReturnType<typeof setTimeout> | null = null;

/** A `sample/used` came: the store keeps it (and opens the notice); a call of this artifact that ended reads its usage again. */
export function onSampleUsed(event: SampleUsedEvent): void {
  const store = useShell.getState();
  store.setSampleUsed(event);
  if (event.artifactId !== store.boot?.id) return;
  if (!store.usageModels) void loadUsageModels();
  if (event.phase === 'end') refreshUsage(event.artifactId);
}

/** A burst of model or media calls reads the current artifact's totals once. */
export function refreshUsage(artifactId: string): void {
  if (artifactId !== useShell.getState().boot?.id) return;
  if (refresh) clearTimeout(refresh);
  refresh = setTimeout(() => {
    refresh = null;
    const store = useShell.getState();
    if (artifactId !== store.boot?.id) return;
    if (store.usagePanelOpen) void loadUsagePanel();
    else void loadUsage();
  }, 400);
}

/** A change to this artifact's permission (`grants.revoke`), then the panel read again. Resolves an error, or `''`. */
export async function changeGrant(request: GrantsRevokeRequest): Promise<string> {
  try {
    await modelRoutes.grantsRevoke(request);
  } catch (error) {
    return t('usageCouldNotChange', { error: errorText(error) });
  }
  await loadUsagePanel();
  return '';
}

/** A step of the notice; "Not this page" sends the refusal and says in place how it went. */
export async function noticeStep(step: NoticeStep): Promise<void> {
  const store = useShell.getState();
  const notice = store.usageNotice;
  if (step.kind === 'manage') {
    store.setUsageNotice(noticeAfter(notice, step));
    store.setUsagePanelOpen(true);
    return;
  }
  if (step.kind !== 'deny' || !notice) {
    store.setUsageNotice(noticeAfter(notice, step));
    return;
  }
  if (notice.state === 'busy' || notice.state === 'denied') return;
  store.setUsageNotice(noticeAfter(notice, step));
  try {
    await modelRoutes.grantsRevoke(notThisPageOf(notice.artifactId));
    useShell.getState().setUsageNotice(noticeAfter(useShell.getState().usageNotice, { kind: 'denied' }));
    if (useShell.getState().usagePanelOpen) void loadUsagePanel();
  } catch (error) {
    useShell.getState().setUsageNotice(noticeAfter(useShell.getState().usageNotice, { kind: 'failed', error: t('usageCouldNotChange', { error: errorText(error) }) }));
  }
}
