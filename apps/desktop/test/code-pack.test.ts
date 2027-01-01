/**
 * The app's code as a download of its own, without Electron: which code a start runs (`src/code-state.ts`, what
 * `src/boot.ts` asks), the state file, where a pack is put and what is refused (`src/code-pack.ts`), and the ids and the
 * signature a build gives it (`scripts/build-code-pack.ts`). The packaged app's own starts are in
 * `test/packaged/code-pack.test.ts`.
 *
 * What only macOS has (ditto, codesign, plutil) is stood in for, so these run everywhere; one test uses the real ones,
 * with an ad hoc signature, on macOS alone.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { checkCodePack, codeId, developerIdRequirement, LOCAL_REQUIREMENT, makeCodePack, shellId, shellInputs, signCodePack, withoutVersion } from '../scripts/build-code-pack.ts';
import { CODE_BUNDLE, CODE_BUNDLE_ID, CODE_PACKAGE, codePacks, type CodePackOptions } from '../src/code-pack.ts';
import { chooseCode, codeDirOf, isNewer, markBad, MAX_TRIES, ownApp, packCodeOf, packDirOf, readState, runsIn, userDataOf, writeState, type CodeState } from '../src/code-state.ts';
import { codeName, fullName, type DesktopManifest } from '../src/desktop-manifest.ts';
import { instanceRunsIn } from '../src/legacy.ts';
import { resolveProfile } from '../src/profile.ts';

const roots: string[] = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});
const scratch = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'oa-code-pack-test-')));
  roots.push(root);
  return root;
};
const SHELL = 'a'.repeat(64);
const TEAM = '22FY8U8BF9';
const MAC = process.platform === 'darwin' ? false : 'ditto and codesign are macOS only';

describe('which code a start runs', () => {
  const own = { version: '1.0.0', shell: SHELL, requirement: 'r' };
  const staged: CodeState = { version: '1.1.0', status: 'staged', tries: 0, bad: [] };
  const choose = (state: Partial<CodeState>, rest: Partial<Parameters<typeof chooseCode>[0]> = {}) =>
    chooseCode({ own, state: { ...staged, ...state }, exists: () => true, seal: () => 'ok', read: (version) => ({ version, shell: SHELL }), ...rest });

  it('a newer pack for this app, whole and signed, and each start of it counted until it works', () => {
    const first = choose({});
    assert.equal(first.pack, '1.1.0');
    assert.deepEqual(first.state, { ...staged, tries: 1 });
    assert.equal(choose({ tries: 2 }).state?.tries, 3);
    // Once its window came up it is not counted any more, whatever the count says.
    const good = choose({ status: 'good', tries: 7 });
    assert.equal(good.pack, '1.1.0');
    assert.equal(good.state, undefined);
  });

  it('after three starts that never came up, the pack is bad and the app runs its own code', () => {
    let state = staged;
    for (let start = 1; start <= MAX_TRIES; start++) {
      const choice = choose(state);
      assert.equal(choice.pack, '1.1.0', `start ${start}`);
      state = choice.state!;
    }
    const fourth = choose(state);
    assert.equal(fourth.pack, null);
    assert.deepEqual(fourth.state, { version: null, status: 'staged', tries: 0, bad: ['1.1.0'] });
  });

  it("the app's own code, and nothing looked at, when nothing cheaper lets a pack run", () => {
    const untouched = { seal: () => assert.fail('the signature was checked'), read: () => assert.fail('the pack was read') };
    for (const [state, why] of [
      [{ version: null }, 'no code pack'],
      [{ version: '1.0.0' }, 'not newer'],
      [{ version: '0.9.0' }, 'not newer'],
      [{ bad: ['1.1.0'] }, 'did not start here'],
      [{ status: 'waiting' }, 'waits for a newer runtime'],
    ] as [Partial<CodeState>, string][]) {
      const choice = choose(state, untouched);
      assert.equal(choice.pack, null);
      assert.match(choice.why, new RegExp(why));
      assert.equal(choice.state, undefined, why);
    }
    const none = choose({}, { ...untouched, own: { ...own, shell: null } });
    assert.match(none.why, /takes no code pack/);
    assert.match(choose({}, { ...untouched, exists: () => false }).why, /is gone/);
  });

  it('a pack that is not as it was signed goes, and is not bad: the next update brings it again', () => {
    const choice = choose({ tries: 1, bad: ['1.0.5'] }, { seal: () => 'broken', read: () => assert.fail('read without a signature') });
    assert.equal(choice.pack, null);
    assert.equal(choice.remove, '1.1.0');
    assert.deepEqual(choice.state, { version: null, status: 'staged', tries: 0, bad: ['1.0.5'] });
    // codesign gave no answer: nothing is known, so nothing is deleted or counted.
    const unknown = choose({}, { seal: () => 'unknown' });
    assert.deepEqual([unknown.pack, unknown.remove, unknown.state], [null, undefined, undefined]);
  });

  it('a pack for another app, or another version than its folder says, is left alone', () => {
    for (const read of [() => ({ version: '1.1.0', shell: 'b'.repeat(64) }), () => ({ version: '1.2.0', shell: SHELL }), () => null]) {
      const choice = choose({}, { read });
      assert.deepEqual([choice.pack, choice.remove, choice.state], [null, undefined, undefined]);
    }
  });

  it('a start that only hands its arguments over changes nothing', () => {
    const same = choose({}, { handsOver: true });
    assert.deepEqual([same.pack, same.state], ['1.1.0', undefined]);
    const tried = choose({ tries: MAX_TRIES }, { handsOver: true });
    assert.deepEqual([tried.pack, tried.state], [null, undefined]);
    const broken = choose({}, { handsOver: true, seal: () => 'broken' });
    assert.deepEqual([broken.pack, broken.state, broken.remove], [null, undefined, undefined]);
  });

  it('a start hands over while another one holds the lock, as the app reads it too', () => {
    const dir = scratch();
    const both = (options: Parameters<typeof runsIn>[1]) => {
      assert.equal(runsIn(dir, options), instanceRunsIn(dir, options));
      return runsIn(dir, options);
    };
    assert.equal(both({ host: 'mac' }), false);
    if (process.platform === 'win32') return;
    symlinkSync('mac-4242', join(dir, 'SingletonLock'));
    assert.equal(both({ host: 'mac', alive: (pid) => pid === 4242 }), true);
    assert.equal(both({ host: 'mac', alive: () => false }), false);
    assert.equal(both({ host: 'other', alive: () => true }), false);
  });
});

describe("the app's word on which packs it takes", () => {
  const codePack = { shell: SHELL, team: TEAM, requirement: developerIdRequirement(TEAM) };
  it('a macOS package with both says so; any other build takes none', () => {
    assert.deepEqual(ownApp({ version: '1.0.0', codePack }, 'darwin'), { version: '1.0.0', shell: SHELL, requirement: codePack.requirement });
    for (const pkg of [{ version: '1.0.0' }, { version: '1.0.0', codePack: { shell: SHELL } }, { version: '1.0.0', codePack: { requirement: 'r' } }, { version: '1.0', codePack }, null])
      assert.equal(ownApp(pkg, 'darwin').shell, null, JSON.stringify(pkg));
    assert.equal(ownApp({ version: '1.0.0', codePack }, 'win32').shell, null);
  });
  it('a release takes no pack under a requirement that does not lead to Apple', () => {
    const local = { shell: SHELL, requirement: LOCAL_REQUIREMENT };
    assert.equal(ownApp({ version: '1.0.0', desktopUpdates: false, codePack: local }, 'darwin').shell, SHELL);
    assert.equal(ownApp({ version: '1.0.0', desktopUpdates: true, codePack: local }, 'darwin').shell, null);
    assert.equal(ownApp({ version: '1.0.0', desktopUpdates: true, codePack }, 'darwin').shell, SHELL);
  });
  it("the requirement names Apple's Developer ID, our team and this bundle", () => {
    assert.equal(
      developerIdRequirement(TEAM),
      `anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "${TEAM}" and identifier "${CODE_BUNDLE_ID}"`,
    );
    for (const team of ['', 'short', `${TEAM}" or anchor trusted`]) assert.throws(() => developerIdRequirement(team), /Team ID/);
  });
});

describe("Electron's folder at start", () => {
  it('is the one the app then uses, in a test run and in the person’s', () => {
    const userHome = scratch();
    const appData = join(userHome, 'Library', 'Application Support');
    const runs: [string[], NodeJS.ProcessEnv][] = [
      [['--test-mode', '--home', join(userHome, 'a')], {}],
      [['--test-mode', `--home=${join(userHome, 'a')}`], {}],
      [['--home', join(userHome, 'a'), '--test-mode', '--home', join(userHome, 'b')], {}],
      [['--test-mode', '--home', '~/c'], {}],
      [['--test-mode'], { OPEN_ARTIFACTS_HOME: join(userHome, 'd') }],
      [['--test-mode'], { OPEN_ARTIFACT_HOME: join(userHome, 'e') }],
      [['--test-mode'], { OPEN_ARTIFACTS_HOME: join(userHome, 'd'), OPEN_ARTIFACT_HOME: join(userHome, 'e') }],
      [['--test-mode', '--home', join(userHome, 'a')], { OPEN_ARTIFACTS_HOME: join(userHome, 'd') }],
      [[], { OA_DESKTOP_TEST: '1', OPEN_ARTIFACTS_HOME: join(userHome, 'd') }],
      [['--home', join(userHome, 'a')], { OA_DESKTOP_TEST: 'yes' }],
    ];
    for (const [argv, env] of runs) {
      const profile = resolveProfile({ argv, env, packaged: true, userHome, accountHome: null, findHome: () => assert.fail('the own home') });
      assert.equal(userDataOf({ argv, env, appData, name: 'Open Artifacts', userHome }), profile.paths?.userData, JSON.stringify([argv, env]));
    }
    // A test run without a home does not start: nothing of the person's is read for it.
    assert.equal(userDataOf({ argv: ['--test-mode'], env: {}, appData, name: 'Open Artifacts', userHome }), null);
    // The person's run, whatever home it is given.
    for (const argv of [[], ['--home', join(userHome, 'a')]]) {
      assert.equal(resolveProfile({ argv, env: {}, packaged: true, userHome, accountHome: null, findHome: (home) => home }).paths, null);
      assert.equal(userDataOf({ argv, env: {}, appData, name: 'Open Artifacts', userHome }), join(appData, 'Open Artifacts'));
    }
    // The folder of before the rename, while it is the one in use (`adoptLegacyUserData`).
    mkdirSync(join(appData, 'Open Artifact'), { recursive: true });
    const now = () => userDataOf({ argv: [], env: {}, appData, name: 'Open Artifacts', userHome });
    assert.equal(now(), join(appData, 'Open Artifact'));
    mkdirSync(join(appData, 'Open Artifacts'));
    assert.equal(now(), join(appData, 'Open Artifacts'));
  });
});

describe('the state file', () => {
  it('is read field by field: a damaged one is no pack, a strange count is a pack tried often enough', () => {
    const userData = scratch();
    const none = { version: null, status: 'staged', tries: 0, bad: [] };
    assert.deepEqual(readState(userData), none);
    const state: CodeState = { version: '1.1.0', status: 'good', tries: 0, bad: ['1.0.9'] };
    writeState(userData, state);
    assert.deepEqual(readState(userData), state);
    assert.deepEqual(readdirSync(codeDirOf(userData)), ['state.json'], 'nothing is left beside it');
    const says = (text: string) => {
      writeFileSync(join(codeDirOf(userData), 'state.json'), text);
      return readState(userData);
    };
    for (const text of ['', '{"version":"1.1.0"', 'null', '[]', '{"version":"../../x"}', '{"version":"1.1"}', '{"version":"1.1.0-beta"}']) assert.deepEqual(says(text), none, text);
    assert.deepEqual(says('{"version":"1.1.0","status":"else","bad":["1.0.0","1.0.0","..",7]}'), { version: '1.1.0', status: 'staged', tries: 0, bad: ['1.0.0'] });
    for (const tries of ['-1', '1.5', '"0"', 'null']) assert.equal(says(`{"version":"1.1.0","tries":${tries}}`).tries, MAX_TRIES, tries);
  });
  it('a bad pack is forgotten as the next one, and one that is bad already leaves another alone', () => {
    const state: CodeState = { version: '1.2.0', status: 'good', tries: 0, bad: ['1.1.0'] };
    assert.deepEqual(markBad(state, '1.2.0'), { version: null, status: 'staged', tries: 0, bad: ['1.1.0', '1.2.0'] });
    assert.deepEqual(markBad(state, '1.1.0'), state);
  });
  it('versions are ordered as numbers', () => {
    assert.ok(isNewer('0.10.0', '0.9.9'));
    assert.ok(!isNewer('0.9.9', '0.10.0'));
    assert.ok(!isNewer('1.0.0', '1.0.0'));
  });
});

/** An app of version 1.0.0 with a pack of 1.1.0 ready to be taken; `change` edits the bundle before it is "zipped". */
function fixture({ version = '1.1.0', running = null as string | null, change = (_archive: string) => {} } = {}) {
  const root = scratch();
  const userData = join(root, 'user-data');
  const appDir = join(root, 'app');
  const out = join(root, 'out');
  for (const dir of [userData, appDir, out]) mkdirSync(dir);
  writeFileSync(join(appDir, 'package.json'), JSON.stringify({ name: 'open-artifacts-desktop', version: '1.0.0', codePack: { shell: SHELL, requirement: 'r' } }));
  writeFileSync(join(out, 'main.mjs'), 'export {};\n');
  writeFileSync(join(out, 'boot.mjs'), 'export {};\n');
  const archive = join(root, 'archive');
  const { bundle } = makeCodePack({ out, dir: archive, version, shell: SHELL, minRuntime: version });
  change(archive);
  const zip = join(root, 'pack.zip');
  writeFileSync(zip, `the archive of ${version}`);
  const sum = createHash('sha256').update(readFileSync(zip)).digest('hex');
  const file = { name: codeName(version), size: readFileSync(zip).length, sha256: sum };
  const manifest: DesktopManifest = { schema: 1, version, shell: SHELL, codeId: 'b'.repeat(64), minRuntime: version, importantSince: null, full: { ...file, name: fullName(version) }, code: file };
  const sealed: string[] = [];
  const lines: string[] = [];
  const open = (options: Partial<CodePackOptions> = {}) =>
    codePacks({
      userData,
      appDir,
      codeDir: running ? packCodeOf(packDirOf(userData, running)) : appDir,
      platform: 'darwin',
      log: (line) => lines.push(line),
      seal: (path) => (sealed.push(path), 'ok'),
      unpack: async (_zip, into) => cpSync(archive, into, { recursive: true, verbatimSymlinks: true }),
      plist: async (path) => Object.fromEntries([...readFileSync(path, 'utf8').matchAll(/<key>(.*?)<\/key><string>(.*?)<\/string>/g)].map(([, key, value]) => [key, value])),
      ...options,
    });
  /** A pack already in place, as an earlier update left it. */
  const place = (placed: string, minRuntime = placed) => {
    const made = makeCodePack({ out, dir: join(root, 'made'), version: placed, shell: SHELL, minRuntime });
    mkdirSync(codeDirOf(userData), { recursive: true });
    cpSync(made.bundle, packDirOf(userData, placed), { recursive: true });
  };
  return { root, userData, appDir, archive, bundle, zip, manifest, sealed, lines, open, place, names: () => (existsSync(codeDirOf(userData)) ? readdirSync(codeDirOf(userData)).sort() : []) };
}

