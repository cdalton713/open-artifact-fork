import { errorInfo } from '../src/errors.ts';
import type { AppOperations, InstalledAppsOptions, InstallRecord, InstallType } from '../src/installed-app-types.ts';
import type { ArtifactSummary } from '../src/types.ts';
import { appField, present } from './lib/assertions.ts';
import type { AppPlist } from './lib/plist.ts';
interface WorldOptions {
  artifacts?: Record<string, Omit<ArtifactSummary, 'id'>>;
  types?: InstallType[];
  version?: string;
  packaged?: boolean;
  platform?: NodeJS.Platform;
  checkpoint?: InstalledAppsOptions['checkpoint'];
  randomId?: () => string;
  /** The install folder of before the rename is given to the ops and the installs (as the desktop app gives it). */
  legacy?: boolean;
}
/**
 * "Install as app" without Electron and without signing: the names (installed-apps.mjs), the records and the states,
 * an install cut short at each step and put right afterwards, two installs at once, the `Info.plist` edit (macOS's
 * `plutil` on a plist of the test's own), the guards on what may be written (installed-apps-macos.mjs), and the
 * single-artifact app's file and profile (profile.mjs).
 *
 * Every package here is a folder of the test's own in a throwaway folder; `codesign` is never run (the signature is a
 * file the fake `sign` writes), nothing is opened, and the install folder is always given.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { macosOps } from '../src/installed-apps-macos.ts';
import {
  BUNDLE_ID_PREFIX,
  checkLaunch,
  displayNameOf,
  infoPlistEdits,
  installDirOf,
  InstalledApps,
  NAME_MAX_BYTES,
  readRecords,
  recordPathOf,
  uniqueName,
} from '../src/installed-apps.ts';
import { legacyInstallDirOf } from '../src/legacy.ts';
import { artifactAppDir, bundleOfExecutable, checkArtifactApp, desktopSettingsDir, readArtifactApp, resolveArtifactAppProfile } from '../src/profile.ts';

const roots: string[] = [];
/**
 * What an install does runs only on macOS: the world's ops are macOS's own (`plutil` and `xattr` on the package, and
 * `plutil` to read an `Info.plist` back), and a package is placed by renaming it onto an empty folder of its name,
 * which Windows refuses (EPERM). The names, the guards and the paths are checked everywhere.
 */
const INSTALLS = { skip: process.platform === 'darwin' ? false : "an install runs macOS's own tools (plutil, xattr) and renames a package onto an empty folder" };
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDisplayName</key><string>Open Artifacts</string>
  <key>CFBundleExecutable</key><string>Open Artifacts</string>
  <key>CFBundleIconFile</key><string>electron.icns</string>
  <key>CFBundleIdentifier</key><string>dev.openartifact.desktop</string>
  <key>CFBundleName</key><string>Open Artifacts</string>
  <key>CFBundleShortVersionString</key><string>0.0.0</string>
  <key>CFBundleURLTypes</key><array><dict><key>CFBundleURLSchemes</key><array><string>open-artifacts</string></array></dict></array>
  <key>ElectronAsarIntegrity</key><dict><key>Resources/app.asar</key><dict><key>algorithm</key><string>SHA256</string><key>hash</key><string>abc</string></dict></dict>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
</dict>
</plist>
`;
const plistJson = (file: string) => JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' })) as AppPlist;

/**
 * A world of the test's own: a HOME with the template package (the "desktop app") and its type icons, an install
 * folder in HOME, an Open Artifacts home with records, a library of artifacts, and the ops (macOS's real ones for
 * everything but the copy, which is a plain copy, and the signature, which is a file).
 */
function world({
  artifacts = {},
  types = [{ id: 'docs' }, { id: 'remote-thing', remote: true }],
  version = '1.0.0+0.14.6',
  packaged = true,
  platform = 'darwin',
  checkpoint,
  randomId,
  legacy = false,
}: WorldOptions = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'oa-apps-')));
  roots.push(root);
  const userHome = join(root, 'home');
  const home = join(root, 'oa');
  const template = join(root, 'dist', 'Open Artifacts.app');
  const icons = join(root, 'dist', 'app-icons');
  for (const dir of [userHome, home, join(template, 'Contents', 'MacOS'), join(template, 'Contents', 'Resources'), icons]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(template, 'Contents', 'Info.plist'), PLIST);
  writeFileSync(join(template, 'Contents', 'MacOS', 'Open Artifacts'), '#!/bin/sh\n');
  writeFileSync(join(template, 'Contents', 'Resources', 'electron.icns'), 'icon');
  for (const name of ['docs', 'default']) writeFileSync(join(icons, `${name}.icns`), `icon:${name}`);
  const installDir = installDirOf(userHome);
  const legacyDir = legacyInstallDirOf(installDir);
  const legacyDirs = legacy ? [legacyDir] : [];
  const logs: string[] = [];
  const log = (line: string) => logs.push(line);
  const real = macosOps({ installDir, legacyInstallDirs: legacyDirs, iconsDir: icons, testMode: true, log, userHome, accountHome: join(root, 'not-this') });
  const signed = new Set();
  const ops: AppOperations & { installDir: string } = {
    ...real,
    copyBundle(from: string, dest) {
      if (existsSync(dest)) throw Object.assign(new Error('exists'), { code: 'EEXIST' });
      cpSync(from, dest, { recursive: true });
    },
    sign(bundle: string) {
      writeFileSync(join(bundle, 'Contents', 'signature'), JSON.stringify(real.readManifest(bundle)));
    },
    verify(bundle: string) {
      try {
        return readFileSync(join(bundle, 'Contents', 'signature'), 'utf8') === JSON.stringify(real.readManifest(bundle));
      } catch {
        return false;
      }
    },
    launch: real.launch,
    // Never the person's preferences from a unit test: what would be forgotten is only noted.
    forgetDefaults(bundleId) {
      forgotten.push(bundleId);
      return true;
    },
  };
  const forgotten: string[] = [];
  const library = {
    async record(id: string) {
      const found = artifacts[id];
      if (!found) throw Object.assign(new Error(`no artifact ${id}`), { status: 404 });
      return { id, ...found };
    },
    async types() {
      return { types };
    },
  };
  let n = 0;
  const make = (extra: Partial<InstalledAppsOptions> = {}) =>
    new InstalledApps({
      home,
      installDir,
      legacyDirs,
      template: { bundlePath: template, executable: join(template, 'Contents', 'MacOS', 'Open Artifacts'), version: () => version },
      packaged,
      platform,
      library,
      ops,
      checkpoint,
      log,
      randomId: randomId ?? (() => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`),
      ...extra,
    });
  return { root, userHome, home, template, icons, installDir, legacyDir, logs, ops, real, library, signed, forgotten, apps: make(), make };
}
const appsIn = (dir: string) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => name.endsWith('.app'))
        .sort()
    : [];

describe('install as app: names', () => {
  it('a title made into an app name: NFC, / and : replaced, control characters and leading dots dropped, spaces made one', () => {
    assert.equal(displayNameOf('季度复盘'), '季度复盘');
    assert.equal(displayNameOf('  Q3 / Q4:  plan  '), 'Q3 - Q4- plan');
    assert.equal(displayNameOf('a\u0000b\u0007c\nd'), 'abc d');
    assert.equal(displayNameOf('...hidden'), 'hidden');
    assert.equal(displayNameOf('Café'), 'Café');
    assert.equal(displayNameOf('Café').length, 4);
  });

  it('nothing left: the type\'s name, else "Artifact"', () => {
    assert.equal(displayNameOf('', 'Docs'), 'Docs');
    assert.equal(displayNameOf('  ...  ', 'Docs'), 'Docs');
    assert.equal(displayNameOf(null), 'Artifact');
    assert.equal(displayNameOf('/', ''), '-');
    assert.equal(displayNameOf('\u0001', ''), 'Artifact');
  });

  it('a long name is cut on a whole character, within the byte budget', () => {
    const name = displayNameOf('汉'.repeat(200));
    assert.ok(Buffer.byteLength(name) <= NAME_MAX_BYTES);
    assert.equal(name, '汉'.repeat(Math.floor(NAME_MAX_BYTES / 3)));
    // A family emoji is one character of 25 bytes: never cut in half.
    const family = '👨‍👩‍👧‍👦';
    const cut = displayNameOf(family.repeat(20));
    assert.ok(Buffer.byteLength(cut) <= NAME_MAX_BYTES);
    assert.equal(cut, family.repeat(Math.floor(NAME_MAX_BYTES / Buffer.byteLength(family))));
    assert.ok(Buffer.byteLength(`${cut} (99).app`) <= 255);
  });

  it('a name taken (letter case and Unicode form ignored) gets (2), (3)…', () => {
    assert.equal(uniqueName('Plan', []), 'Plan');
    assert.equal(uniqueName('Plan', ['plan']), 'Plan (2)');
    assert.equal(uniqueName('Plan', ['Plan', 'PLAN (2)']), 'Plan (3)');
    assert.equal(uniqueName('Café', ['Café']), 'Café (2)');
  });
});

