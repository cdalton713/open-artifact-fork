/**
 * The names of before the rename (`src/legacy.ts`): what an app updated from Open Artifact 0.19.x finds on disk and
 * keeps using. Each rule in folders of the test's own (no Electron): Electron's folder renamed before anything opens it
 * (or left, and why), the partitions, the keychain item a session folder keeps, the links of the old scheme, the
 * install folder of before as Electron's helpers see it, and the update a release carries for 0.19.x apps, checked
 * against the update check 0.19.2 shipped (`test/lib/app-update-feed-0.19.2.ts`, verbatim).
 */
import assert from 'node:assert/strict';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import * as shipped from './lib/app-update-feed-0.19.2.ts';
import * as until0434 from './lib/app-update-feed-0.43.4.ts';
import { UPDATE_FEED, updateFeed, validateFeed } from '../src/app-update-feed.ts';
import { daemonHostGone } from '../src/daemon-host.ts';
import { installDirOf } from '../src/installed-apps.ts';
import {
  adoptLegacyPartitions,
  adoptLegacyUserData,
  desktopUserDataOf,
  instanceRunsIn,
  LEGACY_UPDATE_FEED,
  legacyAppNameOf,
  legacyDesktopBundles,
  legacyInstallDirOf,
  legacyUpdateFeed,
  legacyUpdateZipOf,
  legacyUserDataOf,
  partitionDirOf,
  SAFE_STORAGE_FILE,
  safeStorageName,
  useSafeStorageName,
} from '../src/legacy.ts';
import { isLink, linkedArtifact, opensOf, SCHEMES } from '../src/links.ts';
import { artifactIdOf } from '../src/navigation.ts';
import { infoPlistAdditions, USAGE_DESCRIPTIONS } from '../scripts/info-plist.ts';
import { sha256, writeUpdateFeed } from '../scripts/release.ts';

const roots: string[] = [];
after(() => {
  for (const root of roots) {
    try {
      chmodSync(root, 0o755);
    } catch {
      // Gone.
    }
    rmSync(root, { recursive: true, force: true });
  }
});
/** A folder of the test's own (as a real path: macOS's /var is /private/var). */
const scratch = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'oa-legacy-')));
  roots.push(root);
  return root;
};
const HOST = 'this-mac';
const dead = () => false;
const live = () => true;

/** An Application Support folder with an Electron folder of before (its settings, a session, a crash's lock). */
function appData({ lock }: { lock?: string } = {}) {
  const root = scratch();
  const legacy = join(root, 'Open Artifact');
  mkdirSync(join(legacy, 'Partitions', 'open-artifact-pages'), { recursive: true });
  writeFileSync(join(legacy, 'settings.json'), JSON.stringify({ theme: 'dark', sidebarCollapsed: true }));
  writeFileSync(join(legacy, 'Cookies'), 'sqlite');
  if (lock) symlinkSync(lock, join(legacy, 'SingletonLock'));
  return { root, legacy, now: join(root, 'Open Artifacts') };
}

