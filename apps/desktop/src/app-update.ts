/**
 * The app's updates, as one: one version, one download, one restart, whatever changed underneath (`update-plan.ts`: the
 * service and the built-in types, this app's code, or the whole app). Only what changed is downloaded, and nothing is
 * without the person, unless they turned automatic downloads on.
 *
 * - **Check** asks for the newest Desktop (`desktop-release.ts`) and the newest runtime (the registry) at once.
 * - **Notice.** An update is brought up at most once a day (`shouldNotify`); until then it is `quiet`: Settings says it,
 *   the window does not. An important one, and a check the person asked for, always speak.
 * - **Download** puts the parts in place in the plan's order, the runtime first: it works with this app's code as it is,
 *   and the new code may need it. What is done stays done when a later part fails; the next try takes the rest.
 * - **Finish.** With the app's code or the whole app the app starts again; with the runtime alone only the service does
 *   (by itself once it is idle), and the window stays open.
 *
 * Electron's adapter (`app-update-electron.ts`) supplies networking and the installers.
 */
import { compareRuntimeVersions as compareVersions } from '@openartifactsai/protocol';
import type { UpdateProgress } from './app-update-download.ts';
import type { DesktopManifest } from './desktop-manifest.ts';
import type { DesktopOffer } from './desktop-release.ts';
import type { UpdateMemoryStore } from './update-memory.ts';
import { NOTICE_INTERVAL_MS, planUpdate, shouldNotify, shownVersion, type Installed, type RuntimeOffer, type UpdatePart, type UpdatePlan } from './update-plan.ts';

export const FIRST_CHECK_MS = 15_000;
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** How long the app waits for the runtime its new code needs before it takes the whole app instead. */
export const RUNTIME_WAIT_MS = NOTICE_INTERVAL_MS;
export type UpdateUnavailable = 'development' | 'platform' | 'test' | null;
export function updateAvailability(packaged: boolean, release: boolean, testMode: boolean, platform: string, arch: string): UpdateUnavailable {
  if (testMode) return 'test';
  if (platform !== 'darwin' || arch !== 'arm64') return 'platform';
  return packaged && release ? null : 'development';
}
export type AppUpdateAction = 'check' | 'download' | 'cancel' | 'install' | 'checking' | 'auto-download' | 'notes';

/** An update as the person sees it. */
export interface UpdateOffer {
  version: string;
  parts: UpdatePart[];
  /** The bytes to download; null when not known. */
  size: number | null;
  restart: 'app' | 'service';
  important: boolean;
  page: string;
  notes: string;
}
export interface AppUpdateView {
  current: string;
  unavailable: UpdateUnavailable;
  autoCheck: boolean;
  autoDownload: boolean;
  phase: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'installing' | 'error';
  /** The newest update known. */
  release: UpdateOffer | null;
  /**
   * The update in place and waiting for its restart (on the next quit, or once the service is idle). `ready` while it is
   * the newest; a newer one found later is `release`, and this one can still be finished until that one takes its place.
   */
  staged: UpdateOffer | null;
  /** Found, and not brought up yet: another was within the day. */
  quiet: boolean;
  checkedAt: string | null;
  error: string | null;
  /** `cancel`: the download can be stopped (the service finishes its own). */
  progress: (UpdateProgress & { cancel: boolean }) | null;
}