describe('putting a pack in place', () => {
  it('a pack that is the manifest’s runs from the next start on, and only what belongs in it is there', async () => {
    const f = fixture();
    const packs = f.open();
    assert.deepEqual(packs.current, { version: '1.0.0', from: 'app', minRuntime: null });
    assert.equal(packs.shell, SHELL);
    assert.equal(packs.staged(), null);
    await packs.stage(f.zip, f.manifest);
    assert.equal(packs.staged(), '1.1.0');
    assert.deepEqual(f.names(), ['1.1.0.bundle', 'state.json']);
    assert.deepEqual(readState(f.userData), { version: '1.1.0', status: 'staged', tries: 0, bad: [] });
    assert.equal(f.sealed.length, 1);
    assert.deepEqual(readdirSync(join(packCodeOf(packDirOf(f.userData, '1.1.0')), 'out')), ['main.mjs'], 'the boot code is the app’s, never a pack’s');
    // Again, over the same one.
    await packs.stage(f.zip, f.manifest);
    assert.deepEqual(f.names(), ['1.1.0.bundle', 'state.json']);
  });

  it('anything else is refused, leaves nothing behind and keeps what was there', async () => {
    const manifest = (change: Partial<DesktopManifest>) => (m: DesktopManifest): DesktopManifest => ({ ...m, ...change });
    const code = (change: object) => (m: DesktopManifest): DesktopManifest => ({ ...m, code: { ...m.code!, ...change } });
    const edit = (file: string, change: (text: string) => string) => (archive: string) => {
      const path = join(archive, CODE_BUNDLE, 'Contents', file);
      writeFileSync(path, change(readFileSync(path, 'utf8')));
    };
    const cases: [RegExp, { change?: (archive: string) => void; manifest?: (m: DesktopManifest) => DesktopManifest; options?: Partial<CodePackOptions>; version?: string }][] = [
      [/not newer than 1\.0\.0/, { version: '1.0.0' }],
      [/not newer than 1\.0\.0/, { version: '0.9.0' }],
      [/not newer/, { manifest: manifest({ version: '../../x' }) }],
      [/has no code pack/, { manifest: manifest({ code: null }) }],
      [/for another app/, { manifest: manifest({ shell: 'c'.repeat(64) }) }],
      [/bytes, not/, { manifest: code({ size: 3 }) }],
      [/checksum/, { manifest: code({ sha256: 'c'.repeat(64) }) }],
      [/takes no code pack/, { options: { platform: 'win32' } }],
      [/not signed as this app asks/, { options: { seal: () => 'broken' } }],
      [/could not have its signature checked/, { options: { seal: () => 'unknown' } }],
      [/ditto: no/, { options: { unpack: async () => Promise.reject(new Error('ditto: no')) } }],
      [/not one bundle/, { change: (archive) => writeFileSync(join(archive, 'extra.txt'), 'x') }],
      [/not one bundle/, { change: (archive) => mkdirSync(join(archive, '__MACOSX')) }],
      [/not one bundle/, { change: (archive) => rmSync(join(archive, CODE_BUNDLE), { recursive: true }) }],
      [/says it is other\.app/, { change: edit('Info.plist', (text) => text.replace(CODE_BUNDLE_ID, 'other.app')) }],
      [/says it is .* 1\.1\.1/, { change: edit('Info.plist', (text) => text.replaceAll('1.1.0', '1.1.1')) }],
      [/differs from its manifest: version/, { change: edit('Resources/package.json', (text) => text.replace('"version": "1.1.0"', '"version": "1.1.1"')) }],
      [/differs from its manifest: shell/, { change: edit('Resources/package.json', (text) => text.replace(SHELL, 'c'.repeat(64))) }],
      [/differs from its manifest: minRuntime/, { manifest: manifest({ minRuntime: '1.0.0' }) }],
      [/differs from its manifest: name/, { change: edit('Resources/package.json', (text) => text.replace(CODE_PACKAGE, 'open-artifacts-desktop')) }],
      [/has no code/, { change: (archive) => rmSync(join(archive, CODE_BUNDLE, 'Contents', 'Resources', 'out', 'main.mjs')) }],
    ];
    if (process.platform !== 'win32')
      cases.push(
        [/something else than a file/, { change: (archive) => symlinkSync('/etc/hosts', join(archive, CODE_BUNDLE, 'Contents', 'Resources', 'out', 'hosts')) }],
        [/not one bundle/, { change: (archive) => (rmSync(join(archive, CODE_BUNDLE), { recursive: true }), symlinkSync('/', join(archive, CODE_BUNDLE))) }],
      );
    for (const [says, { change, manifest: other = (m: DesktopManifest) => m, options = {}, version }] of cases) {
      const f = fixture({ change, version });
      f.place('1.0.5');
      writeState(f.userData, { version: '1.0.5', status: 'good', tries: 0, bad: ['1.0.4'] });
      await assert.rejects(f.open(options).stage(f.zip, other(f.manifest)), says);
      assert.deepEqual(f.names(), ['1.0.5.bundle', 'state.json'], String(says));
      assert.deepEqual(readState(f.userData), { version: '1.0.5', status: 'good', tries: 0, bad: ['1.0.4'] }, String(says));
    }
  });

  it('a pack that did not start here is not taken again', async () => {
    const f = fixture();
    writeState(f.userData, { version: null, status: 'staged', tries: 0, bad: ['1.1.0'] });
    const packs = f.open();
    assert.deepEqual(packs.bad(), ['1.1.0']);
    await assert.rejects(packs.stage(f.zip, f.manifest), /did not start here/);
  });
});