describe("Electron's folder of before the rename", () => {
  it('the old folder alone: renamed to the new one before anything opens it, a link left at the old path', () => {
    const { legacy, now } = appData();
    const choice = adoptLegacyUserData(now, { alive: dead, host: HOST });
    assert.deepEqual(choice, { userData: now, outcome: 'moved', legacy });
    assert.equal(JSON.parse(readFileSync(join(now, 'settings.json'), 'utf8')).theme, 'dark', 'the settings came along');
    assert.ok(existsSync(join(now, 'Partitions', 'open-artifact-pages')));
    assert.ok(lstatSync(legacy).isSymbolicLink());
    assert.equal(readlinkSync(legacy), 'Open Artifacts', 'a relative link: the folder can be moved with its parent');
    assert.equal(JSON.parse(readFileSync(join(legacy, 'settings.json'), 'utf8')).theme, 'dark', 'an older copy still finds its folder');
    // The next start: nothing of before (the link is not a folder of its own).
    assert.deepEqual(adoptLegacyUserData(now, { alive: dead, host: HOST }), { userData: now, outcome: 'new', legacy });
  });

  it('a lock a crash left (a dead process, or another host name) does not keep the old folder', () => {
    for (const [lock, alive] of [
      [`${HOST}-4242`, dead],
      [`another-mac-4242`, live],
    ] as const) {
      const { now } = appData({ lock });
      assert.equal(adoptLegacyUserData(now, { alive, host: HOST }).outcome, 'moved', lock);
    }
  });

  it('an app of before running in the old folder: kept as it is, used (its lock hands the start over to it)', () => {
    const { legacy, now } = appData({ lock: `${HOST}-4242` });
    const choice = adoptLegacyUserData(now, { alive: (pid) => pid === 4242, host: HOST });
    assert.deepEqual(choice, { userData: legacy, outcome: 'legacy-running', legacy });
    assert.ok(lstatSync(legacy).isDirectory() && !lstatSync(legacy).isSymbolicLink());
    assert.ok(!existsSync(now), 'nothing made under the new name');
  });

  it('a new folder with something in it: that one; the old folder is left as it is', () => {
    const { legacy, now } = appData();
    mkdirSync(now);
    writeFileSync(join(now, 'settings.json'), JSON.stringify({ theme: 'light' }));
    assert.deepEqual(adoptLegacyUserData(now, { alive: dead, host: HOST }), { userData: now, outcome: 'both', legacy });
    assert.ok(lstatSync(legacy).isDirectory() && !lstatSync(legacy).isSymbolicLink());
    assert.equal(JSON.parse(readFileSync(join(now, 'settings.json'), 'utf8')).theme, 'light');
  });

  it('an empty new folder (made by asking Electron for its default, a Finder .DS_Store at most): replaced by the old one', () => {
    const { legacy, now } = appData();
    mkdirSync(now);
    writeFileSync(join(now, '.DS_Store'), '');
    assert.deepEqual(adoptLegacyUserData(now, { alive: dead, host: HOST }), { userData: now, outcome: 'moved', legacy });
    assert.ok(existsSync(join(now, 'settings.json')));
    assert.ok(!existsSync(join(now, '.DS_Store')));
  });

  // A folder made read-only (chmod) is what makes the rename fail; Windows has no permission bits.
  const CHMOD = { skip: process.platform === 'win32' ? 'Windows has no permission bits: chmod cannot make the rename fail' : false };
  it('a rename that fails: the old folder is used as it is, and tried again at the next start', CHMOD, () => {
    const { root, legacy, now } = appData();
    chmodSync(root, 0o555);
    try {
      const choice = adoptLegacyUserData(now, { alive: dead, host: HOST });
      assert.equal(choice.outcome, 'legacy-kept');
      assert.equal(choice.userData, legacy);
      assert.match(String(choice.detail), /EACCES|EPERM/);
    } finally {
      chmodSync(root, 0o755);
    }
    assert.equal(adoptLegacyUserData(now, { alive: dead, host: HOST }).outcome, 'moved');
  });

  it('nothing of before, or another name (a development run): the folder as given', () => {
    const root = scratch();
    assert.deepEqual(adoptLegacyUserData(join(root, 'Open Artifacts')), { userData: join(root, 'Open Artifacts'), outcome: 'new', legacy: join(root, 'Open Artifact') });
    mkdirSync(join(root, 'open-artifact-desktop'));
    assert.deepEqual(adoptLegacyUserData(join(root, 'open-artifacts-desktop')), { userData: join(root, 'open-artifacts-desktop'), outcome: 'new', legacy: null });
    assert.equal(legacyUserDataOf('/x/Open Artifacts'), join('/x', 'Open Artifact'));
    assert.equal(legacyUserDataOf('/x/Open Artifact'), null);
  });

  it("the lock: Chromium's SingletonLock names a live process of this host", () => {
    const dir = scratch();
    assert.equal(instanceRunsIn(dir, { alive: live, host: HOST }), false, 'no lock');
    symlinkSync(`${HOST}-77`, join(dir, 'SingletonLock'));
    assert.equal(instanceRunsIn(dir, { alive: (pid) => pid === 77, host: HOST }), true);
    assert.equal(instanceRunsIn(dir, { alive: dead, host: HOST }), false);
    assert.equal(instanceRunsIn(dir, { alive: live, host: 'other' }), false);
  });

  it("an artifact app reads the desktop app's settings from the old folder until the desktop app renamed it", () => {
    const { legacy, now } = appData();
    assert.equal(desktopUserDataOf(now), legacy);
    adoptLegacyUserData(now, { alive: dead, host: HOST });
    assert.equal(desktopUserDataOf(now), now);
    assert.equal(desktopUserDataOf('/nowhere/Open Artifacts'), '/nowhere/Open Artifacts');
  });
});