describe('install as app: Info.plist and the package', () => {
  it('only the display name, the bundle id and the icon change; the name, the executable and every other key stay', INSTALLS, () => {
    const w = world();
    const bundle = join(w.installDir, '.staging', 'x.app');
    mkdirSync(join(bundle, 'Contents'), { recursive: true });
    writeFileSync(join(bundle, 'Contents', 'Info.plist'), PLIST);
    const before = plistJson(join(bundle, 'Contents', 'Info.plist'));
    w.real.editInfoPlist(bundle, infoPlistEdits({ displayName: '季度复盘 "Q3"', bundleId: `${BUNDLE_ID_PREFIX}abc` }));
    const after = plistJson(join(bundle, 'Contents', 'Info.plist'));
    assert.equal(after.CFBundleDisplayName, '季度复盘 "Q3"');
    assert.equal(after.CFBundleIdentifier, 'dev.openartifact.app.abc');
    assert.equal(after.CFBundleIconFile, 'AppIcon.icns');
    assert.equal(after.CFBundleURLTypes, undefined, 'a copy declares no URL scheme');
    assert.equal(after.CFBundleName, 'Open Artifacts');
    assert.equal(after.CFBundleExecutable, 'Open Artifacts');
    const keep = { ...before };
    for (const key of ['CFBundleDisplayName', 'CFBundleIdentifier', 'CFBundleIconFile', 'CFBundleURLTypes']) delete keep[key];
    for (const [key, value] of Object.entries(keep)) assert.deepEqual(after[key], value, key);
  });

  it("writes nothing outside the install folder, nor an install folder outside HOME, nor (test mode) in the account's own home", () => {
    const w = world();
    assert.throws(() => w.real.editInfoPlist(w.template, []), /refused/);
    assert.throws(() => w.real.remove(w.template), /refused/);
    assert.throws(() => w.real.remove(w.installDir), /refused/);
    assert.throws(() => w.real.remove(join(w.installDir, '..', 'x.app')), /refused/);
    assert.throws(() => w.real.place(join(w.installDir, '.staging', 'a.app'), join(w.userHome, 'a.app')), /refused/);
    const outside = macosOps({
      installDir: join(w.root, 'Applications', 'Open Artifacts Apps'),
      iconsDir: w.icons,
      testMode: true,
      userHome: w.userHome,
      accountHome: join(w.root, 'nobody'),
    });
    assert.throws(() => outside.prepareDir(join(w.root, 'Applications', 'Open Artifacts Apps', '.staging')), /not inside the home/);
    const own = macosOps({ installDir: w.installDir, iconsDir: w.icons, testMode: true, userHome: w.userHome, accountHome: w.userHome });
    assert.throws(() => own.prepareDir(join(w.installDir, '.staging')), /HOME of its own/);
  });

  it('places a package only where nothing is: not over a file, a package, or a name in another letter case', INSTALLS, () => {
    const w = world();
    const staging = join(w.installDir, '.staging');
    w.real.prepareDir(staging);
    const temp = join(staging, 'a.app');
    mkdirSync(join(temp, 'Contents'), { recursive: true });
    mkdirSync(join(w.installDir, 'Taken.app'));
    writeFileSync(join(w.installDir, 'Taken.app', 'x'), '');
    assert.throws(() => w.real.place(temp, join(w.installDir, 'Taken.app')), { code: 'EEXIST' });
    assert.throws(() => w.real.place(temp, join(w.installDir, 'taken.app')), { code: 'EEXIST' });
    assert.ok(existsSync(join(w.installDir, 'Taken.app', 'x')), 'what was there is left as it was');
    w.real.place(temp, join(w.installDir, 'Mine.app'));
    assert.ok(existsSync(join(w.installDir, 'Mine.app', 'Contents')));
    assert.ok(!existsSync(temp));
  });

  it('a rename onto a folder that is not empty fails (what placing relies on)', INSTALLS, () => {
    const w = world();
    const a = join(w.root, 'a');
    const b = join(w.root, 'b');
    mkdirSync(a);
    mkdirSync(b);
    writeFileSync(join(b, 'x'), '');
    assert.throws(
      () => renameSync(a, b),
      (error) => errorInfo(error).code === 'ENOTEMPTY' || errorInfo(error).code === 'EEXIST',
    );
  });

  it('nothing is opened in test mode: launch says skipped', async () => {
    const w = world();
    assert.equal(await w.real.launch(join(w.installDir, 'x.app')), 'skipped');
    assert.match(w.logs.join('\n'), /test mode: not opened/);
  });
});

describe('install as app: states and installs', () => {
  const docs = { a1: { title: '季度复盘', type: 'docs', root: '/tmp/a1' } };

  it('unavailable: a development run, another system, not in the library, no folder, a remote type', async () => {
    assert.deepEqual(await world({ artifacts: docs, packaged: false }).apps.state('a1'), { state: 'unavailable', reason: 'not-packaged' });
    assert.deepEqual(await world({ artifacts: docs, platform: 'linux' }).apps.state('a1'), { state: 'unavailable', reason: 'not-macos' });
    assert.deepEqual(await world({ artifacts: docs }).apps.state('nope'), { state: 'unavailable', reason: 'not-found' });
    assert.deepEqual(await world({ artifacts: { a1: { ...docs.a1, folderMissing: true } } }).apps.state('a1'), {
      state: 'unavailable',
      reason: 'folder-missing',
    });
    assert.deepEqual(await world({ artifacts: { r: { title: 'R', type: 'remote-thing' } } }).apps.state('r'), { state: 'unavailable', reason: 'remote-type' });
  });

  it('available, then installed: the package, its Info.plist, icon and artifact-app.json, the record', INSTALLS, async () => {
    const w = world({ artifacts: docs });
    assert.deepEqual(await w.apps.state('a1'), { state: 'available', suggestedName: '季度复盘', needsCopy: false, installDir: w.installDir });
    const out = await w.apps.install('a1', { confirmedName: '季度复盘' });
    assert.equal(out.launch, 'skipped');
    assert.ok(out.state.state === 'installed');
    assert.equal(out.state.displayName, '季度复盘');
    assert.equal(out.state.stale, false);
    const bundle = join(w.installDir, '季度复盘.app');
    assert.deepEqual(appsIn(w.installDir), ['季度复盘.app']);
    assert.deepEqual(readdirSync(join(w.installDir, '.staging')), [], 'nothing left in the staging folder');
    const info = plistJson(join(bundle, 'Contents', 'Info.plist'));
    assert.equal(info.CFBundleIdentifier, `${BUNDLE_ID_PREFIX}${out.state.installId}`);
    assert.equal(info.CFBundleDisplayName, '季度复盘');
    assert.equal(info.CFBundleName, 'Open Artifacts');
    assert.equal(readFileSync(join(bundle, 'Contents', 'Resources', 'AppIcon.icns'), 'utf8'), 'icon:docs');
    assert.deepEqual(w.real.readManifest(bundle), {
      schemaVersion: 1,
      installId: out.state.installId,
      artifactId: 'a1',
      home: w.home,
      templateVersion: '1.0.0+0.14.6',
    });
    const [{ record }] = readRecords(w.home);
    assert.equal(record.phase, 'installed');
    assert.equal(record.bundlePath, bundle);
    assert.equal(record.templatePath, w.template);
    assert.equal(record.tempPath, undefined);
    assert.equal(record.cloned, true, 'the test folder is on APFS: cloned');
    assert.deepEqual(await w.apps.state('a1'), {
      state: 'installed',
      installId: out.state.installId,
      displayName: '季度复盘',
      bundlePath: bundle,
      stale: false,
      running: false,
    });
    assert.deepEqual(checkLaunch({ manifest: present(w.real.readManifest(bundle)), bundlePath: bundle }), { ok: true, record });
  });

  it('a type with no icon of its own gets the default one', INSTALLS, async () => {
    const w = world({ artifacts: { b: { title: 'Board', type: 'whiteboard' } }, types: [{ id: 'whiteboard' }] });
    await w.apps.install('b');
    assert.equal(readFileSync(join(w.installDir, 'Board.app', 'Contents', 'Resources', 'AppIcon.icns'), 'utf8'), 'icon:default');
  });

  it('a name the person did not see is not installed; the answer carries the new one', async () => {
    const w = world({ artifacts: docs });
    mkdirSync(w.installDir, { recursive: true });
    mkdirSync(join(w.installDir, '季度复盘.app'));
    const out = await w.apps.install('a1', { confirmedName: '季度复盘' });
    assert.equal(out.nameChanged, true);
    assert.equal(appField(out.state, 'suggestedName').suggestedName, '季度复盘 (2)');
    assert.equal(readRecords(w.home).length, 0);
  });

  it('two artifacts of one title: two apps, two bundle ids', INSTALLS, async () => {
    const w = world({ artifacts: { a1: { title: 'Plan', type: 'docs' }, a2: { title: 'Plan', type: 'docs' } } });
    const one = await w.apps.install('a1');
    const two = await w.apps.install('a2');
    assert.deepEqual(appsIn(w.installDir), ['Plan (2).app', 'Plan.app']);
    assert.notEqual(appField(one.state, 'installId').installId, appField(two.state, 'installId').installId);
    const ids = appsIn(w.installDir).map((name) => plistJson(join(w.installDir, name, 'Contents', 'Info.plist')).CFBundleIdentifier);
    assert.equal(new Set(ids).size, 2);
  });

  it("two installs of one artifact at once: one package, the second answers the first's", INSTALLS, async () => {
    const w = world({ artifacts: docs });
    const [a, b] = await Promise.all([w.apps.install('a1'), w.apps.install('a1')]);
    assert.deepEqual(appsIn(w.installDir), ['季度复盘.app']);
    assert.equal(readRecords(w.home).length, 1);
    assert.equal(appField(a.state, 'installId').installId, appField(b.state, 'installId').installId);
    assert.equal(b.reused, true);
  });

  it('asked while it installs: installing', INSTALLS, async () => {
    let release!: () => void;
    const gate = new Promise<void>((done) => (release = done));
    const w = world({ artifacts: docs, checkpoint: (step: string) => (step === 'signed' ? gate : undefined) });
    const running = w.apps.install('a1');
    await new Promise((done) => setTimeout(done, 50));
    assert.deepEqual(await w.apps.state('a1'), { state: 'installing' });
    release();
    assert.ok((await running).state.state === 'installed');
  });

  it('a package of that name appearing meanwhile: nothing is put over it, nothing of the install is left', INSTALLS, async () => {
    const w = world({
      artifacts: docs,
      checkpoint: (step: string) => {
        if (step === 'signed') mkdirSync(join(w.installDir, '季度复盘.app'));
      },
    });
    const out = await w.apps.install('a1');
    assert.equal(out.conflict, true);
    assert.ok(out.state.state === 'available');
    assert.equal(out.state.suggestedName, '季度复盘 (2)');
    assert.deepEqual(readdirSync(join(w.installDir, '季度复盘.app')), [], 'the folder that was there is left as it was');
    assert.deepEqual(readdirSync(join(w.installDir, '.staging')), []);
    assert.equal(readRecords(w.home).length, 0);
  });

  it('cannot be cloned there: needsCopy, and an install copies only when asked again with allowCopy', INSTALLS, async () => {
    const w = world({ artifacts: docs });
    const ops = { ...w.ops, sameVolume: () => false, canClone: () => false };
    const apps = w.make({ ops });
    const asked = await apps.state('a1');
    assert.deepEqual(
      { ...asked, copyBytes: undefined },
      { state: 'available', suggestedName: '季度复盘', needsCopy: true, installDir: w.installDir, copyBytes: undefined },
    );
    assert.ok(present(appField(asked, 'copyBytes').copyBytes) > 0, 'the room a copy takes is said');
    const first = await apps.install('a1');
    assert.equal(first.needsCopy, true);
    assert.deepEqual(appsIn(w.installDir), []);
    assert.equal(readRecords(w.home).length, 0);
    const second = await apps.install('a1', { allowCopy: true });
    assert.ok(second.state.state === 'installed');
    assert.equal(readRecords(w.home)[0].record.cloned, false);
  });

  it('stale once the desktop app changed', INSTALLS, async () => {
    const w = world({ artifacts: docs });
    await w.apps.install('a1');
    const later = w.make({ template: { bundlePath: w.template, executable: 'x', version: () => '2.0.0+0.15.0' } });
    assert.equal(appField(await later.state('a1'), 'stale').stale, true);
  });

  it('a package removed in the Finder: needs repair (missing); Repair builds it again in its place, Remove Record forgets it', INSTALLS, async () => {
    const w = world({ artifacts: docs });
    const { state } = await w.apps.install('a1');
    mkdirSync(artifactAppDir(w.home, appField(state, 'installId').installId), { recursive: true });
    const bundle = join(w.installDir, '季度复盘.app');
    rmSync(bundle, { recursive: true });
    assert.deepEqual(await w.apps.state('a1'), {
      state: 'needsRepair',
      installId: appField(state, 'installId').installId,
      reason: 'missing',
      repairable: true,
    });
    const repaired = await w.apps.repair('a1', appField(state, 'installId').installId);
    assert.equal(repaired.rebuilt, true, JSON.stringify(repaired));
    assert.equal(appField(repaired.state, 'installId').installId, appField(state, 'installId').installId);
    assert.equal(w.ops.verify(bundle), true);
    rmSync(bundle, { recursive: true });
    const forgotten = await w.apps.forgetRecord('a1', appField(state, 'installId').installId);
    assert.ok(forgotten.state.state === 'available');
    assert.equal(readRecords(w.home).length, 0);
    assert.ok(!existsSync(artifactAppDir(w.home, appField(state, 'installId').installId)));
  });

  it("a package in its place that is not the record's: needs repair, not repairable, nothing removed", INSTALLS, async () => {
    const w = world({ artifacts: docs });
    const { state } = await w.apps.install('a1');
    const bundle = join(w.installDir, '季度复盘.app');
    writeFileSync(join(bundle, 'Contents', 'Resources', 'artifact-app.json'), JSON.stringify({ installId: 'other' }));
    assert.deepEqual(await w.apps.state('a1'), {
      state: 'needsRepair',
      installId: appField(state, 'installId').installId,
      reason: 'replaced',
      repairable: false,
    });
    assert.ok(existsSync(bundle));
  });

  it('an uninstall cut short before its package went: installed again; after: the rest removed', INSTALLS, async () => {
    const w = world({ artifacts: docs });
    const { state } = await w.apps.install('a1');
    const file = recordPathOf(w.home, appField(state, 'installId').installId);
    const record = JSON.parse(readFileSync(file, 'utf8')) as InstallRecord;
    writeFileSync(file, JSON.stringify({ ...record, phase: 'uninstalling', before: 'installed' }));
    assert.ok((await w.apps.state('a1')).state === 'installed');
    assert.equal((JSON.parse(readFileSync(file, 'utf8')) as InstallRecord).before, undefined);
    mkdirSync(artifactAppDir(w.home, appField(state, 'installId').installId), { recursive: true });
    writeFileSync(file, JSON.stringify({ ...record, phase: 'uninstalling', before: 'installed' }));
    rmSync(record.bundlePath, { recursive: true });
    assert.ok((await w.apps.state('a1')).state === 'available');
    assert.equal(readRecords(w.home).length, 0);
    assert.ok(!existsSync(artifactAppDir(w.home, appField(state, 'installId').installId)));
    assert.deepEqual(w.forgotten, [record.bundleId]);
  });

  it('open and reveal only the package its record names', INSTALLS, async () => {
    const w = world({ artifacts: docs });
    const { state } = await w.apps.install('a1');
    assert.deepEqual(await w.apps.open('a1', appField(state, 'installId').installId), { launch: 'skipped' });
    assert.equal(await w.apps.revealPath('a1', appField(state, 'installId').installId), join(w.installDir, '季度复盘.app'));
    await assert.rejects(w.apps.open('a1', '00000000-0000-4000-8000-999999999999'), /no installed app/);
    await assert.rejects(w.apps.open('other', appField(state, 'installId').installId), /no installed app/);
  });
});

