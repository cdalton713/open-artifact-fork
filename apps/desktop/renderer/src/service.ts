import type { PageUpdates, UpdateState, UpdateWord } from '@openartifactsai/library-page';
import type { RuntimeResults, ServiceResults } from '../../src/contracts.ts';
import { hasAppUpdate, newestStaged, type AppUpdateView } from '../../src/app-update.ts';
import type { RuntimeView } from '../../src/runtime.ts';
import type { ServiceView } from '../../src/service.ts';
import type { Reply } from '../../src/types.ts';
import type { Translate } from './words.ts';
// The service (the daemon) and the runtime's updates, as the main process sends them: display data only (never the
// daemon's token). `useService()` and `useRuntime()` keep them current; `runtimeUpdates()` is the shared page's
// `PageUpdates` over them (the offer at the top of the library).
import { useEffect, useState } from 'react';

const bridge = () => window.desktop;

/** A bridge answer's value, or a throw with its words. */
export async function unwrap<T>(answer: Promise<Reply<T>>): Promise<T> {
  const out = await answer;
  if (!out || out.ok !== true) throw new Error(out?.error || 'no answer');
  return out.value;
}

export const serviceDo = <K extends keyof ServiceResults>(act: K, arg?: string) => unwrap(bridge().service.do(act, arg));
export const runtimeDo = <K extends keyof RuntimeResults>(act: K, arg?: boolean | 'auto' | 'prompt' | 'bundled') => unwrap(bridge().runtime.do(act, arg));

/** The service view, kept current. */
export function useService() {
  const [view, setView] = useState<ServiceView | null>(null);
  useEffect(() => {
    let live = true;
    const stop = bridge().service.onChange((next) => live && setView(next));
    void bridge()
      .service.get(false)
      .then((next) => live && setView((was) => was ?? next));
    return () => {
      live = false;
      stop();
    };
  }, []);
  return view;
}

/** The runtime view, kept current (read again when asked: `refresh`). */
export function useRuntime() {
  const [view, setView] = useState<RuntimeView | null>(null);
  useEffect(() => {
    let live = true;
    const stop = bridge().runtime.onChange((next) => live && setView(next));
    void bridge()
      .runtime.get(false)
      .then((next) => live && setView((was) => was ?? next));
    return () => {
      live = false;
      stop();
    };
  }, []);
  return view;
}

