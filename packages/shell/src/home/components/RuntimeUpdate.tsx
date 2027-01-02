/**
 * The local Open Artifacts runtime's version check, update policy and self-update, as a store and its actions: the
 * library page's update panel and version dialog (`@openartifactsai/library-page`, through `library/page.ts`) draw it.
 */

import { create } from 'zustand';
import { isNewer } from '@openartifactsai/library-page/library';
import type { RuntimeStatus, RuntimeUpdatePolicy } from '@openartifactsai/protocol';
import { api, errorText } from '../../lib/api.ts';
import { dismissedAfterStatus, runtimeCheckDue } from '../library/page.ts';

const DISMISSED_KEY = 'open-artifacts.update.dismissed';
const AUTO_POLL_MS = 2_000;
const AUTO_POLL_MAX = 30;
const RESTART_POLL_MS = 400;
const RESTART_TIMEOUT_MS = 20_000;

type Phase = 'idle' | 'running' | 'done' | 'failed';

export interface RuntimeUpdateState {
  status: RuntimeStatus | null;
  checking: boolean;
  restarting: boolean;
  savingPolicy: boolean;
  phase: Phase;
  to: string;
  pending: boolean;
  error: string;
  dismissed: string;
  closedPending: string;
}

function readDismissed(): string {
  try {
    return localStorage.getItem(DISMISSED_KEY) ?? '';
  } catch {
    return '';
  }
}

export const useRuntimeUpdate = create<RuntimeUpdateState>()(() => ({
  status: null,
  checking: false,
  restarting: false,
  savingPolicy: false,
  phase: 'idle',
  to: '',
  pending: false,
  error: '',
  dismissed: readDismissed(),
  closedPending: '',
}));

let autoPollTimer: ReturnType<typeof setTimeout> | undefined;

function stopAutoPoll(): void {
  if (autoPollTimer !== undefined) {
    clearTimeout(autoPollTimer);
    autoPollTimer = undefined;
  }
}

function needsAutoPoll(status: RuntimeStatus | null): boolean {
  if (!status || status.policy.update !== 'auto' || status.pending) return false;
  const available = status.check?.available ?? '';
  const running = status.running ?? '';
  return Boolean(available && (!running || isNewer(available, running)));
}

/** Polls `runtime.status` briefly while `auto` downloads a discovered update in the background so `pending` shows up right away. */
function watchAutoInstall(remaining = AUTO_POLL_MAX, forceOnce = false): void {
  stopAutoPoll();
  const state = useRuntimeUpdate.getState();
  if (!forceOnce && !needsAutoPoll(state.status)) return;
  if (remaining <= 0) return;
  const before = state.status?.running ?? '';
  autoPollTimer = setTimeout(async () => {
    autoPollTimer = undefined;
    try {
      const next = await api.runtimeStatus();
      adoptRuntimeStatus(next, false);
      if (before && next.running && next.running !== before) {
        location.reload();
        return;
      }
      if (needsAutoPoll(next)) watchAutoInstall(remaining - 1);
    } catch {
      // Transient error (for instance while the daemon switches): keep trying a few times.
      watchAutoInstall(remaining - 1, true);
    }
  }, AUTO_POLL_MS);
}

/** Keeps a runtime status answer (from `runtime.status`, `runtime.check`, or `runtime.policy`); an explicit check or a different version unfolds a folded offer. */
export function adoptRuntimeStatus(status: RuntimeStatus, checked = false): void {
  const current = useRuntimeUpdate.getState().dismissed;
  const next = dismissedAfterStatus(current, status, checked);
  if (next !== current && next === '') {
    try {
      localStorage.removeItem(DISMISSED_KEY);
    } catch {
      /* ignore storage errors */
    }
  }
  useRuntimeUpdate.setState({ status, ...(next !== current ? { dismissed: next } : {}) });
  if (needsAutoPoll(status)) watchAutoInstall();
}

/**
 * Loads the daemon's runtime status; triggers a registry check on first entry (`forceCheck: true`) or whenever the last
 * check is missing / older than a day and policy allows it.
 */
export async function loadRuntimeStatus(options?: { forceCheck?: boolean }): Promise<void> {
  try {
    const status = await api.runtimeStatus();
    adoptRuntimeStatus(status, false);
    if (runtimeCheckDue(status, Date.now(), { force: options?.forceCheck })) {
      void checkForRuntimeUpdate({ explicit: false });
    }
  } catch {
    // Older daemon or cloud host without runtime.status: stay quiet.
  }
}