describe('the sessions of before the rename', () => {
  it('the partitions take the new names (only where the new one is not there yet)', () => {
    const session = scratch();
    mkdirSync(partitionDirOf(session, 'persist:open-artifact-pages'), { recursive: true });
    writeFileSync(join(partitionDirOf(session, 'persist:open-artifact-pages'), 'Cookies'), 'pages');
    mkdirSync(partitionDirOf(session, 'persist:open-artifact-servers'), { recursive: true });
    mkdirSync(partitionDirOf(session, 'persist:open-artifacts-servers'), { recursive: true });
    const out = adoptLegacyPartitions(session);
    assert.deepEqual(out, { moved: ['persist:open-artifact-pages → persist:open-artifacts-pages'], failed: [] });
    assert.equal(readFileSync(join(session, 'Partitions', 'open-artifacts-pages', 'Cookies'), 'utf8'), 'pages');
    assert.deepEqual(readdirSync(join(session, 'Partitions')).sort(), ['open-artifact-servers', 'open-artifacts-pages', 'open-artifacts-servers']);
    assert.deepEqual(adoptLegacyPartitions(session), { moved: [], failed: [] }, 'once');
    assert.deepEqual(adoptLegacyPartitions(join(session, 'none')), { moved: [], failed: [] });
  });

  it('the keychain item: a folder with sessions made before keeps "Open Artifact Safe Storage", said once and kept', () => {
    const session = scratch();
    writeFileSync(join(session, 'Cookies'), 'sqlite');
    assert.deepEqual(safeStorageName(session, 'Open Artifacts'), { name: 'Open Artifact', legacy: true, written: true });
    assert.deepEqual(JSON.parse(readFileSync(join(session, SAFE_STORAGE_FILE), 'utf8')), { name: 'Open Artifact' });
    assert.deepEqual(safeStorageName(session, 'Open Artifacts'), { name: 'Open Artifact', legacy: true, written: false });
    // A development run's folder of before.
    const dev = scratch();
    mkdirSync(join(dev, 'Partitions'));
    assert.equal(safeStorageName(dev, 'open-artifacts-desktop').name, 'open-artifact-desktop');
  });

  it("the keychain item: a new or empty folder is the new name's, and stays so once it has sessions", () => {
    const session = join(scratch(), 'session');
    assert.deepEqual(safeStorageName(session, 'Open Artifacts'), { name: 'Open Artifacts', legacy: false, written: true });
    writeFileSync(join(session, 'Cookies'), 'sqlite');
    assert.deepEqual(safeStorageName(session, 'Open Artifacts'), { name: 'Open Artifacts', legacy: false, written: false });
    // A name that had no other before: its own.
    const other = scratch();
    writeFileSync(join(other, 'Cookies'), 'sqlite');
    assert.equal(safeStorageName(other, 'Something Else').name, 'Something Else');
    assert.equal(legacyAppNameOf('Open Artifacts'), 'Open Artifact');
    assert.equal(legacyAppNameOf('open-artifacts-desktop'), 'open-artifact-desktop');
    assert.equal(legacyAppNameOf('toString'), null);
  });

  it("Electron is named as before until ready (when it names the keychain item), then as now; a new folder: never", async () => {
    const fakeApp = () => {
      let ready = () => {};
      const readyAt = new Promise<void>((done) => (ready = done));
      const names: string[] = [];
      return {
        name: 'Open Artifacts',
        names,
        ready,
        setName(name: string) {
          this.name = name;
          names.push(name);
        },
        whenReady: () => readyAt,
      };
    };
    const before = scratch();
    writeFileSync(join(before, 'Cookies'), 'sqlite');
    const app = fakeApp();
    const lines: string[] = [];
    useSafeStorageName(app, before, (line) => lines.push(line));
    assert.equal(app.name, 'Open Artifact');
    assert.match(lines.join('\n'), /"Open Artifact Safe Storage"/);
    app.ready();
    await new Promise((done) => setImmediate(done));
    assert.equal(app.name, 'Open Artifacts');
    assert.deepEqual(app.names, ['Open Artifact', 'Open Artifacts']);

    const fresh = fakeApp();
    useSafeStorageName(fresh, join(scratch(), 'new'));
    fresh.ready();
    await new Promise((done) => setImmediate(done));
    assert.deepEqual(fresh.names, []);
  });
});