type Progress = (value: UpdateProgress) => void;
export interface AppUpdateDeps {
  unavailable: UpdateUnavailable;
  /** What an update is measured against: what is here, a code pack waiting for the next start included. */
  installed(): Installed;
  /** What runs now. */
  running(): Pick<Installed, 'code' | 'runtime'>;
  preferences(): { autoCheck: boolean; autoDownload: boolean };
  save(name: 'autoCheck' | 'autoDownload', on: boolean): void;
  memory: UpdateMemoryStore;
  /** The newest Desktop newer than `current`, or null. */
  desktop(current: string, signal: AbortSignal): Promise<DesktopOffer | null>;
  runtime: {
    offer(): RuntimeOffer;
    /** Asks the registry; done without asking where updates are off or the service is not connected. */
    check(): Promise<void>;
    download(version: string, progress: Progress): Promise<void>;
  };
  /** The release notes of a runtime's version and the page they are on. */
  notes(version: string, signal: AbortSignal): Promise<{ notes: string; page: string }>;
  code(manifest: DesktopManifest, signal: AbortSignal, progress: Progress): Promise<void>;
  /**
   * Downloads the whole app and has the native updater verify it. `handoff`: the native updater is about to take the ZIP,
   * and drops the one it had staged before it verifies the new one.
   */
  full(manifest: DesktopManifest, signal: AbortSignal, progress: Progress, handoff: () => void): Promise<void>;
  /** The quit guard runs `install` only after pending saves and the person's yes. */
  confirmInstall(install: () => void): Promise<boolean>;
  /** Starts the app again on the code that was put in place. */
  relaunch(): void;
  /** Has the native updater install the whole app and start it. */
  installFull(): void;
  /** Restarts the service after the same guard (`started`: the yes is given); false when the person kept their work. */
  restartService(started: () => void): Promise<boolean>;
  openNotes(url: string): void;
  changed(view: AppUpdateView): void;
  log(line: string): void;
  now?(): number;
}

export class AppUpdates {
  private deps: AppUpdateDeps;
  private state: AppUpdateView;
  private first?: ReturnType<typeof setTimeout>;
  private interval?: ReturnType<typeof setInterval>;
  private checking: Promise<AppUpdateView> | null = null;
  /** The person asked for the check under way (also one that began by itself). */
  private asked = false;
  private installing = false;
  private abort = new AbortController();
  private downloadAbort: AbortController | null = null;
  private closed = false;
  /** The newest Desktop the last check found, newer than this one. */
  private desktop: DesktopOffer | null = null;
  /** Notes of runtime versions, read once. */
  private notesOf = new Map<string, { notes: string; page: string }>();

  constructor(deps: AppUpdateDeps) {
    this.deps = deps;
    this.state = {
      current: shownVersion(deps.running()), unavailable: deps.unavailable, ...deps.preferences(), phase: 'idle',
      release: null, staged: null, quiet: false, checkedAt: null, error: null, progress: null,
    };
  }
  view(): AppUpdateView { return structuredClone(this.state); }
  private change(patch: Partial<AppUpdateView>) {
    if (this.closed) return;
    const before = JSON.stringify(this.state);
    Object.assign(this.state, patch);
    const { release, staged } = this.state;
    this.state.current = shownVersion(this.deps.running(), [release, staged].flatMap((one) => (one ? [one.version] : [])));
    if (JSON.stringify(this.state) !== before) this.deps.changed(this.view());
  }
  private requireAvailable() {
    if (this.closed || this.state.unavailable) throw new Error('Desktop updates are unavailable in this build');
  }
  private now() { return this.deps.now?.() ?? Date.now(); }
  private get busy() { return this.installing || ['downloading', 'installing'].includes(this.state.phase); }

  start() {
    if (this.closed || this.state.unavailable || this.first || this.interval) return;
    const tick = () => { if (this.state.autoCheck) void this.check(); };
    this.first = setTimeout(tick, FIRST_CHECK_MS);
    this.interval = setInterval(tick, CHECK_INTERVAL_MS);
    this.first.unref();
    this.interval.unref();
  }
  setPreference(name: 'autoCheck' | 'autoDownload', on: boolean) {
    this.deps.save(name, on);
    this.change({ [name]: on });
    if (!this.state.unavailable && on) {
      if (name === 'autoCheck') void this.check();
      else if (this.state.phase === 'available') this.download();
    }
    return this.view();
  }

  // ---- what is offered ----

