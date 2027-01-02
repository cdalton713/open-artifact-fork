import { app, autoUpdater, net } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppUpdates, updateAvailability, type AppUpdateDeps } from './app-update.ts';
import { downloadUpdateZip, nativeUpdateServer } from './app-update-download.ts';
import { releaseBase, updateFeed } from './app-update-feed.ts';
import type { CodePacks } from './code-pack.ts';
import { codeName, fullName, type DesktopManifest } from './desktop-manifest.ts';
import { newestDesktop, releasePage, runtimeNotes, type FetchJson } from './desktop-release.ts';
import type { RuntimeUpdates } from './runtime.ts';
import { updateMemory } from './update-memory.ts';

const MAX_JSON = 4 * 1024 * 1024;

type Shared = Pick<AppUpdateDeps, 'preferences' | 'save' | 'confirmInstall' | 'relaunch' | 'restartService' | 'openNotes' | 'changed' | 'log'>;
export interface ElectronUpdateOptions extends Shared {
  packs: CodePacks;
  runtime: RuntimeUpdates;
  /** The newest runtime here that may start. */
  newestRuntime(): string | null;
  testMode: boolean;
  /** Test mode's `--app-update` (see {@link standIns}). */
  testReleases?: string[] | null;
}

/** What both the real updates and the stand-ins are made of: what is installed, and the runtime's part. */
function common(options: ElectronUpdateOptions, userAgent: Record<string, string>) {
  const { packs, runtime, newestRuntime, testMode: _test, testReleases: _releases, ...shared } = options;
  const fetchUpdate = (url: string, init: RequestInit) => net.fetch(url, { ...init, headers: userAgent });
  const deps = {
    ...shared,
    installed: () => ({ code: packs.staged() ?? packs.current.version, shell: packs.shell, runtime: newestRuntime(), badCode: packs.bad() }),
    running: () => ({ code: packs.current.version, runtime: runtime.view().running }),
    memory: updateMemory(join(app.getPath('userData'), 'updates.json'), options.log),
    runtime: {
      offer: () => runtime.offer(),
      async check() {
        if (!runtime.view().canCheck) return;
        const found = await runtime.check();
        if (found?.error) throw new Error(found.error);
      },
      async download(version: string, progress: Parameters<AppUpdateDeps['runtime']['download']>[1]) {
        const size = runtime.offer().available?.size ?? 0;
        await runtime.update(version, ({ received, total }) => progress({ received, total: total ?? Math.max(size, received), stage: 'download' }));
      },
    },
  } satisfies Partial<AppUpdateDeps>;
  return { deps, fetchUpdate };
}

/** A packed file of a release, downloaded and verified against its manifest. */
const zipOf = (manifest: DesktopManifest, file: { name: string; size: number; sha256: string }) => ({
  version: manifest.version, name: `Open Artifacts Desktop ${manifest.version}`, url: `${releaseBase(manifest.version)}/${file.name}`, size: file.size, sha256: file.sha256,
});

/**
 * Test mode's `--app-update <version>[,<version>…]`: stand-in releases of this app, found and "downloaded" without the
 * network and never installed. `full:<version>` is one whose shell differs (the whole app), any other a code pack's.
 * Each one after the first comes out once the one before it is downloaded. The runtime's part is real.
 */
function standIns(options: ElectronUpdateOptions, releases: string[]) {
  const { deps } = common(options, {});
  const shell = '0'.repeat(64);
  const list = releases.map((one) => ({ version: one.replace(/^full:/, ''), full: one.startsWith('full:') }));
  let out = 1;
  let staged: string | null = null;
  const arrive = (version: string, size: number, progress: Parameters<AppUpdateDeps['code']>[2]) => new Promise<void>((done) => {
    progress({ received: size, total: size, stage: 'verify' });
    setTimeout(() => { out = list.findIndex((one) => one.version === version) + 2; done(); }, 200);
  });
  return new AppUpdates({
    ...deps, unavailable: null,
    installed: () => ({ ...deps.installed(), code: staged ?? options.packs.current.version, shell, badCode: [] }),
    desktop: async (current) => {
      const release = list.slice(0, out).at(-1)!;
      if (release.version === current) return null;
      const file = (name: string, size: number) => ({ name, size, sha256: '0'.repeat(64) });
      return {
        page: releasePage(`desktop-v${release.version}`), notes: `Stand-in notes for ${release.version}`,
        manifest: {
          schema: 1, version: release.version, shell: release.full ? '1'.repeat(64) : shell, codeId: '2'.repeat(64), minRuntime: release.version, importantSince: null,
          full: file(fullName(release.version), 166 * 1024 * 1024), code: file(codeName(release.version), 1024 * 1024),
        },
      };
    },
    notes: async (version) => ({ notes: `Stand-in notes for ${version}`, page: releasePage(`v${version}`) }),
    code: async (manifest, _signal, progress) => { await arrive(manifest.version, manifest.code!.size, progress); staged = manifest.version; },
    full: async (manifest, _signal, progress, handoff) => { handoff(); await arrive(manifest.version, manifest.full.size, progress); },
    relaunch: () => options.log(`desktop update: test mode does not start again on ${staged}`),
    installFull: () => options.log('desktop update: test mode does not install the whole app'),
  });
}