describe('install as app: an install cut short, then put right', INSTALLS, () => {
  /** An install that stops for good at `step` (the process went away there); then a new process looks. */
  const cutAt = async (step: string) => {
    const w = world({ artifacts: { a1: { title: 'Plan', type: 'docs' } }, checkpoint: (at: string) => (at === step ? new Promise(() => {}) : undefined) });
    void w.apps.install('a1');
    await new Promise((done) => setTimeout(done, 300));
    const fresh = w.make({ checkpoint: async () => {} });
    return { w, fresh };
  };

  for (const step of ['recorded', 'cloned', 'signed']) {
    it(`at "${step}": the staging package and the record are removed; it can be installed again`, async () => {
      const { w, fresh } = await cutAt(step);
      const [{ record }] = readRecords(w.home);
      assert.equal(record.phase, 'installing');
      assert.equal(existsSync(present(record.tempPath)), step !== 'recorded');
      assert.ok((await fresh.state('a1')).state === 'available');
      assert.equal(readRecords(w.home).length, 0);
      assert.deepEqual(readdirSync(join(w.installDir, '.staging')), []);
      assert.deepEqual(appsIn(w.installDir), []);
      assert.ok((await fresh.install('a1')).state.state === 'installed');
      assert.deepEqual(appsIn(w.installDir), ['Plan.app']);
    });
  }

  for (const step of ['placed', 'committing']) {
    it(`at "${step}": the package in place is the record's and its signature checks: committed`, async () => {
      const { w, fresh } = await cutAt(step);
      const [{ record }] = readRecords(w.home);
      assert.equal(record.phase, 'installing');
      if (step === 'committing') assert.ok(readdirSync(join(w.home, 'desktop', 'apps')).some((name) => name.endsWith('.tmp')));
      const state = await fresh.state('a1');
      assert.ok(state.state === 'installed');
      assert.equal(state.installId, record.installId);
      const [{ record: done }] = readRecords(w.home);
      assert.equal(done.phase, 'installed');
      assert.equal(done.tempPath, undefined);
      assert.deepEqual(
        readdirSync(join(w.home, 'desktop', 'apps')).filter((name) => name.endsWith('.tmp')),
        [],
      );
      assert.deepEqual(appsIn(w.installDir), ['Plan.app']);
    });
  }

  it('at "placed" with a signature that does not check: needs repair, the package left', async () => {
    const { w, fresh } = await cutAt('placed');
    writeFileSync(join(w.installDir, 'Plan.app', 'Contents', 'signature'), 'broken');
    assert.deepEqual(await fresh.state('a1'), {
      state: 'needsRepair',
      installId: readRecords(w.home)[0].record.installId,
      reason: 'signature',
      repairable: true,
    });
    assert.deepEqual(appsIn(w.installDir), ['Plan.app']);
  });

  it('between making its place and moving in: the empty folder of its name goes too, so the name is free again', async () => {
    const { w, fresh } = await cutAt('signed');
    const [{ record }] = readRecords(w.home);
    mkdirSync(record.bundlePath);
    assert.equal(appField(await fresh.state('a1'), 'suggestedName').suggestedName, 'Plan');
    assert.deepEqual(appsIn(w.installDir), []);
  });

  it('a folder of that name with something in it is never removed', async () => {
    const { w, fresh } = await cutAt('signed');
    const [{ record }] = readRecords(w.home);
    mkdirSync(record.bundlePath);
    writeFileSync(join(record.bundlePath, 'mine'), '');
    assert.equal(appField(await fresh.state('a1'), 'suggestedName').suggestedName, 'Plan (2)');
    assert.ok(existsSync(join(record.bundlePath, 'mine')));
  });

  it('reconcileAll puts right every artifact of the home', async () => {
    const { w, fresh } = await cutAt('cloned');
    const out = await fresh.reconcileAll();
    assert.equal(out.a1[0].action, 'cleaned');
    assert.equal(readRecords(w.home).length, 0);
  });
});