/** Asks the daemon to check npm for a newer `@openartifactsai/cli` release now. */
export async function checkForRuntimeUpdate(options?: { explicit?: boolean }): Promise<void> {
  if (useRuntimeUpdate.getState().checking) return;
  useRuntimeUpdate.setState({ checking: true });
  try {
    const status = await api.runtimeCheck();
    adoptRuntimeStatus(status, options?.explicit === true);
    useRuntimeUpdate.setState({ checking: false });
  } catch (error) {
    const message = errorText(error);
    useRuntimeUpdate.setState({ checking: false, error: message });
    if (options?.explicit) throw error;
  }
}

/** Changes the person's runtime update policy (`auto`, `prompt`, or `bundled`). */
export async function setRuntimePolicy(policy: RuntimeUpdatePolicy): Promise<void> {
  useRuntimeUpdate.setState({ savingPolicy: true });
  try {
    const status = await api.runtimePolicy(policy);
    adoptRuntimeStatus(status, false);
    if (policy === 'auto' && status.policy.update === 'auto' && !status.pending) {
      watchAutoInstall(AUTO_POLL_MAX, true);
    } else if (policy === 'prompt' && !status.check) {
      void checkForRuntimeUpdate({ explicit: false });
    }
  } finally {
    useRuntimeUpdate.setState({ savingPolicy: false });
  }
}

/** Downloads and installs the available runtime into `<home>/runtime/<version>/`. */
export async function startRuntimeUpdate(): Promise<void> {
  const { status, phase } = useRuntimeUpdate.getState();
  if (phase === 'running') return;
  const target = status?.check?.available ?? undefined;
  useRuntimeUpdate.setState({ phase: 'running', error: '', closedPending: '' });
  try {
    const result = await api.runtimeUpdate(target);
    const nextStatus = await api.runtimeStatus().catch(() => useRuntimeUpdate.getState().status);
    useRuntimeUpdate.setState({
      status: nextStatus,
      phase: 'done',
      to: result.installed ?? target ?? nextStatus?.running ?? '',
      pending: result.pending,
      error: '',
    });
  } catch (error) {
    useRuntimeUpdate.setState({ phase: 'failed', error: errorText(error) });
  }
}

/** Switches the running daemon to the pending newer runtime immediately and reloads once it answers. */
export async function restartRuntime(): Promise<void> {
  const { restarting, status } = useRuntimeUpdate.getState();
  if (restarting) return;
  stopAutoPoll();
  const before = status?.running ?? '';
  useRuntimeUpdate.setState({ restarting: true, error: '' });
  try {
    const result = await api.runtimeRestart();
    if (!result.restarting) {
      const next = await api.runtimeStatus().catch(() => useRuntimeUpdate.getState().status);
      if (next) adoptRuntimeStatus(next, false);
      useRuntimeUpdate.setState({ restarting: false });
      return;
    }
    const deadline = Date.now() + RESTART_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, RESTART_POLL_MS));
      try {
        const next = await api.runtimeStatus();
        if (next.running && (next.running === result.to || (before && next.running !== before))) {
          location.reload();
          return;
        }
      } catch {
        // The old daemon closed while the new one is starting.
      }
    }
    throw new Error('The service took too long to come back; reload the page in a moment.');
  } catch (error) {
    useRuntimeUpdate.setState({ restarting: false, error: errorText(error) });
    throw error;
  }
}

/** Folds the update banner to one subtle line until a newer version is published. */
export function laterRuntimeUpdate(): void {
  const version = useRuntimeUpdate.getState().status?.check?.available ?? '';
  if (!version) return;
  try {
    localStorage.setItem(DISMISSED_KEY, version);
  } catch {
    /* ignore storage errors */
  }
  useRuntimeUpdate.setState({ dismissed: version });
}

/** Unfolds a banner previously folded with Later. */
export function reopenRuntimeUpdate(): void {
  try {
    localStorage.removeItem(DISMISSED_KEY);
  } catch {
    /* ignore storage errors */
  }
  useRuntimeUpdate.setState({ dismissed: '' });
}

/** Closes a completed or failed update banner. */
export function closeRuntimeUpdate(): void {
  const state = useRuntimeUpdate.getState();
  const pendingVersion = state.status?.pending ?? (state.pending ? state.to : '');
  useRuntimeUpdate.setState({ phase: 'idle', error: '', ...(pendingVersion ? { closedPending: pendingVersion } : {}) });
}