export function electronAppUpdates(options: ElectronUpdateOptions) {
  if (options.testMode && options.testReleases) return standIns(options, options.testReleases);
  let release = false;
  try { release = JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')).desktopUpdates === true; } catch { /* development */ }
  const unavailable = updateAvailability(app.isPackaged, release, options.testMode, process.platform, process.arch);
  const userAgent = { 'User-Agent': `Open-Artifacts-Desktop/${options.packs.current.version}` };
  const { deps, fetchUpdate } = common(options, userAgent);

  /** Chromium networking follows the system proxy. All remote endpoints are derived in the main process. */
  const fetchJson: FetchJson = async (url, signal) => {
    const response = await net.fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]), cache: 'no-store', headers: { Accept: 'application/json', ...userAgent } });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`GitHub HTTP ${response.status}`);
    if (!response.body) throw new Error('Empty GitHub response');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_JSON) throw new Error('GitHub response is too large');
        chunks.push(value);
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  };
  const download = (manifest: DesktopManifest, file: { name: string; size: number; sha256: string }, signal: AbortSignal, progress: Parameters<AppUpdateDeps['code']>[2]) =>
    downloadUpdateZip(zipOf(manifest, file), { cache: join(app.getPath('userData'), 'updates'), signal, progress, fetch: fetchUpdate });

  /** What the native updater says of the ZIP it was given, while it has one. */
  let verifying: { done(): void; failed(error: unknown): void } | null = null;
  const updates: AppUpdates = new AppUpdates({
    ...deps, unavailable,
    desktop: (current, signal) => newestDesktop(fetchJson, current, signal),
    notes: async (version, signal) => ({ notes: await runtimeNotes(fetchJson, version, signal), page: releasePage(`v${version}`) }),
    async code(manifest, signal, progress) {
      if (!manifest.code) throw new Error('This release has no code pack');
      const zip = await download(manifest, manifest.code, signal, progress);
      try { await options.packs.stage(zip.file, manifest); } finally { zip.discard(); }
    },
    async full(manifest, signal, progress, handoff) {
      const info = updateFeed(manifest.version, manifest.full.size, manifest.full.sha256).releases[0]!.updateTo;
      const archive = await download(manifest, manifest.full, signal, progress);
      // The loopback endpoint and the ZIP go once the native updater has its own unpacked copy, or gave up.
      const served = new AbortController();
      try {
        const server = await nativeUpdateServer(archive, info, AbortSignal.any([signal, served.signal]));
        handoff();
        await new Promise<void>((done, failed) => {
          verifying = { done, failed };
          signal.addEventListener('abort', () => failed(signal.reason), { once: true });
          autoUpdater.setFeedURL({ url: server.url, serverType: 'json' });
          autoUpdater.checkForUpdates();
        });
      } finally { verifying = null; served.abort(); }
    },
    installFull: () => autoUpdater.quitAndInstall(),
  });
  // Never initialize Squirrel on development, ad hoc, unsupported or test builds.
  if (!unavailable) {
    autoUpdater.on('error', error => (verifying ? verifying.failed(error) : updates.failed(error)));
    autoUpdater.on('update-downloaded', () => verifying?.done());
    autoUpdater.on('update-not-available', () => verifying?.failed(new Error('The update feed no longer offers this version; check again')));
  }
  return updates;
}
