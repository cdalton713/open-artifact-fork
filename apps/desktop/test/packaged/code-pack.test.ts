/**
 * Code packs with the packaged app (`npm run package` first): which code a real start of it runs (`src/boot.ts`). Run with
 * `npm run test:packaged`; macOS only, as packs are.
 *
 * Every start is `packaged.test.ts`'s (`launchApp` with `{ binary }`: a throwaway home, a port that is not 4800, test
 * mode), so Electron's folder, and the packs in it, are `<home>/desktop/user-data`. The packs are made and signed here, ad
 * hoc, which only a local build takes; they are put in place by the app's own `stage()`. Most hold a stand-in
 * (`test/lib/stand-in-code.ts`); one holds the app's whole code under a higher version.
 *
 * With a release build in `dist/` (the release workflow packages with the Developer ID first) no pack can be signed here,
 * on purpose: then only what such a build refuses is checked.
 */
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, afterEach, describe, it } from 'node:test';
import { makeCodePack, packageOfApp, signCodePack } from '../../scripts/build-code-pack.ts';
import { codePacks } from '../../src/code-pack.ts';
import { codeDirOf, packCodeOf, packDirOf, readState, writeState, type CodeState } from '../../src/code-state.ts';
import { codeName, fullName, type DesktopManifest } from '../../src/desktop-manifest.ts';
import { appsOn, forgetLaunchedDefaults, launchApp, launchArtifactApp, type TestApp, type TestArtifactApp } from '../lib/app.ts';
import { present } from '../lib/assertions.ts';
import { APP, freePort, leftovers, makeProfile, stopDaemon, until, type TestProfile } from '../lib/env.ts';

