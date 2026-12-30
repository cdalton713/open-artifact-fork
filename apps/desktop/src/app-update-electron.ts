import { app, autoUpdater, net } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { githubReleases, releaseBase, UPDATE_FEED, updateFeed, validateFeed } from './app-update-feed.ts';
import { AppUpdates, updateAvailability, type AppUpdateDeps } from './app-update.ts';
import { downloadUpdateZip, nativeUpdateServer } from './app-update-download.ts';

/** Chromium networking follows the system proxy, as in BaoCut. All remote endpoints are derived in the main process. */
async function fetchJson(url: string, signal: AbortSignal) {
  const response = await net.fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]), cache: 'no-store', headers: {
    Accept: 'application/json', 'User-Agent': `Open-Artifacts-Desktop/${app.getVersion()}`,
  } });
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
      if (size > 4 * 1024 * 1024) throw new Error('GitHub response is too large');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

type Options = Pick<AppUpdateDeps, 'preferences' | 'save' | 'confirmInstall' | 'openNotes' | 'changed' | 'log'>;

/**
 * Test mode's `--app-update <version>[,<version>…]`: stand-in releases, found and "downloaded" without the network, never
 * installed. Each one after the first comes out once the one before it is downloaded.
 */
function standInUpdates(options: Options, versions: string[]) {
  const size = 1024 * 1024;
  let out = 1;
  const asset = (name: string, bytes: number) => ({ name, state: 'uploaded', size: bytes });
  const updates: AppUpdates = new AppUpdates({
    ...options, current: app.getVersion(), unavailable: null,
    releases: async () => versions.slice(0, out).map(version => ({ draft: false, prerelease: false, tag_name: `desktop-v${version}`, body: `Stand-in notes for ${version}`,
      assets: [asset(UPDATE_FEED, 1), asset(`Open-Artifacts-${version}-darwin-arm64.zip`, size)] })),
    feed: async (url) => {
      const version = versions.find(one => url === `${releaseBase(one)}/${UPDATE_FEED}`);
      if (!version) throw new Error(`not the stand-in feed: ${url}`);
      return updateFeed(version, size, '0'.repeat(64));
    },
    download: (release, _signal, progress) => {
      progress({ received: size, total: size, stage: 'verify' });
      updates.handoff();
      setTimeout(() => { out = versions.indexOf(release.version) + 2; updates.downloaded(); }, 200);
    },
    install: () => options.log(`desktop update: test mode does not install ${updates.view().release?.version}`),
  });
  return updates;
}

export function electronAppUpdates(options: Options & { testMode: boolean; testReleases?: string[] | null }) {
  if (options.testMode && options.testReleases) return standInUpdates(options, options.testReleases);
  let release = false;
  try { release = JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')).desktopUpdates === true; } catch { /* development */ }
  const unavailable = updateAvailability(app.isPackaged, release, options.testMode, process.platform, process.arch);
  const updates: AppUpdates = new AppUpdates({
    ...options, current: app.getVersion(), unavailable,
    releases: signal => githubReleases(fetchJson, signal),
    feed: fetchJson,
    async download(release, signal, progress) {
      const feed = validateFeed(await fetchJson(release.feed, signal), release);
      const info = feed.releases[0]!.updateTo;
      const archive = await downloadUpdateZip(info, {
        cache: join(app.getPath('userData'), 'updates'), signal, progress,
        fetch: (url, init) => net.fetch(url, { ...init, headers: { 'User-Agent': `Open-Artifacts-Desktop/${app.getVersion()}` } }),
      });
      const server = await nativeUpdateServer(archive, info, signal);
      updates.handoff();
      autoUpdater.setFeedURL({ url: server.url, serverType: 'json' });
      autoUpdater.checkForUpdates();
    },
    install: () => autoUpdater.quitAndInstall(),
  });
  // Never initialize Squirrel on development, ad hoc, unsupported or test builds.
  if (!unavailable) {
    autoUpdater.on('error', error => updates.failed(error));
    autoUpdater.on('update-downloaded', () => updates.downloaded());
    autoUpdater.on('update-not-available', () => updates.noUpdate());
  }
  return updates;
}
