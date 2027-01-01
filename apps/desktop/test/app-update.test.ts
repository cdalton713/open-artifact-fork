import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compareVersions, releaseBase, updateFeed, validateFeed } from '../src/app-update-feed.ts';
import {
  AppUpdates, CHECK_INTERVAL_MS, FIRST_CHECK_MS, hasAppUpdate, newestStaged, RUNTIME_WAIT_MS, updateAvailability, updatesWithApp,
  type AppUpdateDeps, type AppUpdateView,
} from '../src/app-update.ts';
import { codeName, DESKTOP_MANIFEST, fullName, type DesktopManifest } from '../src/desktop-manifest.ts';
import { newestDesktop, runtimeNotes } from '../src/desktop-release.ts';
import { updateMemory, type UpdateMemory } from '../src/update-memory.ts';
import { NOTICE_INTERVAL_MS, type Installed, type RuntimeOffer } from '../src/update-plan.ts';

const digest = 'a'.repeat(64);
const size = 12345;
const SHELL = '1'.repeat(64);
const DAY = NOTICE_INTERVAL_MS;
const manifestOf = (version: string, more: Partial<DesktopManifest> = {}): DesktopManifest => ({
  schema: 1, version, shell: SHELL, codeId: '2'.repeat(64), minRuntime: version, importantSince: null,
  full: { name: fullName(version), size: 166_000, sha256: digest }, code: { name: codeName(version), size: 1000, sha256: digest }, ...more,
});

test('versions are compared as numbers, and a release address takes nothing else', () => {
  assert.equal(compareVersions('0.9.0', '0.10.0'), -1);
  assert.equal(compareVersions('1.0.0', '0.99.99'), 1);
  assert.throws(() => compareVersions('1.0.0-beta.1', '1.0.0'));
  assert.throws(() => releaseBase('../version'));
  assert.throws(() => releaseBase('0.17.0\n'));
});

test('static Squirrel feed requires the correct version, ZIP URL, SHA-256 and byte count', () => {
  const release = { version: '0.17.0', size };
  const feed = updateFeed(release.version, size, digest);
  assert.deepEqual(validateFeed(feed, release), feed);
  for (const mutate of [
    (v: typeof feed) => { v.currentRelease = '0.16.0'; },
    (v: typeof feed) => { v.releases[0].version = '0.16.0'; },
    (v: typeof feed) => { v.releases[0].updateTo.url = 'http://example.com/update.zip'; },
    (v: typeof feed) => { v.releases[0].updateTo.url += '/../other.zip'; },
    (v: typeof feed) => { v.releases[0].updateTo.sha256 = ''; },
    (v: typeof feed) => { v.releases[0].updateTo.sha256 += '\n'; },
    (v: typeof feed) => { v.releases[0].updateTo.size--; },
    (v: typeof feed) => { v.releases.push(v.releases[0]); },
  ]) {
    const changed = structuredClone(feed);
    mutate(changed);
    assert.throws(() => validateFeed(changed, release));
  }
});

/** GitHub with these Desktop releases: the tags, each release and its manifest; `asked` are the addresses fetched. */
function gitHub(releases: Record<string, Record<string, unknown> | null>, manifests: Record<string, unknown> = {}) {
  const asked: string[] = [];
  const fetchJson = async (url: string) => {
    asked.push(url);
    if (url.endsWith('/git/matching-refs/tags/desktop-v')) return Object.keys(releases).map((version) => ({ ref: `refs/tags/desktop-v${version}` }));
    const version = Object.keys(releases).find((one) => url.includes(`desktop-v${one}`))!;
    return url.endsWith(DESKTOP_MANIFEST) ? (manifests[version] ?? manifestOf(version)) : releases[version];
  };
  return { asked, fetchJson };
}
const published = (version: string, more: Record<string, unknown> = {}, assets = [DESKTOP_MANIFEST, fullName(version), codeName(version)]) => ({
  tag_name: `desktop-v${version}`, draft: false, prerelease: false, body: `Notes of ${version}`,
  assets: assets.map((name) => ({ name, state: 'uploaded', size: name === fullName(version) ? 166_000 : 1000 })), ...more,
});
const signal = new AbortController().signal;

