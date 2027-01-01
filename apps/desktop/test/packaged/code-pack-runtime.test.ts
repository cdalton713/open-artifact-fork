/**
 * A code pack that needs a newer runtime than the packaged app carries (`npm run package` first; macOS only, and not with
 * a release build in `dist/`, which takes no pack signed here): without one the app steps back to its own code and starts
 * again; once one is here the pack waits no longer, and the service is brought to it at the next start.
 *
 * The pack holds the app's whole code (`out/`), so this is `main.ts` as an installed app runs it.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { makeCodePack, packageOfApp, signCodePack } from '../../scripts/build-code-pack.ts';
import { codeDirOf, packDirOf, readState, writeState } from '../../src/code-state.ts';
import { launchApp, type TestApp } from '../lib/app.ts';
import { present } from '../lib/assertions.ts';
import { APP, daemonState, freePort, leftovers, makeProfile, stopDaemon, until, type TestProfile } from '../lib/env.ts';
import { CARRIED, runtimeFolderOf } from '../lib/registry.ts';

const T = { timeout: 120_000 };
const MAC = process.platform === 'darwin';
const BUNDLE = join(APP, 'dist', 'Open Artifacts-darwin-arm64', 'Open Artifacts.app');
const BINARY = join(BUNDLE, 'Contents', 'MacOS', 'Open Artifacts');
const own = MAC && existsSync(BINARY) ? (packageOfApp(BUNDLE) as { desktopUpdates: boolean; codePack: { shell: string } }) : null;
const NEWER = '99.0.0';
const skip = !MAC ? 'code packs are macOS only' : own?.desktopUpdates ? 'a release build takes only packs signed with the Developer ID' : false;

describe('a code pack and the runtime it needs', { skip }, () => {
  let profile: TestProfile;
  let port: number;
  let userData: string;
  let app: TestApp | null = null;
  const start = async () => (app = await launchApp(profile, port, { binary: BINARY }));
  const up = async (of: TestApp) => !!(await fetch(`http://127.0.0.1:${of.debugPort}/json/version`).catch(() => null))?.ok;
  const page = async (of: TestApp) => decodeURIComponent(await of.chrome.evaluate<string>('location.href'));

  before(async () => {
    assert.ok(own, `${BUNDLE} is missing: run npm run package in apps/desktop`);
    profile = makeProfile('oa-desktop-pack-runtime-');
    port = await freePort();
    userData = join(profile.oaHome, 'desktop', 'user-data');
    const build = makeCodePack({ out: join(APP, 'out'), dir: join(profile.root, 'pack'), version: NEWER, shell: own.codePack.shell, minRuntime: NEWER });
    signCodePack(build.bundle, null, (program, args) => execFileSync(program, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
    mkdirSync(codeDirOf(userData), { recursive: true });
    cpSync(build.bundle, packDirOf(userData, NEWER), { recursive: true });
    writeState(userData, { version: NEWER, status: 'staged', tries: 0, bad: [] });
  });
  after(async () => {
    await app?.quit({ force: true }).catch(() => {});
    await stopDaemon(profile);
    const left = leftovers(profile);
    rmSync(profile.root, { recursive: true, force: true });
    assert.deepEqual(left, [], 'processes of the test profile still run');
  });

  it("with no runtime new enough here the app starts again on its own code, and the pack waits", T, async () => {
    const first = await start();
    await first.line(/\[boot\] code pack 99\.0\.0: start 1 of 3/);
    await first.line(new RegExp(`code pack 99\\.0\\.0 needs runtime 99\\.0\\.0, the newest here is ${CARRIED.replaceAll('.', '\\.')}: back to the app's own code`));
    assert.ok(await until(() => first.exited, 30_000), 'it still runs');
    assert.deepEqual(readState(userData), { version: NEWER, status: 'waiting', tries: 0, bad: [] });
    // Started again by Electron, so no child of this process: reached through the DevTools port.
    await first.connect();
    assert.match(await page(first), /\/app\.asar\/out\/renderer\//);
    assert.ok(await until(async () => (await first.state().catch(() => null))?.connected, 60_000), 'it did not come up');
    assert.equal(present(daemonState(profile)).version, CARRIED);
  });

  it('once one is here the pack runs from the next start on, with the service on that runtime', T, async () => {
    runtimeFolderOf(NEWER, join(profile.oaHome, 'runtime', NEWER));
    await present(app).chrome.evaluate('desktop.runtime.get(true)');
    assert.ok(await until(() => readState(userData).status === 'staged', 20_000), JSON.stringify(readState(userData)));
    // Quit as the person would: the service runs on, for the other apps.
    await present(app).chrome.evaluate('desktop.test.quit(true)').catch(() => {});
    assert.ok(await until(async () => !(await up(present(app))), 20_000), 'the app still runs');
    const next = await start();
    await next.line(/\[boot\] code pack 99\.0\.0: start 1 of 3/);
    await next.line(/\[desktop\] ready /, 90_000);
    await next.connect();
    assert.match(await page(next), /\/code\/99\.0\.0\.bundle\/Contents\/Resources\/out\/renderer\//);
    assert.ok(await until(() => daemonState(profile)?.version === NEWER, 30_000), JSON.stringify(daemonState(profile)));
    assert.ok(await until(() => readState(userData).status === 'good', 20_000), JSON.stringify(readState(userData)));
    // One version, the pack's: the app around it says another.
    const view = await next.chrome.evaluate<import('../../src/app-update.ts').AppUpdateView>('desktop.updates.get()');
    assert.equal(view.current, NEWER);
  });
});