describe('install as app: the launch check', INSTALLS, () => {
  it('no record, another artifact, not installed, another package: each refused with its reason', async () => {
    const w = world({ artifacts: { a1: { title: 'Plan', type: 'docs' } } });
    const { state } = await w.apps.install('a1');
    const bundle = join(w.installDir, 'Plan.app');
    const manifest = present(w.real.readManifest(bundle));
    assert.equal(checkLaunch({ manifest, bundlePath: bundle }).ok, true);
    assert.equal(present(checkLaunch({ manifest: { ...manifest, artifactId: 'a2' }, bundlePath: bundle }).reason), 'record-mismatch');
    assert.equal(present(checkLaunch({ manifest, bundlePath: join(w.root, 'elsewhere.app') }).reason), 'moved');
    const file = recordPathOf(w.home, appField(state, 'installId').installId);
    const record = JSON.parse(readFileSync(file, 'utf8')) as InstallRecord;
    writeFileSync(file, JSON.stringify({ ...record, phase: 'installing' }));
    assert.equal(present(checkLaunch({ manifest, bundlePath: bundle }).reason), 'not-installed');
    rmSync(file);
    assert.equal(present(checkLaunch({ manifest, bundlePath: bundle }).reason), 'no-record');
  });
});

describe('the single-artifact app: its file and its profile', () => {
  // An absolute folder as this system writes one (`D:\tmp\oa` on Windows).
  const manifest = { schemaVersion: 1, installId: '00000000-0000-4000-8000-000000000001', artifactId: 'a1', home: resolve('/tmp/oa'), templateVersion: '1' };
  const exists = () => true;

  it('no file (or a development run): the desktop app', () => {
    const missing = () => {
      throw Object.assign(new Error('no'), { code: 'ENOENT' });
    };
    assert.equal(readArtifactApp('/x/Resources', { read: missing }), null);
    assert.equal(readArtifactApp('/x/Resources', { packaged: false, read: () => JSON.stringify(manifest), exists }), null);
  });

  it("a file that is there is this app's, whatever it holds: problems, never the desktop app", () => {
    assert.deepEqual(present(readArtifactApp('/x/Resources', { read: () => JSON.stringify(manifest), exists })).manifest, manifest);
    assert.match(present(readArtifactApp('/x/Resources', { read: () => '{', exists })).problems[0], /not JSON/);
    assert.match(
      present(
        readArtifactApp('/x/Resources', {
          read: () => {
            throw Object.assign(new Error('denied'), { code: 'EACCES' });
          },
        }),
      ).problems[0],
      /cannot be read/,
    );
    for (const [field, value] of [
      ['installId', 'x'],
      ['artifactId', '../a'],
      ['home', 'relative'],
      ['home', '/a/../b'],
      ['templateVersion', ''],
      ['schemaVersion', 2],
    ] as const) {
      const { manifest: got, problems } = checkArtifactApp(JSON.stringify({ ...manifest, [field]: value }), { exists });
      assert.equal(got, null, field);
      assert.ok(problems.length, field);
    }
    assert.match(checkArtifactApp(JSON.stringify(manifest), { exists: () => false }).problems[0], /home of this app is not there/);
  });

  it("the home is the file's (never --home or OPEN_ARTIFACTS_HOME), Electron's folders the app's own, no --open", () => {
    const profile = resolveArtifactAppProfile({
      manifest,
      argv: ['--home', '/tmp/other', '--open', 'b2', '--port', '4891', '--test-mode'],
      env: { OPEN_ARTIFACTS_HOME: '/tmp/env' },
      packaged: true,
      userHome: '/Users/someone',
      accountHome: '/Users/someone',
    });
    assert.deepEqual(profile.problems, []);
    assert.equal(profile.home, manifest.home);
    assert.equal(profile.ignoredHome, '/tmp/other');
    assert.deepEqual(profile.open, []);
    assert.equal(profile.mode, 'artifact-app');
    assert.equal(profile.paths.userData, join(manifest.home, 'desktop', 'apps', '00000000-0000-4000-8000-000000000001'));
    assert.equal(profile.paths.sessionData, join(manifest.home, 'desktop', 'apps', '00000000-0000-4000-8000-000000000001', 'session'));
  });

  it("test mode keeps the desktop app's guards: a port of its own, never 4800, never the default home", () => {
    const run = (argv: string[], home = manifest.home) =>
      resolveArtifactAppProfile({ manifest: { ...manifest, home }, argv, env: {}, packaged: true, userHome: '/Users/someone', accountHome: '/Users/someone' });
    assert.ok(run(['--test-mode']).problems.length);
    assert.ok(run(['--test-mode', '--port', '4800']).problems.length);
    assert.ok(run(['--test-mode', '--port', '4891'], '/Users/someone/.agents/open-artifacts').problems.length);
    assert.deepEqual(run([]).problems, [], "the person's run: any home, the default port");
    assert.ok(run(['--test-mode', '--port', '4891'], '/Users/someone/.agents/open-artifact').problems.length, 'the home before 0.23 is a default home too');
  });

  it('an app installed before 0.23 names the old home: its run finds the home where it is now; OPEN_ARTIFACT_HOME is ignored too', () => {
    const asked: string[] = [];
    const profile = resolveArtifactAppProfile({
      manifest: { ...manifest, home: '/Users/someone/.agents/open-artifact' },
      argv: [],
      env: { OPEN_ARTIFACT_HOME: '/tmp/env' },
      packaged: true,
      userHome: '/Users/someone',
      accountHome: '/Users/someone',
      findHome: (userHome) => (asked.push(userHome), `${userHome}/.agents/open-artifacts`),
    });
    assert.deepEqual(profile.problems, []);
    assert.deepEqual(asked, ['/Users/someone']);
    assert.equal(profile.home, '/Users/someone/.agents/open-artifacts');
    assert.equal(profile.ignoredHome, '/tmp/env');
  });

  it('the package of an executable, and where the desktop app keeps its settings', () => {
    assert.equal(
      bundleOfExecutable('/Users/a/Applications/Open Artifacts Apps/Plan.app/Contents/MacOS/Open Artifacts'),
      '/Users/a/Applications/Open Artifacts Apps/Plan.app',
    );
    assert.equal(bundleOfExecutable('/usr/local/bin/electron'), null);
    assert.equal(desktopSettingsDir({ home: '/tmp/oa', guarded: true, defaultUserData: '/x' }), join('/tmp/oa', 'desktop', 'user-data'));
    assert.equal(desktopSettingsDir({ home: '/tmp/oa', guarded: false, defaultUserData: '/x' }), '/x');
  });

  it("the install folder is in HOME's Applications", () => {
    assert.equal(installDirOf('/Users/a'), join('/Users/a', 'Applications', 'Open Artifacts Apps'));
  });
});

describe('install as app: renamed or moved in the Finder', INSTALLS, () => {
  const docs = { a1: { title: 'Plan', type: 'docs' } };

  it('renamed in the install folder: the record takes the package, its path and its name', async () => {
    const w = world({ artifacts: docs });
    const { state } = await w.apps.install('a1');
    renameSync(join(w.installDir, 'Plan.app'), join(w.installDir, 'My Plan.app'));
    const now = await w.apps.state('a1');
    assert.ok(now.state === 'installed', JSON.stringify(now));
    assert.equal(now.installId, appField(state, 'installId').installId);
    assert.equal(now.displayName, 'My Plan');
    assert.equal(now.bundlePath, join(w.installDir, 'My Plan.app'));
    const [{ record }] = readRecords(w.home);
    assert.equal(record.bundlePath, join(w.installDir, 'My Plan.app'));
    assert.equal(record.bundleId, `${BUNDLE_ID_PREFIX}${appField(state, 'installId').installId}`, 'the bundle id stays');
    const bundle = join(w.installDir, 'My Plan.app');
    assert.equal(checkLaunch({ manifest: present(w.real.readManifest(bundle)), bundlePath: bundle }).ok, true);
  });

  it('renamed, but its signature does not check: needs repair (repairable), the package left', async () => {
    const w = world({ artifacts: docs });
    await w.apps.install('a1');
    renameSync(join(w.installDir, 'Plan.app'), join(w.installDir, 'Other.app'));
    writeFileSync(join(w.installDir, 'Other.app', 'Contents', 'signature'), 'broken');
    const now = await w.apps.state('a1');
    assert.equal(appField(now, 'reason').reason, 'signature');
    assert.equal(appField(now, 'repairable').repairable, true);
    assert.deepEqual(appsIn(w.installDir), ['Other.app']);
  });

  it('two packages of the record in the install folder: needs repair, neither claimed nor removed', async () => {
    const w = world({ artifacts: docs });
    await w.apps.install('a1');
    cpSync(join(w.installDir, 'Plan.app'), join(w.installDir, 'Plan copy.app'), { recursive: true });
    renameSync(join(w.installDir, 'Plan.app'), join(w.installDir, 'Plan 2.app'));
    const now = await w.apps.state('a1');
    assert.deepEqual([now.state, appField(now, 'reason').reason, appField(now, 'repairable').repairable], ['needsRepair', 'duplicates', false]);
    assert.deepEqual(appsIn(w.installDir), ['Plan 2.app', 'Plan copy.app']);
  });

  it('moved out of the install folder: not claimed; needs repair (missing), the record kept; moved back: installed', async () => {
    const w = world({ artifacts: docs });
    const { state } = await w.apps.install('a1');
    mkdirSync(join(w.userHome, 'Desktop'));
    renameSync(join(w.installDir, 'Plan.app'), join(w.userHome, 'Desktop', 'Plan.app'));
    const now = await w.apps.state('a1');
    assert.deepEqual([now.state, appField(now, 'reason').reason], ['needsRepair', 'missing']);
    assert.equal(readRecords(w.home)[0].record.bundlePath, join(w.installDir, 'Plan.app'));
    assert.ok(existsSync(join(w.userHome, 'Desktop', 'Plan.app')), 'the package moved out is left where it is');
    renameSync(join(w.userHome, 'Desktop', 'Plan.app'), join(w.installDir, 'Plan.app'));
    assert.ok((await w.apps.state('a1')).state === 'installed');
    assert.equal(appField(await w.apps.state('a1'), 'installId').installId, appField(state, 'installId').installId);
  });

  it('a record follows the desktop app when it moved (templatePath)', async () => {
    const w = world({ artifacts: docs });
    await w.apps.install('a1');
    const moved = join(w.root, 'elsewhere', 'Open Artifacts.app');
    const later = w.make({ template: { bundlePath: moved, executable: 'x', version: () => '1.0.0+0.14.6' } });
    await later.reconcileAll();
    assert.equal(readRecords(w.home)[0].record.templatePath, moved);
  });
});