test('the newest Desktop is found from the tags, without the list of releases', async () => {
  const hub = gitHub({ '0.9.0': published('0.9.0'), '0.16.1': published('0.16.1'), '0.17.0': published('0.17.0'), '01.0.0': published('01.0.0') });
  const found = await newestDesktop(hub.fetchJson, '0.16.1', signal);
  assert.deepEqual([found?.manifest.version, found?.notes], ['0.17.0', 'Notes of 0.17.0']);
  assert.match(found!.page, /releases\/tag\/desktop-v0\.17\.0$/);
  assert.equal(hub.asked.length, 3);
  const current = gitHub({ '0.16.1': published('0.16.1') });
  assert.equal(await newestDesktop(current.fetchJson, '0.16.1', signal), null);
  assert.equal(current.asked.length, 1, 'up to date costs one small request');
});

test('a release still being built, a draft, and one without a manifest are passed over', async () => {
  const hub = gitHub({
    '0.20.0': null, '0.19.0': published('0.19.0', { draft: true }), '0.18.0': published('0.18.0', {}, [fullName('0.18.0')]), '0.17.0': published('0.17.0'),
  });
  assert.equal(await newestDesktop(hub.fetchJson, '0.16.1', signal), null, 'only the newest three are looked at');
  const two = gitHub({ '0.19.0': null, '0.18.0': published('0.18.0', { prerelease: true }), '0.17.0': published('0.17.0') });
  assert.equal((await newestDesktop(two.fetchJson, '0.16.1', signal))?.manifest.version, '0.17.0');
});

test('a manifest that is not its release\'s, and answers that are no answer, fail the check', async () => {
  for (const wrong of [manifestOf('0.18.0'), {}, null, manifestOf('0.17.0', { full: { name: fullName('0.17.0'), size: 5, sha256: digest } })])
    await assert.rejects(newestDesktop(gitHub({ '0.17.0': published('0.17.0') }, { '0.17.0': wrong ?? 'none' }).fetchJson, '0.16.1', signal));
  await assert.rejects(newestDesktop(async () => ({ message: 'API limit' }), '0.16.1', signal), /Invalid GitHub/);
  await assert.rejects(newestDesktop(async () => { throw new Error('GitHub HTTP 403'); }, '0.16.1', signal), /403/);
  assert.equal(await runtimeNotes(async () => { throw new Error('offline'); }, '0.17.0', signal), '');
  assert.equal(await runtimeNotes(async () => ({ body: 'What changed' }), '0.17.0', signal), 'What changed');
});

// ---- the one update ----