describe('links of before the rename', () => {
  it('open-artifact://artifact/<id> is taken as open-artifacts://artifact/<id>; any other form of it is refused', () => {
    assert.deepEqual(SCHEMES, ['open-artifacts', 'open-artifact']);
    assert.equal(linkedArtifact('open-artifact://artifact/a1'), 'a1');
    assert.equal(linkedArtifact('OPEN-ARTIFACT://artifact/a1'), 'a1');
    assert.equal(linkedArtifact('open-artifacts://artifact/a1'), 'a1');
    for (const link of ['open-artifact://type/docs', 'open-artifact://artifact/a1/x', 'open-artifact://artifact/a1?x=1', 'open-artifactss://artifact/a1'])
      assert.equal(linkedArtifact(link), null, link);
    assert.equal(isLink('open-artifact:whatever'), true);
    assert.equal(isLink('open-artifactz:whatever'), false);
    assert.deepEqual(opensOf(['open-artifact://artifact/a1', '--open', 'open-artifact://artifact/a2', 'open-artifact://type/x']), {
      refs: ['a1', 'a2'],
      installs: [],
      refused: ['open-artifact://type/x'],
    });
    assert.equal(artifactIdOf('open-artifact://artifact/a3'), 'a3');
    assert.equal(artifactIdOf('open-artifacts://artifact/a3'), 'a3');
  });

  it('a package that declares the scheme declares the old one beside it', () => {
    assert.deepEqual(infoPlistAdditions({ urlScheme: true }), {
      ...USAGE_DESCRIPTIONS,
      CFBundleURLTypes: [{ CFBundleURLName: 'dev.openartifact.desktop.link', CFBundleURLSchemes: ['open-artifacts', 'open-artifact'], CFBundleTypeRole: 'Viewer' }],
    });
  });
});

describe('the install folder and the desktop app of before the rename', () => {
  it('beside the install folder of now; the desktop app where 0.19.x put it', () => {
    assert.equal(legacyInstallDirOf(installDirOf('/Users/x')), join('/Users/x', 'Applications', 'Open Artifact Apps'));
    assert.deepEqual(legacyDesktopBundles('/Users/x'), [join('/Applications', 'Open Artifact.app'), join('/Users/x', 'Applications', 'Open Artifact.app')]);
  });

  it('a daemon running from a package gone from either install folder is restarted', () => {
    const now = '/Users/x/Applications/Open Artifacts Apps';
    const legacy = legacyInstallDirOf(now);
    const gone = { pid: 1, paths: [join(legacy, 'Plan.app', 'Contents', 'Resources', 'runtime')], marker: null };
    assert.equal(daemonHostGone(gone, now), false, 'the folder of now only');
    assert.equal(daemonHostGone(gone, [now, legacy]), true);
    assert.equal(daemonHostGone(gone, []), false);
  });
});