  /** What to offer with what is known now. */
  private plan(): UpdatePlan | null {
    const memory = this.deps.memory.get();
    const since = memory.waiting && memory.waiting.version === this.desktop?.manifest.version ? memory.waiting.at : null;
    const waited = since !== null && (this.now() - since >= RUNTIME_WAIT_MS || since > this.now());
    const { plan, waiting } = planUpdate(this.deps.installed(), this.desktop?.manifest ?? null, this.deps.runtime.offer(), { waited });
    if (waiting && since === null) this.deps.log(`desktop update: ${waiting} waits for its runtime on the registry`);
    this.deps.memory.set({ ...memory, waiting: waiting ? { version: waiting, at: since ?? this.now() } : waited ? memory.waiting : null });
    return plan;
  }
  private offer(plan: UpdatePlan): UpdateOffer {
    const app = this.desktop && this.desktop.manifest.version === plan.version ? this.desktop : null;
    const { page, notes } = app ?? this.notesOf.get(plan.version) ?? { page: '', notes: '' };
    return { version: plan.version, parts: plan.parts, size: plan.size, restart: plan.restart, important: plan.important, page, notes };
  }
  /**
   * The service's update that is in place without this run's doing: downloaded before the app was last closed, or by
   * another app. It takes effect by itself once the service is idle, and can be finished from here like any other.
   */
  private pending(): UpdateOffer | null {
    const here = this.deps.installed().runtime;
    const { runtime } = this.deps.running();
    if (!here || !runtime || compareVersions(here, runtime) <= 0 || !this.deps.runtime.offer().allowed) return null;
    return { version: here, parts: ['runtime'], size: 0, restart: 'service', important: false, ...(this.notesOf.get(here) ?? { page: '', notes: '' }) };
  }
  /** Shows what there is to do now: an update, the one in place, or that all is up to date. */
  private settle(asked: boolean, problem: string | null = null) {
    const plan = this.plan();
    const staged = this.state.staged ?? (plan ? null : this.pending());
    const next = plan ? this.offer(plan) : staged;
    if (!next) {
      this.change({ phase: problem ? 'error' : 'current', release: null, quiet: false, error: problem });
      return;
    }
    const memory = this.deps.memory.get();
    const shown = !!this.state.release && !this.state.quiet;
    const notify = shouldNotify(next, memory.notice, { now: this.now(), asked, onShow: shown });
    // One on show that becomes another version is the same notice: its day is not started again.
    if (notify && !shown) this.broughtUp(next.version);
    if (!notify && !this.state.release) this.deps.log(`desktop update: ${next.version} is brought up later (one notice a day)`);
    this.change({ phase: plan ? 'available' : 'ready', release: next, staged, quiet: !notify, error: plan ? null : problem });
    if (plan && this.state.autoDownload) this.download();
  }
  private broughtUp(version: string) { this.deps.memory.set({ ...this.deps.memory.get(), notice: { at: this.now(), version } }); }