describe('the code that runs says that it works', () => {
  it('a pack is kept, and the older ones go', async () => {
    const f = fixture({ version: '1.2.0', running: '1.1.0' });
    for (const version of ['1.0.5', '1.1.0']) f.place(version, '1.0.9');
    mkdirSync(join(codeDirOf(f.userData), 'staging-left-by-a-crash'));
    writeState(f.userData, { version: '1.1.0', status: 'staged', tries: 2, bad: [] });
    const packs = f.open();
    assert.deepEqual(packs.current, { version: '1.1.0', from: 'pack', minRuntime: '1.0.9' });
    assert.equal(packs.staged(), null, 'the one that runs is not one that waits for a start');
    packs.confirm();
    assert.deepEqual(readState(f.userData), { version: '1.1.0', status: 'good', tries: 0, bad: [] });
    assert.deepEqual(f.names(), ['1.1.0.bundle', 'state.json']);
    // An update while it runs: said again (its page loaded anew), the newer one keeps its own count and both stay.
    await packs.stage(f.zip, f.manifest);
    packs.confirm();
    assert.deepEqual(readState(f.userData), { version: '1.2.0', status: 'staged', tries: 0, bad: [] });
    assert.deepEqual(f.names(), ['1.1.0.bundle', '1.2.0.bundle', 'state.json']);
    assert.equal(packs.staged(), '1.2.0');
  });

  it("the app's own code, as new as the packs since a whole update, needs none of them", () => {
    const f = fixture();
    f.place('1.0.0');
    writeState(f.userData, { version: '1.0.0', status: 'good', tries: 0, bad: ['0.9.0', '1.3.0'] });
    f.open().confirm();
    assert.deepEqual(readState(f.userData), { version: null, status: 'staged', tries: 0, bad: ['1.3.0'] });
    assert.deepEqual(f.names(), ['state.json']);
  });

  it("the app's own code leaves a pack for its next start, and writes nothing where no pack ever was", () => {
    const f = fixture();
    f.open().confirm();
    assert.deepEqual(f.names(), []);
    f.place('1.1.0');
    const state: CodeState = { version: '1.1.0', status: 'staged', tries: 1, bad: [] };
    writeState(f.userData, state);
    f.open().confirm();
    assert.deepEqual(readState(f.userData), state);
    assert.deepEqual(f.names(), ['1.1.0.bundle', 'state.json']);
  });
});

