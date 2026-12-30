import { compareVersions, selectRelease, stableVersion, validateFeed, type DesktopRelease } from './app-update-feed.ts';
import type { UpdateProgress } from './app-update-download.ts';

export const FIRST_CHECK_MS = 15_000;
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
export type UpdateUnavailable = 'development' | 'platform' | 'test' | null;
export function updateAvailability(packaged: boolean, release: boolean, testMode: boolean, platform: string, arch: string): UpdateUnavailable {
  if (testMode) return 'test';
  if (platform !== 'darwin' || arch !== 'arm64') return 'platform';
  return packaged && release ? null : 'development';
}
export type AppUpdateAction = 'check' | 'download' | 'cancel' | 'install' | 'checking' | 'auto-download' | 'notes';
export interface AppUpdateView {
  current: string;
  unavailable: UpdateUnavailable;
  autoCheck: boolean;
  autoDownload: boolean;
  phase: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'installing' | 'error';
  /** The newest release known. */
  release: DesktopRelease | null;
  /**
   * The release downloaded and verified by the native updater, installed on Restart or on quit. `ready` while it is the
   * newest; a newer one found later is `release`, and this one stays installable until that one takes its place.
   */
  staged: DesktopRelease | null;
  checkedAt: string | null;
  error: string | null;
  progress: UpdateProgress | null;
}
export interface AppUpdateDeps {
  current: string;
  unavailable: UpdateUnavailable;
  preferences(): { autoCheck: boolean; autoDownload: boolean };
  save(name: 'autoCheck' | 'autoDownload', on: boolean): void;
  releases(signal: AbortSignal): Promise<unknown[]>;
  feed(url: string, signal: AbortSignal): Promise<unknown>;
  download(release: DesktopRelease, signal: AbortSignal, progress: (value: UpdateProgress) => void): void | Promise<void>;
  /** The existing quit guard runs `install` only after pending saves/confirmation. */
  confirmInstall(install: () => void): Promise<boolean>;
  install(): void;
  openNotes(url: string): void;
  changed(view: AppUpdateView): void;
  log(line: string): void;
}

/**
 * The app's own updates. The app carries the runtime of its version and replaces an older running daemon when it connects
 * (harness-kit's `ensureDaemon`), so one update here moves the app and the service: where these are available, the
 * app offers nothing else. When the runtime was updated first (the browser's library page, a command line, an agent
 * app), {@link follow} brings the app to it without asking again. Electron's adapter supplies networking and the
 * native signed ZIP installer.
 */
export class AppUpdates {
  private deps: AppUpdateDeps;
  private state: AppUpdateView;
  private first?: ReturnType<typeof setTimeout>;
  private interval?: ReturnType<typeof setInterval>;
  private checking: Promise<AppUpdateView> | null = null;
  private installing = false;
  private abort = new AbortController();
  private downloadAbort: AbortController | null = null;
  private closed = false;
  /** The newer runtime version this app is to reach by itself, and the one whose download the person cancelled. */
  private followed: string | null = null;
  private declined: string | null = null;