describe('install as app: uninstall', INSTALLS, () => {
  const docs = { a1: { title: 'Plan', type: 'docs' } };
  /** A running app: `pid` alive until `quit()`; its `running.json` as the app writes it. */
  const fakeApp = (w: ReturnType<typeof world>, installId: string) => {
    let up = true;
    const pid = 424242;
    return {
      pid,
      quit: () => (up = false),
      isRunning: () => (up ? pid : null),
      alive: (p: number) => p === pid && up,
    };
  };

  it('not running: the package goes (test mode: removed, logged), its preferences, record and folder too', async () => {
    const w = world({ artifacts: docs });
    const { state } = await w.apps.install('a1');
    mkdirSync(artifactAppDir(w.home, appField(state, 'installId').installId), { recursive: true });
    const out = await w.apps.uninstall('a1', appField(state, 'installId').installId);
    assert.equal(out.removed, true, JSON.stringify(out));
    assert.ok(out.state.state === 'available');
    assert.deepEqual(appsIn(w.installDir), []);
    assert.equal(readRecords(w.home).length, 0);
    assert.ok(!existsSync(artifactAppDir(w.home, appField(state, 'installId').installId)));
    assert.deepEqual(w.forgotten, [`${BUNDLE_ID_PREFIX}${appField(state, 'installId').installId}`]);
    assert.ok(w.logs.some((line) => /test mode: removed, not moved to the Trash/.test(line)));
    // Again: nothing to do.
    assert.equal((await w.apps.uninstall('a1', appField(state, 'installId').installId)).removed, false);
  });

  it('running: the record says uninstalling, the app quits by itself, then it goes', async () => {
    const w = world({ artifacts: docs });
    const { state } = await w.apps.install('a1');
    const app = fakeApp(w, appField(state, 'installId').installId);
    const seen: string[] = [];
    const apps = w.make({
      isRunning: app.isRunning,
      alive: app.alive,
      pollMs: 20,
      checkpoint: async (at: string) => {
        if (at === 'uninstall-recorded') {
          seen.push(readRecords(w.home)[0].record.phase);
          setTimeout(app.quit, 150);
        }
      },
    });
    const out = await apps.uninstall('a1', appField(state, 'installId').installId);
    assert.deepEqual(seen, ['uninstalling']);
    assert.equal(out.removed, true);
    assert.deepEqual(appsIn(w.installDir), []);
  });

  it('running and it does not quit (unsaved work kept): after the timeout the record is as it was, the package kept', async () => {
    const w = world({ artifacts: docs });
    const { state } = await w.apps.install('a1');
    const app = fakeApp(w, appField(state, 'installId').installId);
    const apps = w.make({ isRunning: app.isRunning, alive: app.alive, pollMs: 20, quitTimeoutMs: 300 });
    const before = readFileSync(recordPathOf(w.home, appField(state, 'installId').installId), 'utf8');
    const out = await apps.uninstall('a1', appField(state, 'installId').installId);
    assert.equal(out.removed, false);
    assert.equal(out.stillRunning, true);
    assert.ok(out.state.state === 'installed');
    assert.equal(readFileSync(recordPathOf(w.home, appField(state, 'installId').installId), 'utf8'), before);
    assert.deepEqual(appsIn(w.installDir), ['Plan.app']);
  });

  it('a later install has a new installId, and an uninstall of the old one leaves it', async () => {
    const w = world({ artifacts: docs });
    const first = (await w.apps.install('a1')).state;
    await w.apps.uninstall('a1', appField(first, 'installId').installId);
    const second = (await w.apps.install('a1')).state;
    assert.notEqual(appField(second, 'installId').installId, appField(first, 'installId').installId);
    const out = await w.apps.uninstall('a1', appField(first, 'installId').installId);
    assert.equal(out.removed, false);
    assert.equal(appField(out.state, 'installId').installId, appField(second, 'installId').installId);
    assert.deepEqual(appsIn(w.installDir), ['Plan.app']);
  });

  it('what is at its place is not its package: left there, the record removed', async () => {
    const w = world({ artifacts: docs });
    const { state } = await w.apps.install('a1');
    writeFileSync(join(w.installDir, 'Plan.app', 'Contents', 'Resources', 'artifact-app.json'), JSON.stringify({ installId: 'other' }));
    const out = await w.apps.forgetRecord('a1', appField(state, 'installId').installId);
    assert.equal(out.removed, true);
    assert.deepEqual(appsIn(w.installDir), ['Plan.app'], 'what is there is not ours to remove');
    assert.equal(readRecords(w.home).length, 0);
  });

  it('cut short at each step, then put right: installed again before the package went, removed after', async () => {
    for (const [step, expected] of [
      ['uninstall-recorded', 'installed'],
      ['uninstall-quit', 'installed'],
      ['uninstall-trashed', 'available'],
    ]) {
      const w = world({ artifacts: docs });
      const { state } = await w.apps.install('a1');
      const cut = w.make({ checkpoint: (at: string) => (at === step ? new Promise(() => {}) : undefined) });
      void cut.uninstall('a1', appField(state, 'installId').installId);
      await new Promise((done) => setTimeout(done, 200));
      assert.equal(readRecords(w.home)[0].record.phase, 'uninstalling', step);
      const fresh = w.make();
      assert.equal((await fresh.state('a1')).state, expected, step);
      if (expected === 'available') assert.equal(readRecords(w.home).length, 0, step);
    }
  });
});