/** The world an update happens in: what is installed, what GitHub and the registry have, and what was done. */
function world(overrides: Partial<AppUpdateDeps> = {}) {
  const views: AppUpdateView[] = [];
  const did: string[] = [];
  const prefs = { autoCheck: true, autoDownload: false };
  const w = {
    views, did, prefs, now: 1_800_000_000_000, checks: 0,
    installed: { code: '0.16.1', shell: SHELL, runtime: '0.16.1', badCode: [] } as Installed,
    running: { code: '0.16.1', runtime: '0.16.1' as string | null },
    /** The newest Desktop on GitHub, and the newest runtime on the registry. */
    desktop: null as DesktopManifest | null,
    npm: null as string | null,
    runtime: { allowed: true, pinned: false, important: false, size: 300 as number | null },
    memory: { notice: { at: 0, version: '' }, waiting: null } as UpdateMemory,
    /** Another app, or this one, put `version` on this computer. */
    runtimeHere(version: string, runs = false) {
      w.installed.runtime = version;
      if (runs) w.running.runtime = version;
      w.updates.runtimeChanged();
    },
    updates: null as unknown as AppUpdates,
    phase: () => w.updates.view().phase,
  };
  const offer = (): RuntimeOffer => ({
    allowed: w.runtime.allowed, pinned: w.runtime.pinned,
    available: w.npm && compareVersions(w.npm, w.installed.runtime ?? '0.0.0') > 0 ? { version: w.npm, size: w.runtime.size, important: w.runtime.important, minDesktop: null } : null,
  });
  w.updates = new AppUpdates({
    unavailable: null, installed: () => w.installed, running: () => w.running,
    preferences: () => prefs, save: (name, on) => { prefs[name] = on; },
    memory: { get: () => w.memory, set: (memory) => { w.memory = memory; } },
    desktop: async (current) => {
      w.checks++;
      return w.desktop && compareVersions(w.desktop.version, current) > 0 ? { manifest: w.desktop, notes: `App ${w.desktop.version}`, page: `app/${w.desktop.version}` } : null;
    },
    runtime: {
      offer, check: async () => {},
      download: async (version, progress) => { did.push(`runtime ${version}`); progress({ received: 300, total: 300, stage: 'download' }); w.installed.runtime = version; },
    },
    notes: async (version) => ({ notes: `Runtime ${version}`, page: `runtime/${version}` }),
    code: async (manifest, _signal, progress) => { did.push(`code ${manifest.version}`); progress({ received: 1000, total: 1000, stage: 'verify' }); w.installed.code = manifest.version; },
    full: async (manifest, _signal, _progress, handoff) => { did.push(`full ${manifest.version}`); handoff(); },
    confirmInstall: async (install) => { install(); return true; },
    relaunch: () => { did.push('relaunch'); }, installFull: () => { did.push('install the whole app'); },
    restartService: async (started) => { started(); did.push('restart the service'); w.running.runtime = w.installed.runtime; return true; },
    openNotes: (url) => { did.push(`open ${url}`); }, changed: (view) => { views.push(view); }, log: () => {}, now: () => w.now,
    ...overrides,
  });
  return w;
}
const settled = () => new Promise<void>((done) => setImmediate(() => setImmediate(done)));

test('only the service changed: it alone is downloaded, the app stays open, and one version is shown', async () => {
  const w = world();
  try {
    w.npm = '0.17.0';
    await w.updates.check(true);
    const { release, phase, current } = w.updates.view();
    assert.deepEqual([phase, current, release], ['available', '0.16.1', { version: '0.17.0', parts: ['runtime'], size: 300, restart: 'service', important: false, page: 'runtime/0.17.0', notes: 'Runtime 0.17.0' }]);
    assert.deepEqual(w.did, [], 'nothing is downloaded unasked');
    w.updates.download();
    await settled();
    assert.equal(w.phase(), 'ready');
    assert.equal(newestStaged(w.updates.view()), true);
    assert.equal(await w.updates.install(), true);
    assert.deepEqual(w.did, ['runtime 0.17.0', 'restart the service']);
    const done = w.updates.view();
    assert.deepEqual([done.phase, done.current, done.release, done.staged], ['current', '0.17.0', null, null]);
  } finally { w.updates.close(); }
});

test('the service takes the update by itself once it is idle: nothing is left to finish', async () => {
  const w = world();
  try {
    w.npm = '0.17.0';
    await w.updates.check();
    w.updates.download();
    await settled();
    w.runtimeHere('0.17.0', true);
    assert.deepEqual([w.phase(), w.updates.view().staged], ['current', null]);
    assert.equal(await w.updates.install(), false);
  } finally { w.updates.close(); }
});