/** "A, B and C" in the language's way. */
export function listOf(t: Translate, names: readonly string[]) {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(t('service.list'))}${t('service.and')}${names[names.length - 1]}`;
}

/** How long the daemon has run, from its `startedAt`. */
export function uptime(t: Translate, startedAt: string | null | undefined, now = Date.now()) {
  const at = Date.parse(startedAt ?? '');
  if (!Number.isFinite(at)) return '';
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return t('service.uptime.now');
  if (minutes < 60) return t('service.uptime.minutes', { count: String(minutes) });
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return t('service.uptime.hours', { count: String(hours) });
  return t('service.uptime.days', { count: String(Math.floor(hours / 24)) });
}

/** A check's time, in the language's way. */
export function timeOf(t: Translate, at: string) {
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return at ?? '';
  try {
    return when.toLocaleString(t('time.locale'), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return when.toISOString();
  }
}

/**
 * The runtime's line: the update state in words (one sentence), for the service panel and Settings. `withApp`: the app
 * updates itself here and the runtime is a part of that, so the runtime's own checks are not told.
 */
export function runtimeLine(t: Translate, rt: RuntimeView | null, withApp = false) {
  if (!rt) return '';
  // Not connected: what was read before may no longer be true (another daemon may run, with other settings).
  if (rt.unreadable === 'offline') return t('runtime.offline');
  if (rt.unreadable === 'unsupported') return t('runtime.unsupported');
  const parts: string[] = [];
  const policy = rt.policy;
  if (rt.pending) parts.push(t('runtime.pending', { version: rt.pending }));
  if (withApp) parts.push(t('runtime.withApp'));
  else if (policy?.update === 'off') parts.push(t('runtime.off.machine'));
  else if (policy?.update === 'bundled') parts.push(t(policy.source === 'settings' ? 'runtime.off.bundled.settings' : 'runtime.off.bundled.adapter'));
  else if (rt.busy === 'checking') parts.push(t('runtime.checking'));
  else if (!rt.check) parts.push(t('runtime.never'));
  else if (rt.check.error) parts.push(t('runtime.checkFailed', { time: timeOf(t, rt.check.at), error: rt.check.error }));
  else if (rt.needsDesktop) parts.push(t('runtime.needsDesktop', { version: rt.check.available ?? '', desktop: rt.needsDesktop }));
  else if (rt.available) parts.push(`${t('runtime.available', { version: rt.available })} · ${t('runtime.checkedAt', { time: timeOf(t, rt.check.at) })}`);
  else if (!rt.pending) parts.push(t('runtime.upToDate', { time: timeOf(t, rt.check.at) }));
  if (rt.pin) parts.push(t('runtime.pin', { pin: rt.pin }));
  return parts.join(' · ');
}

/** The runtime's version as shown: the one running, marked when it is the one the app carries. */
export function runtimeVersion(t: Translate, rt: RuntimeView | null) {
  const version = rt?.running ?? rt?.carried ?? '';
  return `${t('runtime.version', { version })}${version && version === rt?.carried ? t('runtime.carriedNote') : ''}`;
}

/** The offer's words that name the runtime, as this app's own update says them. */
const OWN_WORDS: Partial<Record<UpdateWord, string>> = { available: 'appUpdate.notice.available', 'update.one': 'appUpdate.one' };

/** Where this app's own update stands, for the shared page (`quiet`: a dot on the version and the changelog's controls). */
export function appUpdateState(view: AppUpdateView | null): UpdateState {
  if (!view) return NO_STATE;
  // Also while it is checked whether a newer one came out.
  const ready = newestStaged(view) && !view.quiet && ['ready', 'checking'].includes(view.phase);
  const offered = hasAppUpdate(view) && !!view.release && !ready;
  const downloadError = view.phase === 'error' && !!view.release;
  const checkError = view.phase === 'error' && !view.release ? view.error : null;
  const mode = view.autoCheck ? (view.autoDownload ? 'auto' : 'prompt') : 'bundled';
  return {
    ...NO_STATE,
    updates: offered ? [{ name: 'Open Artifacts', version: view.current, latest: view.release!.version }] : [],
    phase: view.phase === 'downloading' ? 'running' : downloadError ? 'failed' : ready ? 'done' : 'idle',
    to: view.release?.version ?? '',
    restart: ready,
    failure: downloadError && view.error ? { plugin: 'Open Artifacts', message: view.error, left: 'kept' } : null,
    checking: view.phase === 'checking',
    checkedAt: view.checkedAt,
    checkError,
    pending: ready ? view.release!.version : null,
    restarting: view.phase === 'installing',
    policy: view.unavailable === 'platform' ? null : { mode, editable: true },
    canCheck: !view.unavailable && !['checking', 'downloading', 'installing'].includes(view.phase),
  };
}

/** The shared page's `PageUpdates` over this app's own updates: the sidebar's button and its window are the offer. */
export function appUpdates({ get, subscribe, t, open }: { get(): AppUpdateView | null; subscribe(listener: () => void): () => void; t: Translate; open(): void }): PageUpdates {
  let state = NO_STATE;
  return {
    quiet: true,
    getSnapshot() {
      const next = appUpdateState(get());
      state = JSON.stringify(next) === JSON.stringify(state) ? state : next;
      return state;
    },
    subscribe,
    start: open,
    later() {},
    close() {},
    reopen() {},
    check: async () => {
      await unwrap(bridge().updates.do('check'));
    },
    restart: async () => {
      await unwrap(bridge().updates.do('install'));
    },
    setPolicy: async (mode) => {
      const current = get();
      const autoCheck = mode !== 'bundled';
      const autoDownload = mode === 'auto';
      if (!current || current.autoDownload !== autoDownload) await unwrap(bridge().updates.do('auto-download', autoDownload));
      if (!current || current.autoCheck !== autoCheck) await unwrap(bridge().updates.do('checking', autoCheck));
    },
    t: (key, params) => t(OWN_WORDS[key] ?? `upd.${key}`, params),
  };
}

const NO_STATE: UpdateState = Object.freeze({ updates: [], phase: 'idle', to: '', restart: false, failure: null, dismissed: '' });

/** Where the offer stands, for the shared page's update panel and version dialog. */
export function updateState(rt: RuntimeView | null): UpdateState {
  if (!rt || !rt.policy) return NO_STATE;
  const offer = rt.available && rt.running ? [{ name: 'Open Artifacts runtime', version: rt.running, latest: rt.available }] : [];
  const rawMode = rt.policy.update;
  const policyMode: 'auto' | 'prompt' | 'bundled' | 'off' =
    rawMode === 'auto' || rawMode === 'prompt' || rawMode === 'bundled' || rawMode === 'off' ? rawMode : 'prompt';
  const rawSource = rt.policy.source;
  const policySource: 'machine' | 'settings' | 'adapter' | 'default' | undefined =
    rawSource === 'machine' || rawSource === 'settings' || rawSource === 'adapter' || rawSource === 'default' ? rawSource : undefined;
  const meta = {
    checking: rt.busy === 'checking',
    checkedAt: rt.check?.at ?? null,
    checkError: rt.check?.error ?? null,
    pending: rt.pending,
    policy: {
      mode: policyMode,
      ...(policySource ? { source: policySource } : {}),
      editable: policySource !== 'machine' && !(policySource === 'adapter' && policyMode === 'bundled'),
      saving: rt.busy === 'policy',
    },
    canCheck: rt.canCheck,
  };
  if (rt.busy === 'updating') return { ...NO_STATE, ...meta, updates: offer, phase: 'running', to: rt.available ?? '' };
  if (rt.failure?.act === 'updating')
    return { ...NO_STATE, ...meta, updates: rt.canUpdate ? offer : [], phase: 'failed', failure: { plugin: 'runtime', message: rt.failure.message, left: 'kept' } };
  if (rt.pending && rt.pending !== rt.closedPending) return { ...NO_STATE, ...meta, phase: 'done', to: rt.pending, restart: true };
  if (rt.canUpdate || (rt.busy && offer.length)) return { ...NO_STATE, ...meta, updates: offer, dismissed: rt.dismissed ?? '' };
  return { ...NO_STATE, ...meta };
}

/**
 * The shared page's `PageUpdates` over the runtime view. `get()`: the latest view; `subscribe(listener)`; `t`; `restart()`:
 * the service's restart, with its confirmation (the service panel's).
 */
export function runtimeUpdates({
  get,
  subscribe,
  t,
  restart,
}: {
  get(): RuntimeView | null;
  subscribe(listener: () => void): () => void;
  t: Translate;
  restart(): void;
}): PageUpdates {
  let last: RuntimeView | null = null;
  let state = NO_STATE;
  return {
    getSnapshot() {
      const rt = get();
      if (rt !== last) {
        last = rt;
        const next = updateState(rt);
        state = JSON.stringify(next) === JSON.stringify(state) ? state : next;
      }
      return state;
    },
    subscribe,
    start: () => void runtimeDo('update').catch(() => {}),
    later: () => void runtimeDo('later'),
    close: () => void runtimeDo('close'),
    reopen: () => void runtimeDo('reopen'),
    check: async () => {
      await runtimeDo('check');
    },
    setPolicy: async (mode) => {
      await runtimeDo('policy', mode);
    },
    restart,
    t: (key, params) => t(`upd.${key}`, params),
  };
}