describe('install as app: refresh and repair (a rebuild beside, then a swap)', INSTALLS, () => {
  const docs = { a1: { title: 'Plan', type: 'docs' } };
  const v2 = (w: ReturnType<typeof world>, extra = {}) =>
    w.make({ template: { bundlePath: w.template, executable: 'x', version: () => '2.0.0+0.15.0' }, ...extra });

  it('stale: refreshed with the same installId, bundle id and path; the new version; the signature checks', async () => {
    const w = world({ artifacts: docs });
    const { state } = await w.apps.install('a1');
    const bundle = join(w.installDir, 'Plan.app');
    const apps = v2(w);
    assert.equal(appField(await apps.state('a1'), 'stale').stale, true);
    const out = await apps.refresh('a1', appField(state, 'installId').installId);
    assert.equal(out.rebuilt, true, JSON.stringify(out));
    assert.deepEqual(
      [out.state.state, appField(out.state, 'installId').installId, appField(out.state, 'bundlePath').bundlePath, appField(out.state, 'stale').stale],
      ['installed', appField(state, 'installId').installId, bundle, false],
    );
    const [{ record }] = readRecords(w.home);
    assert.equal(record.templateVersion, '2.0.0+0.15.0');
    assert.equal(record.phase, 'installed');
    assert.equal(plistJson(join(bundle, 'Contents', 'Info.plist')).CFBundleIdentifier, `${BUNDLE_ID_PREFIX}${appField(state, 'installId').installId}`);
    assert.equal(present(w.real.readManifest(bundle)).templateVersion, '2.0.0+0.15.0');
    assert.equal(w.ops.verify(bundle), true);
    assert.deepEqual(readdirSync(join(w.installDir, '.staging')), []);
    assert.deepEqual(appsIn(w.installDir), ['Plan.app']);
  });

  it('repair never moves aside what is not its package (an unknown phase, a foreign package at its place)', async () => {
    const w = world({ artifacts: docs });
    const { state } = await w.apps.install('a1');
    const bundle = join(w.installDir, 'Plan.app');
    writeFileSync(recordPathOf(w.home, appField(state, 'installId').installId), JSON.stringify({ ...readRecords(w.home)[0].record, phase: 'odd' }));
    writeFileSync(join(bundle, 'Contents', 'Resources', 'artifact-app.json'), JSON.stringify({ installId: 'someone-else' }));
    writeFileSync(join(bundle, 'Contents', 'theirs'), 'keep');
    const now = await w.apps.state('a1');
    assert.deepEqual([appField(now, 'reason').reason, appField(now, 'repairable').repairable], ['phase', true]);
    const out = await w.apps.repair('a1', appField(state, 'installId').installId);
    assert.equal(out.rebuilt, false, JSON.stringify(out));
    assert.equal(out.notOurs, true);
    assert.equal(readFileSync(join(bundle, 'Contents', 'theirs'), 'utf8'), 'keep');
    assert.deepEqual(appsIn(w.installDir), ['Plan.app']);
    assert.deepEqual(readdirSync(join(w.installDir, '.staging')), []);
  });

  it('a Trash that fails: not uninstalled, the record as it was', async () => {
    const w = world({ artifacts: docs });
    const { state } = await w.apps.install('a1');
    const before = readFileSync(recordPathOf(w.home, appField(state, 'installId').installId), 'utf8');
    const apps = w.make({
      ops: {
        ...w.ops,
        trash: async () => {
          throw new Error('no Trash');
        },
      },
    });
    const out = await apps.uninstall('a1', appField(state, 'installId').installId);
    assert.equal(out.removed, false);
    assert.match(present(out.error), /no Trash/);
    assert.ok(out.state.state === 'installed');
    assert.equal(readFileSync(recordPathOf(w.home, appField(state, 'installId').installId), 'utf8'), before);
  });

  it('a renamed app is rebuilt under its new name', async () => {
    const w = world({ artifacts: docs });
    const { state } = await w.apps.install('a1');
    renameSync(join(w.installDir, 'Plan.app'), join(w.installDir, 'Mine.app'));
    const out = await v2(w).refresh('a1', appField(state, 'installId').installId);
    assert.equal(out.rebuilt, true);
    assert.equal(plistJson(join(w.installDir, 'Mine.app', 'Contents', 'Info.plist')).CFBundleDisplayName, 'Mine');
  });

  it('running: not rebuilt, nothing changed', async () => {
    const w = world({ artifacts: docs });
    const { state } = await w.apps.install('a1');
    const out = await v2(w, { isRunning: () => 4242, alive: () => true }).refresh('a1', appField(state, 'installId').installId);
    assert.equal(out.rebuilt, false);
    assert.equal(out.stillRunning, true);
    assert.equal(readRecords(w.home)[0].record.templateVersion, '1.0.0+0.14.6');
  });

  it('refreshStale rebuilds the stale apps that do not run', async () => {
    const w = world({ artifacts: { a1: { title: 'Plan', type: 'docs' }, a2: { title: 'Two', type: 'docs' } } });
    const one = (await w.apps.install('a1')).state;
    const two = (await w.apps.install('a2')).state;
    const out = await v2(w, {
      isRunning: (record: InstallRecord) => (record.installId === appField(two, 'installId').installId ? 4242 : null),
      alive: () => true,
    }).refreshStale();
    assert.deepEqual(out, { [appField(one, 'installId').installId]: 'refreshed', [appField(two, 'installId').installId]: 'running' });
  });

  it('repair: a package whose signature does not check is rebuilt; a package not its own only offers removing the record', async () => {
    const w = world({ artifacts: docs });
    const { state } = await w.apps.install('a1');
    const bundle = join(w.installDir, 'Plan.app');
    writeFileSync(join(bundle, 'Contents', 'signature'), 'broken');
    writeFileSync(
      recordPathOf(w.home, appField(state, 'installId').installId),
      JSON.stringify({
        ...readRecords(w.home)[0].record,
        phase: 'installing',
        tempPath: join(w.installDir, '.staging', `${appField(state, 'installId').installId}.app`),
      }),
    );
    assert.equal(appField(await w.apps.state('a1'), 'reason').reason, 'signature');
    const out = await w.apps.repair('a1', appField(state, 'installId').installId);
    assert.equal(out.rebuilt, true, JSON.stringify(out));
    assert.ok(out.state.state === 'installed');
    assert.equal(w.ops.verify(bundle), true);

    writeFileSync(join(bundle, 'Contents', 'Resources', 'artifact-app.json'), JSON.stringify({ installId: 'other' }));
    const refused = await w.apps.repair('a1', appField(state, 'installId').installId);
    assert.equal(refused.rebuilt, false);
    assert.equal(refused.notOurs, true);
    assert.equal(readFileSync(join(bundle, 'Contents', 'Resources', 'artifact-app.json'), 'utf8'), JSON.stringify({ installId: 'other' }));
  });

  for (const [step, expectVersion] of [
    ['rebuild-recorded', '1.0.0+0.14.6'],
    ['rebuild-built', '1.0.0+0.14.6'],
    ['rebuild-aside', '1.0.0+0.14.6'],
    ['rebuild-placed', '2.0.0+0.15.0'],
    ['rebuild-removed', '2.0.0+0.15.0'],
    ['rebuild-committing', '2.0.0+0.15.0'],
  ]) {
    it(`cut short at "${step}": put right from what is on disk (version ${expectVersion}), one package, same installId`, async () => {
      const w = world({ artifacts: docs });
      const { state } = await w.apps.install('a1');
      const bundle = join(w.installDir, 'Plan.app');
      const cut = v2(w, { checkpoint: (at: string) => (at === step ? new Promise(() => {}) : undefined) });
      void cut.refresh('a1', appField(state, 'installId').installId);
      await new Promise((done) => setTimeout(done, 300));
      assert.equal(readRecords(w.home)[0].record.phase, 'refreshing', step);
      const fresh = v2(w);
      const verdicts = (await fresh.reconcileAll()).a1;
      assert.equal(verdicts.length, 1);
      const [{ record }] = readRecords(w.home);
      assert.equal(record.phase, 'installed', JSON.stringify(verdicts));
      assert.equal(record.installId, appField(state, 'installId').installId);
      assert.equal(record.bundlePath, bundle);
      assert.equal(record.templateVersion, expectVersion);
      assert.equal(present(w.real.readManifest(bundle)).templateVersion, expectVersion);
      assert.equal(w.ops.verify(bundle), true);
      assert.deepEqual(appsIn(w.installDir), ['Plan.app']);
      assert.deepEqual(readdirSync(join(w.installDir, '.staging')), []);
      assert.deepEqual(
        readdirSync(join(w.home, 'desktop', 'apps')).filter((name) => name.endsWith('.tmp')),
        [],
      );
    });
  }

  it('cut short between the two renames: the old package is put back', async () => {
    const w = world({ artifacts: docs });
    const { state } = await w.apps.install('a1');
    const bundle = join(w.installDir, 'Plan.app');
    // As the rebuild leaves it at "rebuild-aside": the old one in staging, the new one beside it, nothing in place.
    const cut = v2(w, { checkpoint: (at: string) => (at === 'rebuild-aside' ? new Promise(() => {}) : undefined) });
    void cut.refresh('a1', appField(state, 'installId').installId);
    await new Promise((done) => setTimeout(done, 300));
    assert.ok(!existsSync(bundle));
    assert.ok(existsSync(join(w.installDir, '.staging', `${appField(state, 'installId').installId}.old.app`)));
    const out = (await v2(w).reconcileAll()).a1[0];
    assert.equal(out.action, 'restored');
    assert.ok(existsSync(bundle));
  });
});

describe('install as app: the page address check (page-url.mjs)', () => {
  it('a path with Chinese, #, ? and % is its own page, however it is written', async () => {
    const { isPageAt, pageUrlOf } = await import('../src/page-url.ts');
    // A path as this system writes one (`D:\Users\x\…` on Windows): the address is read back as a path.
    const path = resolve('/Users/x/Applications/Open Artifacts Apps/计划 #2 50%?.app/Contents/Resources/app.asar/out/renderer/artifact-app/index.html');
    assert.equal(isPageAt(pageUrlOf(path), path), true);
    assert.equal(isPageAt(pageUrlOf(path).replace('%25', '%'), path), false, 'an unescaped % is not this address');
    assert.equal(isPageAt(`${pageUrlOf(path)}?x=1`, path), false);
    assert.equal(isPageAt(`${pageUrlOf(path)}#x`, path), false);
    assert.equal(isPageAt('https://example.com/index.html', path), false);
    assert.equal(isPageAt(pageUrlOf('/other/index.html'), path), false);
  });
});