test('the app changed too: the runtime first, then the code, one progress, one restart of the app', async () => {
  const w = world();
  try {
    Object.assign(w, { npm: '0.17.0', desktop: manifestOf('0.17.0') });
    await w.updates.check();
    assert.deepEqual([w.updates.view().release?.parts, w.updates.view().release?.size, w.updates.view().release?.notes], [['runtime', 'code'], 1300, 'App 0.17.0']);
    w.updates.download();
    await settled();
    assert.equal(w.phase(), 'ready');
    const totals = w.views.filter((view) => view.progress).map((view) => [view.progress!.received, view.progress!.total, view.progress!.cancel]);
    assert.deepEqual(totals.at(0), [0, 1300, false]);
    assert.ok(totals.some(([received, total]) => received === 300 && total === 1300));
    assert.deepEqual(totals.at(-1), [1300, 1300, false]);
    // The service moves first: until the restart the app still says the version it was.
    w.runtimeHere('0.17.0', true);
    assert.deepEqual([w.phase(), w.updates.view().current, w.updates.view().staged?.restart], ['ready', '0.16.1', 'app']);
    assert.equal(await w.updates.install(), true);
    assert.equal(w.phase(), 'installing');
    assert.deepEqual(w.did, ['runtime 0.17.0', 'code 0.17.0', 'relaunch']);
  } finally { w.updates.close(); }
});

test('the whole app only when the shell changed, and then no runtime beside it', async () => {
  const w = world();
  try {
    Object.assign(w, { npm: '0.17.0', desktop: manifestOf('0.17.0', { shell: '9'.repeat(64) }) });
    await w.updates.check();
    w.updates.download();
    await settled();
    assert.equal(w.phase(), 'ready');
    // In place: another is not downloaded over it. From there what came out since is small.
    w.desktop = manifestOf('0.18.0', { shell: '9'.repeat(64) });
    const { checks } = w;
    await w.updates.check(true);
    assert.deepEqual([w.checks, w.phase(), w.updates.view().release?.version], [checks, 'ready', '0.17.0']);
    await w.updates.install();
    assert.deepEqual(w.did, ['full 0.17.0', 'install the whole app']);
  } finally { w.updates.close(); }
});

test('another app updated the service first: nothing is downloaded by itself, and only the code is left', async () => {
  const w = world();
  try {
    w.desktop = manifestOf('0.17.0');
    w.runtimeHere('0.17.0', true);
    await w.updates.check();
    assert.deepEqual([w.phase(), w.updates.view().release?.parts, w.updates.view().current], ['available', ['code'], '0.16.1']);
    await settled();
    assert.deepEqual(w.did, []);
  } finally { w.updates.close(); }
});

test('the registry is behind: the app waits for its runtime, and after a day takes the whole app', async () => {
  const w = world();
  try {
    w.desktop = manifestOf('0.17.0');
    await w.updates.check(true);
    assert.deepEqual([w.phase(), w.updates.view().release], ['current', null]);
    assert.deepEqual(w.memory.waiting, { version: '0.17.0', at: w.now });
    w.now += RUNTIME_WAIT_MS - 1;
    await w.updates.check();
    assert.equal(w.phase(), 'current');
    // The registry has it: found by the daemon's own check just as well.
    w.npm = '0.17.0';
    w.updates.runtimeChanged();
    assert.deepEqual(w.updates.view().release?.parts, ['runtime', 'code']);
    assert.equal(w.memory.waiting, null);
    w.npm = null;
    w.memory = { ...w.memory, waiting: { version: '0.17.0', at: w.now - RUNTIME_WAIT_MS } };
    await w.updates.check();
    assert.deepEqual(w.updates.view().release?.parts, ['full']);
  } finally { w.updates.close(); }
});