describe('a pack without its runtime', () => {
  it("waits while the app's own code runs, and runs again once the runtime is there, with no new download", () => {
    const f = fixture({ running: '1.1.0' });
    f.place('1.1.0', '1.0.9');
    writeState(f.userData, { version: '1.1.0', status: 'good', tries: 0, bad: [] });
    assert.equal(f.open().stepBack('1.0.8'), true);
    assert.equal(readState(f.userData).status, 'waiting');
    const own = f.open({ codeDir: f.appDir });
    assert.equal(own.staged(), null);
    own.confirm();
    assert.deepEqual(f.names(), ['1.1.0.bundle', 'state.json'], 'it is kept');
    for (const runtime of [null, '1.0.8', 'x']) assert.equal(own.stepBack(runtime), false);
    assert.equal(readState(f.userData).status, 'waiting');
    assert.equal(own.stepBack('1.0.9'), false);
    assert.deepEqual(readState(f.userData), { version: '1.1.0', status: 'staged', tries: 0, bad: [] });
    assert.equal(own.staged(), '1.1.0');
  });
  it('says no when that could not be written down, so that the app is not started over and over', { skip: process.platform === 'win32' }, () => {
    const f = fixture({ running: '1.1.0' });
    f.place('1.1.0');
    writeState(f.userData, { version: '1.1.0', status: 'good', tries: 0, bad: [] });
    const packs = f.open();
    // A folder where the state's temporary file goes.
    mkdirSync(join(codeDirOf(f.userData), `state.json.${process.pid}.tmp`, 'in-the-way'), { recursive: true });
    assert.equal(packs.stepBack('1.0.0'), false);
  });
});