describe("install as app: the daemon running from an app's package", () => {
  const docs = { a1: { title: 'Plan', type: 'docs' }, a2: { title: 'Two', type: 'docs' } };
  const v2 = (w: ReturnType<typeof world>, extra = {}) =>
    w.make({ template: { bundlePath: w.template, executable: 'x', version: () => '2.0.0+0.15.0' }, ...extra });
  /** A daemon that lives in `bundle` until released (`release` true), then in the desktop app's own runtime. */
  const daemonIn = (w: ReturnType<typeof world>, bundle: string, { release = true, stays = false } = {}) => {
    const calls = { released: 0 };
    let inside = true;
    return {
      calls,
      daemonHost: () => ({
        pid: 777,
        paths: inside
          ? [join(bundle, 'Contents', 'MacOS', 'Open Artifacts'), join(bundle, 'Contents', 'Resources', 'runtime')]
          : [join(w.template, 'Contents', 'Resources', 'runtime')],
      }),
      releaseDaemon: async () => {
        calls.released++;
        if (release && !stays) inside = false;
        return release;
      },
    };
  };

  it('uninstall: the daemon is restarted from elsewhere first, then the package goes', INSTALLS, async () => {
    const w = world({ artifacts: docs });
    const { state } = await w.apps.install('a1');
    const daemon = daemonIn(w, appField(state, 'bundlePath').bundlePath);
    const out = await w.make(daemon).uninstall('a1', appField(state, 'installId').installId);
    assert.equal(out.removed, true, JSON.stringify(out));
    assert.equal(daemon.calls.released, 1);
    assert.deepEqual(appsIn(w.installDir), []);
    assert.equal(readRecords(w.home).length, 0);
  });

  it('uninstall: the restart refused (unsaved work), or the daemon still in the package after it: nothing moved, daemonInUse', INSTALLS, async () => {
    for (const how of [{ release: false }, { stays: true }]) {
      const w = world({ artifacts: docs });
      const { state } = await w.apps.install('a1');
      const before = readFileSync(recordPathOf(w.home, appField(state, 'installId').installId), 'utf8');
      const daemon = daemonIn(w, appField(state, 'bundlePath').bundlePath, how);
      const out = await w.make(daemon).uninstall('a1', appField(state, 'installId').installId);
      assert.deepEqual([out.removed, out.daemonInUse, out.state.state], [false, true, 'installed'], JSON.stringify(out));
      assert.equal(daemon.calls.released, 1);
      assert.deepEqual(appsIn(w.installDir), ['Plan.app']);
      assert.equal(readFileSync(recordPathOf(w.home, appField(state, 'installId').installId), 'utf8'), before);
      assert.deepEqual(w.forgotten, []);
    }
  });

  it('uninstall of another app: the daemon in the first one is not restarted', INSTALLS, async () => {
    const w = world({ artifacts: docs });
    const one = (await w.apps.install('a1')).state;
    const two = (await w.apps.install('a2')).state;
    const daemon = daemonIn(w, appField(one, 'bundlePath').bundlePath);
    const out = await w.make(daemon).uninstall('a2', appField(two, 'installId').installId);
    assert.equal(out.removed, true);
    assert.equal(daemon.calls.released, 0);
    assert.deepEqual(appsIn(w.installDir), ['Plan.app']);
  });

  it('refresh and repair: restarted first, then rebuilt; refused: the package and the record as they were, daemonInUse', INSTALLS, async () => {
    const w = world({ artifacts: docs });
    const { state } = await w.apps.install('a1');
    const ok = daemonIn(w, appField(state, 'bundlePath').bundlePath);
    const done = await v2(w, ok).refresh('a1', appField(state, 'installId').installId);
    assert.equal(done.rebuilt, true, JSON.stringify(done));
    assert.equal(ok.calls.released, 1);
    assert.equal(readRecords(w.home)[0].record.templateVersion, '2.0.0+0.15.0');

    const w2 = world({ artifacts: docs });
    const two = (await w2.apps.install('a1')).state;
    const before = readFileSync(recordPathOf(w2.home, appField(two, 'installId').installId), 'utf8');
    const manifest = readFileSync(join(appField(two, 'bundlePath').bundlePath, 'Contents', 'Resources', 'artifact-app.json'), 'utf8');
    const no = daemonIn(w2, appField(two, 'bundlePath').bundlePath, { release: false });
    const out = await v2(w2, no).refresh('a1', appField(two, 'installId').installId);
    assert.deepEqual([out.rebuilt, out.daemonInUse, out.state.state], [false, true, 'installed'], JSON.stringify(out));
    assert.equal(readFileSync(recordPathOf(w2.home, appField(two, 'installId').installId), 'utf8'), before);
    assert.equal(readFileSync(join(appField(two, 'bundlePath').bundlePath, 'Contents', 'Resources', 'artifact-app.json'), 'utf8'), manifest);
    assert.deepEqual(readdirSync(join(w2.installDir, '.staging')), []);

    // Repair of a package gone from its place, the daemon still running from where it was: refused the same way.
    renameSync(appField(two, 'bundlePath').bundlePath, join(w2.root, 'away.app'));
    assert.equal(appField(await w2.apps.state('a1'), 'reason').reason, 'missing');
    const repair = await w2.make(daemonIn(w2, appField(two, 'bundlePath').bundlePath, { release: false })).repair('a1', appField(two, 'installId').installId);
    assert.deepEqual([repair.rebuilt, repair.daemonInUse, appField(repair.state, 'reason').reason], [false, true, 'missing'], JSON.stringify(repair));
    assert.ok(!existsSync(appField(two, 'bundlePath').bundlePath));
    assert.equal(readRecords(w2.home)[0].record.phase, 'installed');
    assert.deepEqual(readdirSync(join(w2.installDir, '.staging')), []);
  });

  it('refreshStale never restarts the daemon: an app it runs from is left, daemon-in-use', INSTALLS, async () => {
    const w = world({ artifacts: docs });
    const one = (await w.apps.install('a1')).state;
    const two = (await w.apps.install('a2')).state;
    const daemon = daemonIn(w, appField(one, 'bundlePath').bundlePath);
    const out = await v2(w, daemon).refreshStale();
    assert.deepEqual(out, { [appField(one, 'installId').installId]: 'daemon-in-use', [appField(two, 'installId').installId]: 'refreshed' });
    assert.equal(daemon.calls.released, 0);
    assert.equal(
      present(readRecords(w.home).find(({ record }) => record.installId === appField(one, 'installId').installId)).record.templateVersion,
      '1.0.0+0.14.6',
    );
  });

  it("daemonHost: a marker counts only for the running daemon (its pid, its start); runtimes.json's entry since it started", async () => {
    const { daemonHost, daemonHostFileOf, daemonHostGone } = await import('../src/daemon-host.ts');
    const w = world();
    const write = (path: string, value: unknown) => {
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, JSON.stringify(value));
    };
    const startedAt = '2026-11-25T10:00:00.000Z';
    const alive = (pid: number) => pid === 1001 || pid === 1002;
    assert.equal(daemonHost(w.home, { alive }), null, 'no daemon.json');
    write(join(w.home, 'daemon.json'), { pid: 1001, startedAt });
    const exe = join(w.installDir, 'Plan.app', 'Contents', 'MacOS', 'Open Artifacts');
    const runtime = join(w.installDir, 'Plan.app', 'Contents', 'Resources', 'runtime');
    write(daemonHostFileOf(w.home), { pid: 1001, startedAt, exe, bin: join(runtime, 'scripts', 'open-artifacts.mjs'), installId: 'x' });
    write(join(w.home, 'runtimes.json'), {
      runtimes: [
        { dir: '/old/runtime', version: '1.0.0', harness: 'daemon', seenAt: '2026-11-25T09:00:00.000Z' },
        { dir: runtime, version: '1.0.0', harness: 'daemon', seenAt: '2026-11-25T10:00:01.000Z' },
        { dir: '/agent/runtime', version: '1.0.0', harness: 'claude-code', seenAt: '2026-11-25T10:00:02.000Z' },
      ],
    });
    const host = daemonHost(w.home, { alive });
    assert.deepEqual(
      [present(host).pid, present(host).paths, present(host).marker?.installId],
      [1001, [exe, join(runtime, 'scripts', 'open-artifacts.mjs'), runtime], 'x'],
    );
    assert.equal(daemonHostGone(host), true, 'those files are not there');
    // Only an installed app's package: files gone anywhere else (an agent's plugin updated under the daemon), with no
    // marker, are not a reason to restart the shared daemon.
    assert.equal(daemonHostGone({ pid: 1, paths: ['/agent/plugin/runtime-that-is-gone'], marker: null }, w.installDir), false);
    assert.equal(daemonHostGone({ pid: 1, paths: [runtime], marker: null }, w.installDir), true, 'gone, inside the install folder');
    assert.equal(daemonHostGone({ pid: 1, paths: [runtime], marker: null }), false, 'no install folder given');
    assert.equal(daemonHostGone({ pid: 1, paths: [w.home], marker: null }, w.installDir), false, 'there');
    // Another daemon since (another pid): the marker does not count.
    write(join(w.home, 'daemon.json'), { pid: 1002, startedAt: '2026-11-25T11:00:00.000Z' });
    assert.deepEqual(daemonHost(w.home, { alive }), { pid: 1002, paths: [], marker: null });
    // The marker's pid, but another start (a pid used again): not counted either.
    write(join(w.home, 'daemon.json'), { pid: 1001, startedAt: '2026-11-25T12:00:00.000Z' });
    assert.equal(present(daemonHost(w.home, { alive })).marker, null);
    // Its process gone: no daemon at all.
    write(join(w.home, 'daemon.json'), { pid: 1003, startedAt });
    assert.equal(daemonHost(w.home, { alive }), null);
  });

  it('daemonInside: a path inside the package (also one gone from there), or the marker naming the install', INSTALLS, async () => {
    const w = world({ artifacts: docs });
    const { state } = await w.apps.install('a1');
    const record = readRecords(w.home)[0].record;
    const at = (paths: string[], marker: Pick<import('../src/types.ts').DaemonHostMarker, 'installId'> | null = null) =>
      w.make({ daemonHost: () => ({ pid: 1, paths, marker: marker ? { ...marker, pid: 1 } : null }) });
    assert.equal(
      await at([join(appField(state, 'bundlePath').bundlePath, 'Contents', 'Resources', 'runtime')]).daemonInside(appField(state, 'bundlePath').bundlePath),
      true,
    );
    assert.equal(
      await at([join(appField(state, 'bundlePath').bundlePath, 'Contents', 'gone', 'x')]).daemonInside(appField(state, 'bundlePath').bundlePath),
      true,
    );
    assert.equal(await at([`${appField(state, 'bundlePath').bundlePath}-other/Contents/x`]).daemonInside(appField(state, 'bundlePath').bundlePath), false);
    assert.equal(await at([join(w.template, 'Contents', 'Resources', 'runtime')]).daemonInside(appField(state, 'bundlePath').bundlePath), false);
    assert.equal(await at([], { installId: record.installId }).daemonInside(appField(state, 'bundlePath').bundlePath, record.installId), true);
    assert.equal(await w.apps.daemonInside(appField(state, 'bundlePath').bundlePath), false, 'no daemon');
  });
});