test('a new version is brought up once a day at most; Settings and a check of the person\'s always say it', async () => {
  const w = world();
  try {
    w.npm = '0.17.0';
    await w.updates.check();
    assert.equal(hasAppUpdate(w.updates.view()), true);
    assert.equal(w.memory.notice.version, '0.17.0');
    w.updates.download();
    await settled();
    await w.updates.install();
    // Three hours later there is another.
    w.now += DAY / 8;
    w.npm = '0.18.0';
    await w.updates.check();
    assert.deepEqual([w.phase(), w.updates.view().quiet, hasAppUpdate(w.updates.view()), w.updates.view().release?.version], ['available', true, false, '0.18.0']);
    assert.equal(w.views.filter((view) => view.phase === 'checking').at(-1)?.release, null, 'nothing flashes while it is checked');
    // Asked for, it is said, and stays when a newer one takes its place.
    await w.updates.check(true);
    assert.equal(hasAppUpdate(w.updates.view()), true);
    w.npm = '0.19.0';
    await w.updates.check();
    assert.deepEqual([hasAppUpdate(w.updates.view()), w.updates.view().release?.version], [true, '0.19.0']);
    assert.equal(w.memory.notice.version, '0.18.0', 'the same notice');
  } finally { w.updates.close(); }
  // The app starts again within the day: a version not brought up yet stays quiet until the day is over.
  const again = world();
  try {
    Object.assign(again, { npm: '0.20.0', memory: { notice: { at: again.now - DAY / 2, version: '0.19.0' }, waiting: null } });
    await again.updates.check();
    assert.equal(again.updates.view().quiet, true);
    again.now += DAY / 2;
    await again.updates.check();
    assert.equal(hasAppUpdate(again.updates.view()), true);
  } finally { again.updates.close(); }
});

test('an update asked for in Settings on a day that had its notice is the person\'s to see through', async () => {
  const w = world();
  try {
    Object.assign(w, { npm: '0.17.0', memory: { notice: { at: w.now - DAY / 2, version: '0.16.1' }, waiting: null } });
    await w.updates.check();
    assert.deepEqual([w.phase(), w.updates.view().quiet], ['available', true]);
    w.updates.download(true);
    assert.equal(hasAppUpdate(w.updates.view()), true, 'its progress is shown');
    await settled();
    assert.deepEqual([w.phase(), hasAppUpdate(w.updates.view())], ['ready', true]);
    assert.deepEqual(w.memory.notice, { at: w.now, version: '0.17.0' });
  } finally { w.updates.close(); }
});

test('the service\'s update that was downloaded before, here or by another app, is offered to be finished', async () => {
  const w = world();
  try {
    w.installed.runtime = '0.17.0';
    await w.updates.check();
    const { phase, current, staged, release } = w.updates.view();
    assert.deepEqual([phase, current, staged?.version, staged?.parts, staged?.restart], ['ready', '0.16.1', '0.17.0', ['runtime'], 'service']);
    assert.equal(release?.notes, 'Runtime 0.17.0');
    assert.equal(hasAppUpdate(w.updates.view()), true);
    assert.equal(await w.updates.install(), true);
    assert.deepEqual(w.did, ['restart the service'], 'nothing is downloaded for it');
    assert.deepEqual([w.phase(), w.updates.view().current], ['current', '0.17.0']);
  } finally { w.updates.close(); }
  // Where the service's updates are off it is not this app's to bring up.
  const off = world();
  try {
    off.installed.runtime = '0.17.0';
    off.runtime.allowed = false;
    await off.updates.check();
    assert.deepEqual([off.phase(), off.updates.view().release], ['current', null]);
  } finally { off.updates.close(); }
});

test('an important update is brought up at once', async () => {
  for (const important of ['app', 'runtime']) {
    const w = world();
    try {
      w.memory = { notice: { at: w.now - 1000, version: '0.16.9' }, waiting: null };
      w.npm = '0.18.0';
      if (important === 'app') w.desktop = manifestOf('0.18.0', { importantSince: '0.17.0' });
      else w.runtime.important = true;
      await w.updates.check();
      assert.deepEqual([w.updates.view().quiet, w.updates.view().release?.important], [false, true], important);
    } finally { w.updates.close(); }
  }
});

test('checks deduplicate; those by themselves respect the delay, the interval and the setting', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const w = world();
  try {
    w.updates.start();
    t.mock.timers.tick(FIRST_CHECK_MS - 1);
    assert.equal(w.checks, 0);
    t.mock.timers.tick(1);
    assert.equal(w.checks, 1);
    assert.equal(w.updates.check(), w.updates.check());
    await w.updates.check();
    assert.equal(w.checks, 1);
    t.mock.timers.tick(CHECK_INTERVAL_MS);
    await w.updates.check();
    assert.equal(w.checks, 2);
    w.updates.setPreference('autoCheck', false);
    t.mock.timers.tick(CHECK_INTERVAL_MS);
    assert.equal(w.checks, 2);
    w.updates.setPreference('autoCheck', true);
    assert.equal(w.checks, 3);
    await w.updates.check();
  } finally { w.updates.close(); }
});