describe('what a build gives a pack', () => {
  it('the code id leaves out the version, the release notes, the probe and the boot code, and nothing else', () => {
    const build = (version: string, change: (out: string) => void = () => {}) => {
      const out = join(scratch(), 'out');
      for (const dir of ['renderer', 'test']) mkdirSync(join(out, dir), { recursive: true });
      const kit = `var package_default = {\n  version: "${version}",\n  dependencies: {\n    "@openartifactsai/protocol": "${version}"\n  }\n};\n`;
      for (const [file, text] of Object.entries({ 'main.mjs': kit, 'boot.mjs': version, 'icon.png': version, 'CHANGELOG.md': version, 'test/probe.mjs': version, 'renderer/app.js': 'a' }))
        writeFileSync(join(out, file), text);
      change(out);
      return codeId(out, version);
    };
    assert.match(build('1.0.0'), /^[a-f0-9]{64}$/);
    assert.equal(build('1.0.0'), build('1.0.1'));
    assert.notEqual(build('1.0.0'), build('1.0.0', (out) => appendFileSync(join(out, 'main.mjs'), ' ')));
    assert.notEqual(build('1.0.0'), build('1.0.0', (out) => writeFileSync(join(out, 'renderer', 'app.css'), '')));
    // Another version in the code is the code's own: a change of it is a change.
    assert.equal(withoutVersion('if (isNewer(v, "1.0.0")) x = { version: "0.9.0" }', '1.0.0'), 'if (isNewer(v, "1.0.0")) x = { version: "0.9.0" }');
    assert.throws(() => codeId(scratch(), '1.0.0'), /no build/);
  });

  it('the shell id changes with Electron, the boot code, the signature asked for and the Info.plist, and not by itself', () => {
    const inputs = { electron: '45.0.0', boot: 'boot', requirement: 'r' };
    const id = (change: Partial<Parameters<typeof shellInputs>[0]> = {}) => shellId(shellInputs({ ...inputs, ...change }));
    assert.match(id(), /^[a-f0-9]{64}$/);
    assert.equal(id(), id());
    const ids = [id(), id({ electron: '45.0.1' }), id({ boot: 'boot ' }), id({ requirement: 's' }), id({ urlScheme: true })];
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(!JSON.stringify(shellInputs(inputs)).includes(JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')).version), 'a release alone does not change it');
  });

  it('the boot code uses nothing of the repository but code-state.ts, which uses nothing of it', () => {
    const src = join(import.meta.dirname, '..', 'src');
    const imports = (file: string) => [...readFileSync(join(src, file), 'utf8').matchAll(/from '([^']+)'/g)].map((match) => match[1]!).filter((from) => !from.startsWith('node:'));
    assert.deepEqual(imports('boot.ts').sort(), ['./code-state.ts', 'electron']);
    assert.deepEqual(imports('code-state.ts'), []);
  });

  it('a release signs it with the Developer ID of the app, timestamped, from the release’s keychain', () => {
    const signing = { identity: 'C'.repeat(40), team: TEAM, keychain: '/tmp/test.keychain-db' };
    const details = `Authority=Developer ID Application: Name (${TEAM})\nTeamIdentifier=${TEAM}\nTimestamp=now`;
    const calls: string[][] = [];
    const answering = (answer: string) => (program: string, args: string[]) => {
      calls.push([program, ...args]);
      return args.includes('-d') ? answer : '';
    };
    signCodePack('x.bundle', signing, answering(details));
    assert.deepEqual(calls[0], ['codesign', '--force', '--sign', signing.identity, '--timestamp', '--keychain', signing.keychain, 'x.bundle']);
    for (const missing of [/Timestamp=.*/, /Authority=.*/, /TeamIdentifier=.*/]) assert.throws(() => signCodePack('x.bundle', signing, answering(details.replace(missing, ''))), /misses/);
    calls.length = 0;
    signCodePack('x.bundle', null, answering(''));
    assert.deepEqual(calls, [['codesign', '--force', '--sign', '-', 'x.bundle']]);
  });

  it('with macOS’s own tools: an app takes its pack, and no other signature', { skip: MAC }, async () => {
    const root = scratch();
    const out = join(root, 'out');
    mkdirSync(out);
    writeFileSync(join(out, 'main.mjs'), 'export {};\n');
    const build = makeCodePack({ out, dir: root, version: '1.1.0', shell: SHELL, minRuntime: '1.1.0' });
    signCodePack(build.bundle, null, (program, args) => execFileSync(program, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
    const zip = join(root, 'pack.zip');
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--noextattr', '--noacl', '--keepParent', build.bundle, zip]);
    const app = (requirement: string) => ({ version: '1.1.0', codePack: { shell: SHELL, requirement } });
    await checkCodePack(zip, app(LOCAL_REQUIREMENT), build);
    await assert.rejects(checkCodePack(zip, app(developerIdRequirement(TEAM)), build), /not signed as this app asks/);
    await assert.rejects(checkCodePack(zip, { ...app(LOCAL_REQUIREMENT), desktopUpdates: true }, build), /takes packs for null/);
  });
});