describe('the update of 0.19.x apps (checked with the update check 0.19.2 shipped)', () => {
  const version = '0.23.0';
  const size = 123_456_789;
  const digest = 'a'.repeat(64);
  /** A desktop release as GitHub's API lists it: its own feed and ZIP, and the bridge's. */
  const release = (assets = [UPDATE_FEED, `Open-Artifacts-${version}-darwin-arm64.zip`, LEGACY_UPDATE_FEED, legacyUpdateZipOf(version)]) => ({
    tag_name: `desktop-v${version}`,
    draft: false,
    prerelease: false,
    body: 'notes',
    assets: assets.map((name) => ({ name, state: 'uploaded', size: name.endsWith('.zip') ? size : 900 })),
  });

  it('a 0.19.2 app finds the release, reads the old feed at its old address, and takes the ZIP it names', () => {
    const found = shipped.selectRelease([release(), { ...release(), tag_name: 'v0.23.0' }], '0.19.2');
    assert.ok(found);
    assert.equal(found.version, version);
    assert.equal(found.feed, `https://github.com/JimLiu/open-artifact/releases/download/desktop-v${version}/desktop-updates-darwin-arm64.json`);
    const feed = legacyUpdateFeed(version, size, digest);
    const checked = shipped.validateFeed(feed, found);
    assert.equal(checked.releases[0].updateTo.url, `https://github.com/JimLiu/open-artifact/releases/download/desktop-v${version}/Open-Artifact-${version}-darwin-arm64.zip`);
    assert.equal(feed.releases[0].updateTo.sha256, digest);
    assert.equal(feed.releases[0].updateTo.size, size);
  });

  it('without the bridge a 0.19.2 app finds nothing in that release (it takes the newest release that has it)', () => {
    assert.equal(shipped.selectRelease([release([UPDATE_FEED, `Open-Artifacts-${version}-darwin-arm64.zip`])], '0.19.2'), null);
  });

  it('the two feeds never mix: each app takes only its own', () => {
    const ours = until0434.selectRelease([release()], '0.22.0');
    assert.ok(ours);
    assert.equal(ours.feed, `https://github.com/openartifactsai/open-artifacts/releases/download/desktop-v${version}/${UPDATE_FEED}`);
    assert.notEqual(UPDATE_FEED, LEGACY_UPDATE_FEED);
    assert.throws(() => until0434.validateFeed(legacyUpdateFeed(version, size, digest), ours), /ZIP differs/);
    // What a release publishes is what they take.
    assert.deepEqual(until0434.validateFeed(updateFeed(version, size, digest), ours), validateFeed(updateFeed(version, size, digest), { version, size }));
    const theirs = shipped.selectRelease([release()], '0.19.2');
    assert.ok(theirs);
    assert.throws(() => shipped.validateFeed(updateFeed(version, size, digest), theirs), /ZIP differs/);
  });

  it('release packaging writes the same ZIP under the old name and the old feed for it; off, neither', async () => {
    const directory = scratch();
    const zip = join(directory, `Open-Artifacts-${version}-darwin-arm64.zip`);
    writeFileSync(zip, 'signed zip bytes');
    await writeUpdateFeed(directory, version);
    const digestNow = await sha256(zip);
    assert.equal(await sha256(join(directory, legacyUpdateZipOf(version))), digestNow);
    const feed = JSON.parse(readFileSync(join(directory, LEGACY_UPDATE_FEED), 'utf8'));
    const size = Buffer.byteLength('signed zip bytes');
    assert.deepEqual(feed, legacyUpdateFeed(version, size, digestNow));
    assert.ok(shipped.validateFeed(feed, { version, size }));
    const off = scratch();
    writeFileSync(join(off, `Open-Artifacts-${version}-darwin-arm64.zip`), 'signed zip bytes');
    await writeUpdateFeed(off, version, undefined, false);
    assert.deepEqual(readdirSync(off).sort(), [`Open-Artifacts-${version}-darwin-arm64.zip`, UPDATE_FEED].sort());
  });
});

describe('variables of before the rename', () => {
  it("the app's entry adopts OPEN_ARTIFACT_* before any other module of the desktop app or an artifact app reads one", () => {
    const entry = readFileSync(new URL('../src/start.ts', import.meta.url), 'utf8');
    const imports = [...entry.matchAll(/^import\s.*?['"]([^'"]+)['"];?$/gm)].map((m) => m[1]);
    assert.equal(imports[0], './legacy-env.ts');
    const adopt = readFileSync(new URL('../src/legacy-env.ts', import.meta.url), 'utf8');
    assert.match(adopt, /^adoptLegacyEnv\(\);$/m);
  });
});