test('automatic downloads, off unless turned on, take what is found and stop at the restart', async () => {
  const w = world();
  try {
    Object.assign(w, { npm: '0.17.0', desktop: manifestOf('0.17.0') });
    await w.updates.check();
    assert.deepEqual(w.did, []);
    w.updates.setPreference('autoDownload', true);
    await settled();
    assert.deepEqual([w.phase(), w.did], ['ready', ['runtime 0.17.0', 'code 0.17.0']]);
  } finally { w.updates.close(); }
});

test('a part that fails keeps what is done: the next try downloads only the rest', async () => {
  let fail = true;
  const w = world({
    code: async (manifest) => { if (fail) throw new Error('signature'); w.installed.code = manifest.version; },
  });
  try {
    Object.assign(w, { npm: '0.17.0', desktop: manifestOf('0.17.0') });
    await w.updates.check();
    w.updates.download();
    await settled();
    assert.deepEqual([w.phase(), w.updates.view().error, w.updates.view().release?.parts], ['error', 'signature', ['code']]);
    assert.equal(hasAppUpdate(w.updates.view()), true);
    fail = false;
    w.updates.download();
    await settled();
    assert.deepEqual([w.phase(), w.did, w.updates.view().staged?.restart], ['ready', ['runtime 0.17.0'], 'app']);
  } finally { w.updates.close(); }
});

test('one source that does not answer does not hide what the other has; with nothing found it is an error', async () => {
  const offline = async () => { throw new Error('offline'); };
  const w = world({ desktop: offline });
  try {
    await w.updates.check();
    assert.deepEqual([w.phase(), w.updates.view().error, w.updates.view().checkedAt, hasAppUpdate(w.updates.view())], ['error', 'offline', null, false]);
    w.npm = '0.17.0';
    await w.updates.check();
    assert.deepEqual([w.phase(), w.updates.view().release?.parts], ['available', ['runtime']]);
  } finally { w.updates.close(); }
});

test('a download of the app can be cancelled, and late progress of it is ignored; the service\'s own goes on', async () => {
  let report: ((value: { received: number; total: number; stage: 'download' }) => void) | null = null;
  const w = world({
    code: (_manifest, signal, progress) => new Promise((_done, failed) => {
      report = progress;
      progress({ received: 10, total: 1000, stage: 'download' });
      signal.addEventListener('abort', () => failed(signal.reason));
    }),
  });
  try {
    Object.assign(w, { npm: '0.17.0', desktop: manifestOf('0.17.0') });
    await w.updates.check();
    w.updates.download();
    assert.equal(w.updates.cancel(), false, 'the service downloads');
    await settled();
    assert.deepEqual([w.updates.view().progress?.received, w.updates.view().progress?.cancel], [310, true]);
    assert.equal(w.updates.cancel(), true);
    report!({ received: 900, total: 1000, stage: 'download' });
    await settled();
    const view = w.updates.view();
    assert.deepEqual([view.phase, view.progress, view.error, view.release?.parts], ['available', null, null, ['code']]);
  } finally { w.updates.close(); }
});

test('a newer update beside one that waits for its restart: both can be finished, and with one restart', async () => {
  const w = world();
  try {
    Object.assign(w, { npm: '0.17.0', desktop: manifestOf('0.17.0') });
    await w.updates.check();
    w.updates.download();
    await settled();
    w.npm = '0.18.0';
    await w.updates.check(true);
    const view = w.updates.view();
    assert.deepEqual([view.phase, view.release?.version, view.release?.parts, view.staged?.version, newestStaged(view)], ['available', '0.18.0', ['runtime'], '0.17.0', false]);
    w.updates.download();
    await settled();
    assert.deepEqual([w.phase(), w.updates.view().staged?.version, w.updates.view().staged?.restart], ['ready', '0.18.0', 'app']);
    await w.updates.install();
    assert.equal(w.did.at(-1), 'relaunch');
  } finally { w.updates.close(); }
});