const T = { timeout: 240_000 };
const MAC = process.platform === 'darwin';
const BUNDLE = join(APP, 'dist', 'Open Artifacts-darwin-arm64', 'Open Artifacts.app');
const binaryOf = (bundle: string) => join(bundle, 'Contents', 'MacOS', 'Open Artifacts');
const own = MAC && existsSync(binaryOf(BUNDLE)) ? (packageOfApp(BUNDLE) as { version: string; desktopUpdates: boolean; codePack: { shell: string; requirement: string } }) : null;
const RELEASE = own?.desktopUpdates === true;
const NEWER = '99.0.0';
const exec = (program: string, args: string[]) => execFileSync(program, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

describe('the packaged app and its code packs', { skip: MAC ? false : 'code packs are macOS only' }, () => {
  let profile: TestProfile;
  let port: number;
  let userData: string;
  const running = new Set<TestApp | TestArtifactApp>();
  const local = { ...T, skip: RELEASE ? 'a release build takes only packs signed with the Developer ID' : false };

  before(() => assert.ok(own, `${BUNDLE} is missing: run npm run package in apps/desktop`));
  beforeEach(async () => {
    profile = makeProfile('oa-desktop-pack-');
    port = await freePort();
    userData = join(profile.oaHome, 'desktop', 'user-data');
    mkdirSync(userData, { recursive: true });
  });
  afterEach(async () => {
    for (const app of running) await app.quit({ force: true }).catch(() => {});
    running.clear();
    await stopDaemon(profile);
    forgetLaunchedDefaults();
    const left = leftovers(profile);
    rmSync(profile.root, { recursive: true, force: true });
    assert.deepEqual(left, [], 'processes of the test profile still run');
  });

  /** A signed pack: of the stand-in in `mode`, or of the app's own code. */
  const make = (what: 'works' | 'silent' | 'stays' | 'throws' | 'app', { version = NEWER, shell = own!.codePack.shell } = {}) => {
    const dir = join(profile.root, `pack-${what}-${version}`);
    let out = join(APP, 'out');
    if (what !== 'app') {
      out = join(dir, 'out');
      buildSync({
        entryPoints: [join(APP, 'test', 'lib', 'stand-in-code.ts')],
        outfile: join(out, 'main.mjs'),
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node22',
        external: ['electron'],
        define: { STAND_IN_MODE: JSON.stringify(what) },
        logLevel: 'warning',
      });
    }
    const build = makeCodePack({ out, dir, version, shell, minRuntime: own!.version });
    signCodePack(build.bundle, null, exec);
    return build;
  };
  /** Downloaded and put in place, as an update does it. */
  const stage = async (...args: Parameters<typeof make>) => {
    const { bundle, version, shell, minRuntime } = make(...args);
    const zip = join(profile.root, `${version}.zip`);
    exec('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--noextattr', '--noacl', '--keepParent', bundle, zip]);
    const bytes = readFileSync(zip);
    const file = { name: codeName(version), size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    const manifest: DesktopManifest = { schema: 1, version, shell, codeId: '', minRuntime, importantSince: null, full: { ...file, name: fullName(version) }, code: file };
    const around = join(profile.root, 'around');
    mkdirSync(around, { recursive: true });
    writeFileSync(join(around, 'package.json'), JSON.stringify(own));
    await codePacks({ userData, appDir: around, codeDir: around }).stage(zip, manifest);
  };
  /** Put there by other means than an update. */
  const place = (folder: string, state: Partial<CodeState>, ...args: Parameters<typeof make>) => {
    const { bundle, version } = make(...args);
    mkdirSync(codeDirOf(folder), { recursive: true });
    cpSync(bundle, packDirOf(folder, version), { recursive: true });
    writeState(folder, { version, status: 'staged', tries: 0, bad: [], ...state });
  };
  const start = async () => {
    const app = await launchApp(profile, port, { binary: binaryOf(BUNDLE) });
    running.add(app);
    return app;
  };
  const boot = async (app: TestApp | TestArtifactApp) => (await app.line(/^\[boot\] /)).replace('[boot] ', '');
  const ended = async (app: TestApp) => {
    assert.ok(await until(() => app.exited, 30_000), `still runs:\n${app.lines.join('\n')}`);
    return app.exited;
  };
  /** The app's own code came up as always. */
  const ownCodeRuns = async (app: TestApp) => {
    await app.line(/\[desktop\] ready /, 90_000);
    await app.connect();
    assert.ok(await app.state());
    const page = await app.chrome.evaluate<string>('location.href');
    assert.ok(decodeURIComponent(page).includes('/app.asar/out/renderer/'), page);
  };

  it('without a pack the app runs its own code', T, async () => {
    const app = await start();
    assert.equal(await boot(app), `the app's own code ${own!.version}: no code pack`);
    await ownCodeRuns(app);
    assert.equal(existsSync(codeDirOf(userData)), false, 'nothing is written for it');
  });

  it('a good pack runs, before Electron is ready, and is confirmed', local, async () => {
    await stage('works');
    const first = await start();
    assert.equal(await boot(first), `code pack ${NEWER}: start 1 of 3`);
    const line = await first.line(/\[stand-in\] ready /);
    assert.deepEqual(JSON.parse(line.slice(line.indexOf('{'))), {
      current: { version: NEWER, from: 'pack', minRuntime: own!.version },
      around: own!.version,
      beforeReady: true,
    });
    assert.equal((await ended(first))?.code, 0);
    assert.deepEqual(readState(userData), { version: NEWER, status: 'good', tries: 0, bad: [] });
    const second = await start();
    assert.equal(await boot(second), `code pack ${NEWER}: it works here`);
    await ended(second);
  });

  it("the app's whole code runs from a pack: its window, its page and a document", local, async () => {
    await stage('app');
    const app = await start();
    assert.equal(await boot(app), `code pack ${NEWER}: start 1 of 3`);
    await app.line(/\[desktop\] ready /, 90_000);
    await app.connect();
    const page = decodeURIComponent(await app.chrome.evaluate<string>('location.href'));
    assert.ok(page.includes(`/code/${NEWER}.bundle/Contents/Resources/out/renderer/index.html`), page);
    assert.ok(await until(async () => JSON.stringify(await app.menu()).includes('"new:docs"'), 20_000), 'File ▸ New has no types');
    const made = await app.command('new:docs');
    assert.ok(made.ok, JSON.stringify(made));
    assert.ok(await until(async () => (await app.state()).tabs.find((tab) => tab.id === made.value.id)?.status === 'ready', 30_000), 'the document did not open');
  });

  for (const [what, change] of [
    ['a file changed', (code: string) => appendFileSync(join(code, 'out', 'main.mjs'), '\n')],
    ['a file added', (code: string) => writeFileSync(join(code, 'out', 'more.mjs'), '')],
    ['a file gone', (code: string) => rmSync(join(code, 'package.json'))],
  ] as const) {
    it(`a pack with ${what} since it was signed is deleted, not held against its version, and the app's own code runs`, local, async () => {
      await stage('works');
      change(packCodeOf(packDirOf(userData, NEWER)));
      const app = await start();
      assert.equal(await boot(app), `the app's own code ${own!.version}: code pack ${NEWER} is not as it was signed`);
      await ownCodeRuns(app);
      assert.equal(existsSync(packDirOf(userData, NEWER)), false);
      assert.deepEqual(readState(userData), { version: null, status: 'staged', tries: 0, bad: [] });
    });
  }

  it("a pack that throws is marked bad, and the app starts again with its own code", local, async () => {
    await stage('throws');
    const app = await start();
    assert.equal(await boot(app), `code pack ${NEWER}: start 1 of 3`);
    await app.line(/\[boot\] code pack 99\.0\.0 did not start, the app's own code does: Error: this stand-in throws/);
    assert.equal((await ended(app))?.code, 0);
    assert.deepEqual(readState(userData), { version: null, status: 'staged', tries: 0, bad: [NEWER] });
    // The new process is no child of this one (Electron starts it once the first has ended, with the same arguments): it
    // is reached through the DevTools port, and shut down there.
    await app.connect();
    const page = decodeURIComponent(await app.chrome.evaluate<string>('location.href'));
    assert.ok(page.includes('/app.asar/out/renderer/'), page);
    assert.ok(await until(async () => (await app.state().catch(() => null))?.connected, 60_000), 'it did not come up');
    await app.chrome.evaluate('desktop.test.quit(true)').catch(() => {});
    await stopDaemon(profile);
    assert.ok(await until(() => leftovers(profile).length === 0, 20_000), 'the app that was started again still runs');
    // And every start after it.
    const next = await start();
    assert.equal(await boot(next), `the app's own code ${own!.version}: no code pack`);
    await ownCodeRuns(next);
  });

  it('a pack that never says it works is dropped after three starts', local, async () => {
    await stage('silent');
    for (let n = 1; n <= 3; n++) {
      const app = await start();
      assert.equal(await boot(app), `code pack ${NEWER}: start ${n} of 3`);
      await ended(app);
      assert.equal(readState(userData).tries, n);
    }
    const fourth = await start();
    assert.equal(await boot(fourth), `the app's own code ${own!.version}: code pack ${NEWER} never came up in 3 starts`);
    await ownCodeRuns(fourth);
    assert.deepEqual(readState(userData).bad, [NEWER]);
  });

  it('a second start only hands its arguments over, and is not held against the pack', local, async () => {
    await stage('stays');
    const first = await start();
    await first.line(/\[stand-in\] ready /);
    const second = await start();
    assert.equal(await boot(second), `code pack ${NEWER}: another start runs: not counted`);
    await second.line(/\[stand-in\] handed over/);
    await ended(second);
    assert.equal(readState(userData).tries, 1);
    // Ended hard, the lock stays behind and names a process that is gone: the next start is counted again.
    first.child.kill('SIGKILL');
    await ended(first);
    const third = await start();
    assert.equal(await boot(third), `code pack ${NEWER}: start 2 of 3`);
    await third.line(/\[stand-in\] ready /);
  });

  it('a pack for another app around it is ignored', local, async () => {
    place(userData, {}, 'works', { shell: 'f'.repeat(64) });
    const app = await start();
    assert.equal(await boot(app), `the app's own code ${own!.version}: code pack ${NEWER} is for another app`);
    await ownCodeRuns(app);
  });

  it('an artifact installed as an app keeps the code it was made with', T, async () => {
    const desktop = await start();
    await desktop.line(/\[desktop\] ready /, 90_000);
    await desktop.connect();
    assert.ok(await until(async () => JSON.stringify(await desktop.menu()).includes('"new:docs"'), 20_000), 'File ▸ New has no Docs');
    const made = await desktop.command('new:docs');
    assert.ok(made.ok, JSON.stringify(made));
    const { state } = await appsOn(() => desktop)('install', made.value.id);
    assert.ok(state.state === 'installed', JSON.stringify(state));
    await desktop.quit({ force: true });
    // A pack where the desktop app looks, and one in this app's own folder.
    for (const folder of [userData, join(profile.oaHome, 'desktop', 'apps', state.installId)]) place(folder, { status: 'good' }, 'works');
    const bundle = join(profile.home, 'Applications', 'Open Artifacts Apps', `${state.displayName}.app`);
    const app = await launchArtifactApp(profile, port, { binary: binaryOf(bundle) });
    running.add(app);
    assert.equal(await boot(app), `the app's own code ${own!.version}: an artifact installed as an app`);
    const ready = await app.ready();
    assert.equal(ready.problem, null, JSON.stringify(ready));
  });

  it('a release build refuses a pack that is not signed with the Developer ID', { ...T, skip: RELEASE ? false : 'dist/ holds a local build' }, async () => {
    place(userData, { status: 'good' }, 'works');
    const app = await start();
    assert.equal(await boot(app), `the app's own code ${own!.version}: code pack ${NEWER} is not as it was signed`);
    await ownCodeRuns(app);
    assert.equal(existsSync(packDirOf(userData, NEWER)), false);
  });

  after(() => assert.equal(running.size, 0));
});