  constructor(deps: AppUpdateDeps) {
    this.deps = deps;
    this.state = { current: deps.current, unavailable: deps.unavailable, ...deps.preferences(), phase: 'idle', release: null, staged: null, checkedAt: null, error: null, progress: null };
  }
  view(): AppUpdateView { return structuredClone(this.state); }
  private change(patch: Partial<AppUpdateView>) {
    if (this.closed) return;
    Object.assign(this.state, patch);
    this.deps.changed(this.view());
  }
  private requireAvailable() {
    if (this.closed || this.state.unavailable) throw new Error('Desktop updates are unavailable in this build');
  }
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
  check(): Promise<AppUpdateView> {
    this.requireAvailable();
    if (this.checking) return this.checking;
    if (this.installing || ['downloading', 'installing'].includes(this.state.phase)) return Promise.resolve(this.view());
    // With a release ready to install, a newer one may have come out since: what is offered stays during the check, and
    // as it was when the check fails.
    const { staged, phase, release: offered } = this.state;
    this.change({ phase: 'checking', error: null, release: staged && offered });
    const run = (async () => {
      try {
        const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(30_000)]);
        const newer = selectRelease(await this.deps.releases(signal), staged?.version ?? this.state.current);
        if (newer) validateFeed(await this.deps.feed(newer.feed, signal), newer);
        // Closed, or the staged release is being installed meanwhile.
        if (this.closed || this.state.phase !== 'checking') return this.view();
        this.change({ release: newer ?? staged, phase: newer ? 'available' : staged ? 'ready' : 'current', checkedAt: new Date().toISOString() });
        if (newer && (this.state.autoDownload || this.follows(newer))) this.download();
      } catch (error) {
        if (!staged) this.failed(error);
        else if (this.state.phase === 'checking') this.change({ phase, release: offered, error: this.logged(error) });
      }
      return this.view();
    })().finally(() => { this.checking = null; });
    this.checking = run;
    return run;
  }
  /** Whether `release` brings the app to the runtime it follows, and the staged one does not yet. */
  private follows(release: DesktopRelease) {
    const reaches = (version: string) => this.followed !== null && compareVersions(version, this.followed) >= 0;
    return reaches(release.version) && !(this.state.staged && reaches(this.state.staged.version));
  }
  /**
   * The runtime on this computer is already on `version`: when that is newer than this app, its release is downloaded
   * without asking (installed on the next quit, or with Restart), now or by a later check once it is published. Not
   * while checks are off, nor again for a version whose download was cancelled.
   */
  follow(version: string | null) {
    if (this.closed || this.state.unavailable || !this.state.autoCheck) return;
    if (!stableVersion(version) || compareVersions(version, this.state.current) <= 0) return;
    if (version === this.followed || version === this.declined) return;
    this.followed = version;
    this.deps.log(`desktop update: the runtime is already ${version}; the app follows`);
    if (this.state.phase === 'available' && this.state.release && this.follows(this.state.release)) this.download();
    else void this.check();
  }
  /** Downloads the release offered. A staged one stays installable until {@link handoff}. */
  download() {
    this.requireAvailable();
    const release = this.state.release;
    if (this.installing || !release || !['available', 'error'].includes(this.state.phase)) return this.view();
    const abort = new AbortController();
    this.downloadAbort = abort;
    this.change({ phase: 'downloading', error: null, progress: { received: 0, total: release.size, stage: 'download' } });
    try {
      const pending = this.deps.download(release, AbortSignal.any([abort.signal, this.abort.signal]), progress => {
        if (this.downloadAbort === abort && !abort.signal.aborted && this.state.phase === 'downloading') this.change({ progress });
      });
      void Promise.resolve(pending).catch(error => { if (!abort.signal.aborted) this.stopped(error); });
    } catch (error) { this.stopped(error); }
    return this.view();
  }
  /**
   * The native updater is about to take the downloaded ZIP. It drops the release it had staged before it verifies the
   * new one, so from here nothing is installable until {@link downloaded}.
   */
  handoff() { this.change({ staged: null }); }
  downloaded() {
    if (this.state.phase !== 'downloading') return;
    // The native updater has its own unpacked copy: the ZIP and its loopback endpoint can go.
    this.endDownload();
    this.change({ phase: 'ready', staged: this.state.release, error: null, progress: null });
  }
  private endDownload() { this.downloadAbort?.abort(); this.downloadAbort = null; }
  cancel() {
    if (this.state.phase !== 'downloading' || this.state.progress?.stage !== 'download') return false;
    this.endDownload();
    if (this.followed) { this.declined = this.followed; this.followed = null; }
    this.change({ phase: 'available', progress: null, error: null });
    return true;
  }
  noUpdate() {
    if (this.state.phase === 'downloading') this.failed(new Error('The update feed no longer offers this version; check again'));
  }
  /** The native updater failed: what it had staged can no longer be relied on. */
  failed(error: unknown) { this.stopped(error, null); }
  /** A check or a download failed. Before {@link handoff} a staged release is as good as it was. */
  private stopped(error: unknown, staged = this.state.staged) {
    this.endDownload();
    this.change({ phase: 'error', staged, error: this.logged(error), progress: null });
  }
  private logged(error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    this.deps.log(`desktop update: ${message}`);
    return message;
  }
  /** Installs the staged release. While the person is asked about unsaved work no other release may take its place. */
  async install() {
    this.requireAvailable();
    const { staged, phase } = this.state;
    if (!staged || phase === 'installing' || this.installing) return false;
    this.installing = true;
    if (phase === 'downloading') {
      this.endDownload();
      this.change({ phase: 'available', progress: null });
    }
    try {
      return await this.deps.confirmInstall(() => {
        this.change({ phase: 'installing', release: staged, error: null });
        this.deps.install();
      });
    } catch (error) { this.failed(error); return false; }
    finally { this.installing = false; }
  }
  notes() {
    if (!this.state.release) return false;
    this.deps.openNotes(this.state.release.page);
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

/** Whether the app updates itself here, and the runtime with it: then the runtime's own updates are not offered. */
export function updatesWithApp(view: Pick<AppUpdateView, 'unavailable'> | null) {
  return !!view && view.unavailable === null;
}

/** A check keeps the release only while one is staged: the offer stays on screen then. */
export function hasAppUpdate(view: AppUpdateView | null) {
  return !!view?.release && ['checking', 'available', 'downloading', 'ready', 'error'].includes(view.phase);
}

/** The newest release known is downloaded and only waits for a restart (also while checking for a newer one). */
export function newestStaged(view: AppUpdateView) {
  return !!view.staged && view.staged.version === view.release?.version;
}