test('the person keeps their unsaved work: the update stays in place, and is asked about once', async () => {
  for (const restart of ['app', 'service'] as const) {
    let asked = 0;
    let answer!: (yes: boolean) => void;
    const guard = () => new Promise<boolean>((done) => { asked++; answer = done; });
    const w = world({ confirmInstall: guard, restartService: guard });
    try {
      w.npm = '0.17.0';
      if (restart === 'app') w.desktop = manifestOf('0.17.0');
      await w.updates.check();
      w.updates.download();
      await settled();
      const first = w.updates.install();
      assert.equal(await w.updates.install(), false);
      answer(false);
      assert.equal(await first, false);
      assert.deepEqual([asked, w.phase(), w.updates.view().staged?.version], [1, 'ready', '0.17.0'], restart);
    } finally { w.updates.close(); }
  }
});

test('a service that comes back on the old version, and an installer that fails, are said', async () => {
  const w = world({ restartService: async (started) => { started(); return true; } });
  try {
    w.npm = '0.17.0';
    await w.updates.check();
    w.updates.download();
    await settled();
    assert.equal(await w.updates.install(), false);
    assert.deepEqual([w.phase(), w.updates.view().staged?.version], ['error', '0.17.0']);
    assert.match(w.updates.view().error!, /came back on 0\.16\.1/);
  } finally { w.updates.close(); }
  const full = world();
  try {
    full.desktop = manifestOf('0.17.0', { code: null });
    await full.updates.check();
    full.updates.download();
    await settled();
    await full.updates.install();
    full.updates.failed(new Error('not writable'));
    assert.deepEqual([full.phase(), full.updates.view().staged, full.updates.view().release?.version], ['error', null, '0.17.0']);
  } finally { full.updates.close(); }
});