  check(asked = false): Promise<AppUpdateView> {
    this.requireAvailable();
    this.asked ||= asked;
    if (this.checking) return this.checking;
    // A whole app in place is not replaced by a newer one: what came out since is a small step from there.
    if (this.busy || this.state.staged?.parts.includes('full')) {
      this.asked = false;
      if (asked) this.change({ quiet: false });
      return Promise.resolve(this.view());
    }
    this.change({ phase: 'checking', error: null, release: this.state.staged || !this.state.quiet ? this.state.release : null });
    const run = (async () => {
      const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(60_000)]);
      const [desktop, runtime] = await Promise.allSettled([this.deps.desktop(this.deps.installed().code, signal), this.deps.runtime.check()]);
      if (desktop.status === 'fulfilled') this.desktop = desktop.value;
      const failed = [desktop, runtime].find((one) => one.status === 'rejected');
      const problem = failed ? this.logged(failed.reason) : null;
      // Not the app's own release's: the notes are the runtime's, read before the update is shown.
      const version = (this.plan() ?? this.pending())?.version;
      if (version && version !== this.desktop?.manifest.version && !this.notesOf.get(version)?.notes) this.notesOf.set(version, await this.deps.notes(version, signal));
      // Closed, or what was in place is being installed meanwhile.
      if (this.closed || this.state.phase !== 'checking') return this.view();
      if (!problem) this.change({ checkedAt: new Date(this.now()).toISOString() });
      this.settle(this.asked, problem);
      return this.view();
    })().finally(() => { this.checking = null; this.asked = false; });
    this.checking = run;
    return run;
  }

  /** The runtime here changed: updated by this app, by another one, from the library page or a command line. */
  runtimeChanged() {
    if (this.closed || this.state.unavailable) return;
    const { staged, phase } = this.state;
    const running = this.deps.running().runtime;
    if (staged?.restart === 'service' && running && compareVersions(running, staged.version) >= 0 && phase !== 'downloading') {
      this.deps.log(`desktop update: the service runs ${running}`);
      this.change({ staged: null, release: null, phase: 'current', quiet: false, error: null });
      this.settle(false);
      return;
    }
    if (['available', 'current'].includes(phase) && !this.installing) this.settle(false);
    else this.change({});
  }

  // ---- downloading ----

  /**
   * Downloads the update offered. What is in place can still be finished until the native updater takes a new one.
   * `asked`: the person did, so what comes of it is theirs to see, whatever the day's notice was.
   */
  download(asked = false) {
    this.requireAvailable();
    const { release, phase, quiet } = this.state;
    if (this.installing || !release || !['available', 'error'].includes(phase)) return this.view();
    if (asked && quiet) this.broughtUp(release.version);
    const abort = new AbortController();
    this.downloadAbort = abort;
    this.change({ phase: 'downloading', quiet: quiet && !asked, error: null, progress: { received: 0, total: release.size ?? 0, stage: 'download', cancel: false } });
    const live = () => this.downloadAbort === abort && !abort.signal.aborted && this.state.phase === 'downloading';
    void this.put(release, abort.signal, live).then(
      () => { if (live()) this.downloaded(release); },
      (error: unknown) => { if (!abort.signal.aborted) this.stopped(error); },
    );
    return this.view();
  }
  private async put(release: UpdateOffer, abort: AbortSignal, live: () => boolean) {
    const signal = AbortSignal.any([abort, this.abort.signal]);
    const manifest = this.desktop?.manifest ?? null;
    const offered = this.deps.runtime.offer().available;
    const sizeOf = (part: UpdatePart) => (part === 'runtime' ? (offered?.size ?? 0) : part === 'code' ? (manifest?.code?.size ?? 0) : (manifest?.full.size ?? 0));
    let done = 0;
    for (const [index, part] of release.parts.entries()) {
      const rest = release.parts.slice(index + 1).reduce((sum, next) => sum + sizeOf(next), 0);
      let total = sizeOf(part);
      const progress: Progress = (value) => {
        total = value.total;
        // The service downloads for itself, and another app may have asked for the same: it is not stopped from here.
        if (live()) this.change({ progress: { received: done + value.received, total: done + value.total + rest, stage: value.stage, cancel: part !== 'runtime' && value.stage === 'download' } });
      };
      if (part === 'runtime') {
        if (!offered) throw new Error('The update is no longer offered; check again');
        await this.deps.runtime.download(offered.version, progress);
      } else {
        if (!manifest) throw new Error('The update is no longer offered; check again');
        if (part === 'code') await this.deps.code(manifest, signal, progress);
        else await this.deps.full(manifest, signal, progress, () => { if (live()) this.change({ staged: null }); });
      }
      signal.throwIfAborted();
      done += total;
      this.deps.log(`desktop update: ${part} of ${release.version} is in place`);
    }
  }
  private downloaded(release: UpdateOffer) {
    this.endDownload();
    const before = this.state.staged;
    const parts = [...new Set([...(before?.parts ?? []), ...release.parts])];
    const staged: UpdateOffer = { ...release, parts, restart: parts.some((part) => part !== 'runtime') ? 'app' : 'service' };
    this.change({ phase: 'ready', staged, release: staged, error: null, progress: null });
    // The service was idle and runs it already.
    this.runtimeChanged();
  }
  private endDownload() { this.downloadAbort?.abort(); this.downloadAbort = null; }
  cancel() {
    if (this.state.phase !== 'downloading' || !this.state.progress?.cancel) return false;
    this.endDownload();
    const plan = this.plan();
    this.change({ phase: 'available', release: plan ? this.offer(plan) : this.state.release, progress: null, error: null });
    return true;
  }
  /** The native updater failed outside a download: the whole app it had staged can no longer be relied on. */
  failed(error: unknown) {
    if (this.state.phase === 'downloading') return;
    const { staged } = this.state;
    this.change({ phase: 'error', staged: staged?.parts.includes('full') ? null : staged, error: this.logged(error), progress: null });
  }
  /** A download failed. What is done is done: what is offered again is the rest. */
  private stopped(error: unknown) {
    this.endDownload();
    const plan = this.plan();
    this.change({ phase: 'error', release: plan ? this.offer(plan) : this.state.release, error: this.logged(error), progress: null });
  }
  private logged(error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    this.deps.log(`desktop update: ${message}`);
    return message;
  }

  // ---- finishing ----

  /** Finishes the update in place. While the person is asked about unsaved work no other may take its place. */
  async install() {
    this.requireAvailable();
    const { staged, phase } = this.state;
    if (!staged || phase === 'installing' || this.installing) return false;
    // The service's own download goes on without the app: the restart waits for it.
    if (phase === 'downloading' && !this.state.progress?.cancel) return false;
    this.installing = true;
    if (phase === 'downloading') {
      this.endDownload();
      this.change({ phase: 'available', progress: null });
    }
    const started = () => this.change({ phase: 'installing', release: staged, error: null });
    try {
      if (staged.restart === 'app')
        return await this.deps.confirmInstall(() => {
          started();
          if (staged.parts.includes('full')) this.deps.installFull();
          else this.deps.relaunch();
        });
      if (!(await this.deps.restartService(started))) return false;
      const running = this.deps.running().runtime;
      if (!running || compareVersions(running, staged.version) < 0) throw new Error(`The service came back on ${running ?? 'no version'}, not ${staged.version}`);
      // Usually said already, by the service coming back (`runtimeChanged`).
      if (this.state.staged) {
        this.change({ phase: 'ready' });
        this.runtimeChanged();
      }
      return true;
    } catch (error) { this.failed(error); return false; }
    finally { this.installing = false; }
  }
  notes() {
    const page = this.state.release?.page;
    if (!page) return false;
    this.deps.openNotes(page);
    return true;
  }
  close() {
    this.closed = true;
    clearTimeout(this.first);
    clearInterval(this.interval);
    this.abort.abort();
    this.downloadAbort?.abort();
  }
}

/** Whether the app's updates are this one offer here: then the runtime's own are not offered beside it. */
export function updatesWithApp(view: Pick<AppUpdateView, 'unavailable'> | null) {
  return !!view && view.unavailable === null;
}

/** Whether the window brings an update up (a quiet one is only in Settings). */
export function hasAppUpdate(view: AppUpdateView | null) {
  return !!view?.release && !view.quiet && ['checking', 'available', 'downloading', 'ready', 'error'].includes(view.phase);
}

/** The newest update known is in place and only waits for its restart (also while checking for a newer one). */
export function newestStaged(view: AppUpdateView) {
  return !!view.staged && view.staged.version === view.release?.version;
}