describe("install as app: an uninstalled app's preferences file", () => {
  const id = `${BUNDLE_ID_PREFIX}00000000-0000-4000-8000-000000000001`;
  it("removed in the test's own HOME (only that exact file); never in the account's own home; an id of another form refused", async () => {
    const { forgetPreferencesFile, preferencesDirOf } = await import('../src/installed-apps-macos.ts');
    const w = world();
    const prefs = join(w.userHome, 'Library', 'Preferences');
    mkdirSync(prefs, { recursive: true });
    writeFileSync(join(prefs, `${id}.plist`), 'x');
    writeFileSync(join(prefs, `${id}.plist.lockfile`), 'keep');
    writeFileSync(join(prefs, 'other.plist'), 'keep');
    const options = { dir: prefs, testMode: true, userHome: w.userHome, accountHome: join(w.root, 'someone') };
    assert.equal(forgetPreferencesFile(id, options), 'removed');
    assert.deepEqual(readdirSync(prefs).sort(), [`${id}.plist.lockfile`, 'other.plist']);
    assert.equal(forgetPreferencesFile(id, options), 'none');
    // The test's HOME is the account's: refused, the file kept.
    writeFileSync(join(prefs, `${id}.plist`), 'x');
    assert.equal(forgetPreferencesFile(id, { ...options, accountHome: w.userHome }), 'skipped');
    // A folder outside the test's HOME: refused.
    const outside = join(w.root, 'elsewhere', 'Library', 'Preferences');
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, `${id}.plist`), 'x');
    assert.equal(forgetPreferencesFile(id, { ...options, dir: outside }), 'skipped');
    assert.ok(existsSync(join(outside, `${id}.plist`)));
    // Not an id of the apps' own form.
    assert.equal(forgetPreferencesFile('com.apple.finder', options), 'skipped');
    assert.equal(forgetPreferencesFile('dev.openartifact.app.*', options), 'skipped');
    // The apps' ids kept their form through the rename (`dev.openartifact.app.<id>`): the plural is not one of theirs.
    assert.equal(forgetPreferencesFile(id.replace('dev.openartifact.', 'dev.openartifacts.'), options), 'skipped');
    assert.ok(existsSync(join(prefs, `${id}.plist`)));
    // Where macOS keeps them: CFFIXED_USER_HOME, else the account's home.
    assert.equal(preferencesDirOf({ env: { CFFIXED_USER_HOME: '/x' }, accountHome: '/a' }), join('/x', 'Library', 'Preferences'));
    assert.equal(preferencesDirOf({ env: {}, accountHome: '/a' }), join('/a', 'Library', 'Preferences'));
  });
});

describe('install as app: the install folder of before the rename (~/Applications/Open Artifact Apps)', () => {
  const docs = { a1: { title: 'Plan', type: 'docs' }, a2: { title: 'Notes', type: 'docs' } };
  /** An app as 0.19.x installed it: its package in the folder of before, its record naming it there. */
  async function installedBefore(w: ReturnType<typeof world>) {
    const { state } = await w.apps.install('a1');
    const installId = appField(state, 'installId').installId;
    mkdirSync(w.legacyDir, { recursive: true });
    renameSync(join(w.installDir, 'Plan.app'), join(w.legacyDir, 'Plan.app'));
    rmSync(w.installDir, { recursive: true, force: true });
    const [{ record }] = readRecords(w.home);
    writeFileSync(recordPathOf(w.home, installId), JSON.stringify({ ...record, bundlePath: join(w.legacyDir, 'Plan.app') }));
    return { installId, bundle: join(w.legacyDir, 'Plan.app') };
  }

  it('an app installed there stays there, installed; new installs go to the folder of now', INSTALLS, async () => {
    const w = world({ artifacts: docs, legacy: true });
    const { installId, bundle } = await installedBefore(w);
    const now = await w.apps.state('a1');
    assert.deepEqual([now.state, appField(now, 'installId').installId, appField(now, 'bundlePath').bundlePath], ['installed', installId, bundle]);
    assert.equal(checkLaunch({ manifest: present(w.real.readManifest(bundle)), bundlePath: bundle }).ok, true);
    const second = await w.apps.install('a2');
    assert.equal(appField(second.state, 'bundlePath').bundlePath, join(w.installDir, 'Notes.app'));
    assert.deepEqual([appsIn(w.legacyDir), appsIn(w.installDir)], [['Plan.app'], ['Notes.app']]);
  });

  it('renamed there, or moved to the folder of now in the Finder: claimed where it is', INSTALLS, async () => {
    const w = world({ artifacts: docs, legacy: true });
    await installedBefore(w);
    renameSync(join(w.legacyDir, 'Plan.app'), join(w.legacyDir, 'My Plan.app'));
    assert.equal(appField(await w.apps.state('a1'), 'bundlePath').bundlePath, join(w.legacyDir, 'My Plan.app'));
    mkdirSync(w.installDir, { recursive: true });
    renameSync(join(w.legacyDir, 'My Plan.app'), join(w.installDir, 'My Plan.app'));
    const now = await w.apps.state('a1');
    assert.deepEqual([now.state, appField(now, 'bundlePath').bundlePath], ['installed', join(w.installDir, 'My Plan.app')]);
    // The folder of before holds no app any more: removed at the next start.
    assert.ok(existsSync(w.legacyDir));
    await w.apps.reconcileAll();
    assert.ok(!existsSync(w.legacyDir));
    assert.ok(w.logs.some((line) => line.includes(`${w.legacyDir} holds no app any more: removed`)));
  });

  it('refreshed (the desktop app changed) in that folder, through its own staging folder', INSTALLS, async () => {
    const w = world({ artifacts: docs, legacy: true });
    const { installId, bundle } = await installedBefore(w);
    const apps = w.make({ template: { bundlePath: w.template, executable: 'x', version: () => '2.0.0+0.15.0' } });
    assert.deepEqual(await apps.refreshStale(), { [installId]: 'refreshed' });
    const [{ record }] = readRecords(w.home);
    assert.deepEqual([record.phase, record.bundlePath, record.templateVersion], ['installed', bundle, '2.0.0+0.15.0']);
    assert.equal(present(w.real.readManifest(bundle)).templateVersion, '2.0.0+0.15.0');
    assert.deepEqual(readdirSync(join(w.legacyDir, '.staging')), []);
    assert.ok(!existsSync(w.installDir), 'nothing made in the folder of now');
    assert.deepEqual(appsIn(w.legacyDir), ['Plan.app']);
  });

  it('a rebuild cut short there is put right there (the old package back in its place)', INSTALLS, async () => {
    const w = world({ artifacts: docs, legacy: true });
    const { installId, bundle } = await installedBefore(w);
    const apps = w.make({
      template: { bundlePath: w.template, executable: 'x', version: () => '2.0.0+0.15.0' },
      checkpoint: async (step) => {
        if (step === 'rebuild-aside') throw new Error('cut short');
      },
    });
    const out = await apps.refresh('a1', installId);
    assert.equal(out.rebuilt, false);
    const now = await w.apps.state('a1');
    assert.deepEqual([now.state, appField(now, 'bundlePath').bundlePath], ['installed', bundle]);
    assert.equal(present(w.real.readManifest(bundle)).templateVersion, '1.0.0+0.14.6');
    assert.deepEqual(readdirSync(join(w.legacyDir, '.staging')), []);
  });

  it('uninstalled from there; the emptied folder goes at the next start, never one with anything else in it', INSTALLS, async () => {
    const w = world({ artifacts: docs, legacy: true });
    const { installId } = await installedBefore(w);
    const out = await w.apps.uninstall('a1', installId);
    assert.equal(out.removed, true, JSON.stringify(out));
    assert.deepEqual(appsIn(w.legacyDir), []);
    writeFileSync(join(w.legacyDir, 'notes.txt'), "the person's");
    await w.apps.reconcileAll();
    assert.ok(existsSync(join(w.legacyDir, 'notes.txt')));
    rmSync(join(w.legacyDir, 'notes.txt'));
    mkdirSync(join(w.legacyDir, '.staging'));
    writeFileSync(join(w.legacyDir, '.DS_Store'), '');
    await w.apps.reconcileAll();
    assert.ok(!existsSync(w.legacyDir));
  });

  it("a record whose package is gone from there keeps the folder (Repair builds it there again)", INSTALLS, async () => {
    const w = world({ artifacts: docs, legacy: true });
    const { installId, bundle } = await installedBefore(w);
    rmSync(bundle, { recursive: true });
    const now = await w.apps.state('a1');
    assert.deepEqual([now.state, appField(now, 'reason').reason], ['needsRepair', 'missing']);
    await w.apps.reconcileAll();
    assert.ok(existsSync(w.legacyDir));
    const repaired = await w.apps.repair('a1', installId);
    assert.equal(repaired.rebuilt, true, JSON.stringify(repaired));
    assert.deepEqual(appsIn(w.legacyDir), ['Plan.app']);
  });

  it('the ops touch the folder of before only when given it, and remove only an empty one of before', () => {
    const w = world({ artifacts: docs });
    mkdirSync(join(w.legacyDir, 'X.app'), { recursive: true });
    assert.throws(() => w.real.remove(join(w.legacyDir, 'X.app')), /not inside/);
    assert.throws(() => w.real.removeEmptyFolder?.(w.legacyDir), /not an install folder of before/);
    const given = macosOps({
      installDir: w.installDir,
      legacyInstallDirs: [w.legacyDir],
      iconsDir: w.icons,
      testMode: true,
      userHome: w.userHome,
      accountHome: join(w.root, 'not-this'),
    });
    assert.throws(() => given.removeEmptyFolder?.(w.installDir), /not an install folder of before/);
    assert.equal(given.removeEmptyFolder?.(w.legacyDir), false, 'a package in it');
    assert.ok(existsSync(join(w.legacyDir, 'X.app')));
    given.remove(join(w.legacyDir, 'X.app'));
    assert.equal(given.removeEmptyFolder?.(w.legacyDir), true);
    assert.ok(!existsSync(w.legacyDir));
    // Outside HOME, the folder of before refuses too.
    const outside = macosOps({ installDir: w.installDir, legacyInstallDirs: [join(w.root, 'elsewhere')], iconsDir: w.icons, testMode: true, userHome: w.userHome, accountHome: join(w.root, 'not-this') });
    assert.throws(() => outside.remove(join(w.installDir, 'X.app')), /not inside the home/);
  });
});