test('what the updates remember survives a restart of the app, and a file that is not ours is never', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oa-update-memory-'));
  try {
    const file = join(dir, 'app', 'updates.json');
    const empty: UpdateMemory = { notice: { at: 0, version: '' }, waiting: null };
    assert.deepEqual(updateMemory(file).get(), empty);
    const memory: UpdateMemory = { notice: { at: 5, version: '0.17.0' }, waiting: { at: 7, version: '0.18.0' } };
    updateMemory(file).set(memory);
    assert.deepEqual(updateMemory(file).get(), memory);
    for (const text of ['{', '[]', '{"notice":{"at":"5","version":"0.17.0"},"waiting":{"at":-1,"version":"0.18.0"}}', '{"notice":{"at":5,"version":"x"}}']) {
      writeFileSync(file, text);
      assert.deepEqual(updateMemory(file).get(), empty, text);
    }
    assert.equal(readFileSync(file, 'utf8').includes('"x"'), true, 'reading writes nothing');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('where the app updates itself, the page has that one offer and draws no panel for it', async () => {
  const { appUpdates, appUpdateState, runtimeLine } = await import('../renderer/src/service.ts');
  assert.equal(updatesWithApp(null), false);
  assert.equal(updatesWithApp({ unavailable: null }), true);
  assert.equal(updatesWithApp({ unavailable: 'platform' }), false);
  const f = world();
  f.npm = '0.17.0';
  try {
    let opened = 0;
    const page = appUpdates({ get: () => f.updates.view(), subscribe: () => () => {}, t: (key, params) => `${key} ${params?.version ?? ''}`.trim(), open: () => { opened++; } });
    assert.equal(page.quiet, true);
    assert.deepEqual(page.getSnapshot().updates, []);
    await f.updates.check();
    assert.deepEqual(page.getSnapshot().updates, [{ name: 'Open Artifacts', version: '0.16.1', latest: '0.17.0' }]);
    assert.equal(page.getSnapshot(), page.getSnapshot(), 'the same snapshot while nothing changed');
    assert.equal(page.t('available', { version: '0.17.0' }), 'appUpdate.notice.available 0.17.0');
    assert.deepEqual(appUpdateState({ ...f.updates.view(), quiet: true }).updates, [], 'not before its day');
    page.start();
    assert.equal(opened, 1);
    assert.deepEqual(appUpdateState(null).updates, []);
    // Check failures stay checkError (not download failure); ready surfaces as pending + restart.
    const checkErr = appUpdateState({ ...f.updates.view(), phase: 'error', release: null, error: 'offline' });
    assert.equal(checkErr.checkError, 'offline');
    assert.equal(checkErr.phase, 'idle');
    assert.equal(checkErr.failure, null);
    const staged = f.updates.view().release;
    for (const phase of ['ready', 'checking'] as const) {
      const ready = appUpdateState({ ...f.updates.view(), phase, staged });
      assert.equal(ready.phase, 'done');
      assert.equal(ready.restart, true);
      assert.equal(ready.pending, '0.17.0');
      assert.deepEqual(ready.updates, []);
      assert.equal(ready.canCheck, phase === 'ready');
    }
    // A newer one beside it is the offer again.
    const newer = appUpdateState({ ...f.updates.view(), staged, release: { ...staged!, version: '0.18.0' } });
    assert.equal(newer.pending, null);
    assert.equal(newer.updates[0]?.latest, '0.18.0');
    const ready = appUpdateState({ ...f.updates.view(), phase: 'ready', staged });
    assert.deepEqual(ready.policy, { mode: 'prompt', editable: true });
    assert.deepEqual(appUpdateState({ ...f.updates.view(), autoCheck: true, autoDownload: true }).policy, { mode: 'auto', editable: true });
    assert.deepEqual(appUpdateState({ ...f.updates.view(), autoCheck: false, autoDownload: false }).policy, { mode: 'bundled', editable: true });
  } finally { f.updates.close(); }
  // The service panel does not offer the runtime by itself then.
  const runtime = { policy: { update: 'prompt', source: 'default' }, available: '0.17.0', check: { at: '', available: '0.17.0', error: null }, pending: null, pin: null, unreadable: null } as never;
  assert.equal(runtimeLine(key => key, runtime, true), 'runtime.withApp');
  assert.match(runtimeLine(key => key, runtime), /runtime\.available/);
  // A build that does not update itself: what needs a newer app is not offered, and the line says why.
  assert.match(runtimeLine(key => key, { ...(runtime as object), available: null, needsDesktop: '0.18.0' } as typeof runtime), /runtime\.needsDesktop/);
});

test('development/ad hoc/unsupported/test builds never check or install; shutdown aborts in-flight checks', async () => {
  assert.equal(updateAvailability(true, true, false, 'darwin', 'arm64'), null);
  assert.equal(updateAvailability(false, true, false, 'darwin', 'arm64'), 'development');
  assert.equal(updateAvailability(true, false, false, 'darwin', 'arm64'), 'development');
  assert.equal(updateAvailability(true, true, false, 'darwin', 'x64'), 'platform');
  assert.equal(updateAvailability(true, true, false, 'win32', 'x64'), 'platform');
  for (const unavailable of ['development', 'platform', 'test'] as const) {
    const f = world({ unavailable });
    f.updates.start();
    assert.throws(() => f.updates.check(), /unavailable/);
    assert.throws(() => f.updates.download(), /unavailable/);
    await assert.rejects(f.updates.install(), /unavailable/);
    f.updates.runtimeChanged();
    assert.deepEqual([f.checks, f.views], [0, []]);
    f.updates.close();
  }
  const f = world({ desktop: (_current, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))) });
  const checking = f.updates.check();
  f.updates.close();
  await checking;
  assert.equal(f.views.length, 1, 'no late state pushed after shutdown');
});
