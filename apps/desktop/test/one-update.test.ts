import type { ArtifactView } from '@openartifactsai/protocol';
import type { RuntimeView } from '../src/runtime.ts';
import type { TestApp } from './lib/app.ts';
import type { TestProfile } from './lib/env.ts';
/**
 * One update for the app and the service behind it, where the app updates itself: test mode's `--app-update <version>`
 * stands in for a release on GitHub (nothing of it is fetched or installed), and a fake npm registry has runtimes that
 * really run.
 *
 * - The release notes are no panel: a quiet dot on the version beside the title until the changelog was opened.
 * - There is one offer: the sidebar's button, the dot on the version and an Update button in the changelog. No panel at
 *   the top of the library, no Check in the service panel, one group of updates in Settings.
 * - Only the service changed (the app's release waits for a runtime the registry has not got yet): only that is
 *   downloaded, as a delta from the runtime the app carries and with its size said before, and finishing it restarts the
 *   service, after unsaved work was asked about. The window stays as it is.
 * - Another version within the day is said in Settings only, until it is asked for.
 * - A service updated elsewhere first leaves only the app's code to download, and nothing is downloaded unasked.
 */
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { launchApp, library } from './lib/app.ts';
import { present } from './lib/assertions.ts';
import { daemonState, freePort, leftovers, makeProfile, stopDaemon, until } from './lib/env.ts';
import { CARRIED, runtimeReleaseOf, runtimeTarballOf, startRegistry } from './lib/registry.ts';

const T = { timeout: 240_000 };
/** The first newer runtime on the registry: the app has no release of this version. */
const NEWER = '0.99.0';
/** The app's release, out from the start; its runtime comes to the registry later. */
const LATER = '0.99.1';
const js = (value: unknown) => JSON.stringify(value);

describe('one update for the app and the runtime', () => {
  let profile: TestProfile;
  let registry: Awaited<ReturnType<typeof startRegistry>>;
  let app: TestApp;
  const run = <V>(expression: string) => app.chrome.evaluate<V>(expression);
  const waitFor = (expression: string, timeoutMs = 20_000) => app.chrome.waitFor(expression, timeoutMs);
  const at = (testid: string) => `document.querySelector('[data-testid=${testid}]')`;
  const exists = (testid: string) => run<boolean>(`!!${at(testid)}`);
  const text = async (testid: string) => present(await run<string | null>(`${at(testid)}?.textContent ?? null`));
  const click = (testid: string) => run<boolean>(`(() => { const b = ${at(testid)}; if (!b || b.disabled) return false; b.click(); return true; })()`);
  const updates = () => run<import('../src/app-update.ts').AppUpdateView>('desktop.updates.get()');
  /** Where the update stands, in a line: the phase, what is offered and its parts, what waits to be finished. */
  const standing = async () => {
    const { phase, release, staged, quiet } = await updates();
    return [phase, release && `${release.version} (${release.parts.join('+')})`, staged && `ready ${staged.version}`, quiet && 'quiet'].filter(Boolean).join(' ');
  };
  const stands = async (expected: string, ms = 30_000) => assert.ok(await until(async () => (await standing()) === expected, ms), `${await standing()}, not ${expected}: ${js(await updates())}`);
  /** What was downloaded of the runtime (the media providers, which the app carries too, are packages of their own). */
  const tarballs = () => registry.requests.map((r) => decodeURIComponent(r.path)).filter((path) => path.startsWith('/tarballs/') && !path.includes('media-providers'));
  const settings = async () => {
    await click('nav-settings');
    assert.ok(await waitFor(`!!document.querySelector('.oa-set-nav-item[data-section=service]')`));
    await run(`document.querySelector('.oa-set-nav-item[data-section=service]').click()`);
    assert.ok(await waitFor(`!!${at('app-update-settings')}`));
  };
  let doc: ArtifactView;

  before(async () => {
    profile = makeProfile('oa-desktop-one-update-');
    const { release, delta } = await runtimeReleaseOf(NEWER, profile.tmp);
    registry = await startRegistry([release], [delta]);
    app = await launchApp(profile, await freePort(), {
      args: ['--app-update', LATER],
      env: { OPEN_ARTIFACTS_RUNTIME_UPDATE: undefined, OPEN_ARTIFACTS_REGISTRY: registry.url },
    });
    await app.line(/\[desktop\] ready /);
    await app.connect();
    // A tab stays open, so the daemon does not switch to a downloaded runtime by itself.
    doc = await library(daemonState(profile), 'artifacts.create', { type: 'docs', title: 'Ferry', blank: true, folder: join(profile.artifacts, 'ferry') });
    assert.equal((await app.open(doc.id)).ok, true);
    await run(`desktop.select('home')`);
  });

  after(async () => {
    await app?.quit();
    await stopDaemon(profile);
    await registry?.close();
    const left = leftovers(profile);
    if (!process.env.OA_DESKTOP_KEEP) rmSync(profile.root, { recursive: true, force: true });
    assert.deepEqual(left, [], 'processes of the test profile still run');
  });

  it('the notes of the version installed are a dot on it, gone once the changelog was opened', T, async () => {
    assert.ok(await waitFor(`${at('open-artifacts-version')}?.dataset.news === 'true'`), await run<string>('document.body.innerText'));
    assert.equal(await text('open-artifacts-version'), `v${CARRIED}`);
    assert.equal(await exists('open-artifacts-whats-new'), false);
    assert.equal(await run<number>(`document.querySelectorAll('.oa-page .oau-panel').length`), 0);
    assert.equal(await click('open-artifacts-version'), true);
    assert.ok(await waitFor(`!!document.querySelector('.oa-changelog .oa-release')`));
    assert.equal(await exists('open-artifacts-changelog-update'), false);
    await run(`document.querySelector('.oa-dialog-actions button').click()`);
    assert.ok(await waitFor(`!document.querySelector('.oa-changelog') && ${at('open-artifacts-version')}.dataset.news === 'false'`));
    assert.equal(await run<boolean>(`!!document.querySelector('.oa-version-dot')`), false);
  });

  it('only the service changed: that is the one offer, and nothing is downloaded unasked', T, async () => {
    // As the daemon's own background check, or another app, would find it.
    await library(daemonState(profile), 'runtime.check', {});
    assert.ok(await until(async () => (await run<RuntimeView>('desktop.runtime.get(true)')).available === NEWER, 60_000));
    await run(`desktop.updates.do('check')`);
    await stands(`available ${NEWER} (runtime)`);
    assert.ok(await waitFor(`!!${at('app-update-button')} && ${at('open-artifacts-version')}?.dataset.update === 'true'`));
    assert.equal(await exists('open-artifacts-update'), false);
    assert.equal(await exists('open-artifacts-update-line'), false);
    await click('open-artifacts-version');
    assert.ok(await waitFor(`!!${at('open-artifacts-changelog-update')}`));
    await run(`document.querySelector('.oa-dialog-actions button').click()`);
    assert.ok(await waitFor(`!document.querySelector('.oa-changelog')`));
    assert.equal(await click('service-status'), true);
    assert.ok(await waitFor(`!!${at('runtime-line')}`));
    assert.match(await text('runtime-line'), /together with the app|随 App/);
    assert.equal(await exists('runtime-check'), false);
    await run(`document.querySelector('[data-testid=service-panel] .icon-button').click()`);
    await settings();
    assert.equal(await exists('settings-runtime'), false);
    assert.ok(await run<boolean>(`!!document.querySelector('[data-testid=app-update-settings] [data-testid=auto-check-switch]')`));
    // The delta's size, not the whole package's.
    const { release } = await updates();
    assert.equal(release?.size, 300_000);
    assert.match(await text('app-update-line'), /0\.99\.0.* 0\.3 MB/);
    await click('tab-artifacts');
    assert.deepEqual(tarballs(), []);
  });

  it('it is finished by restarting the service, after unsaved work was asked about; the window stays as it is', T, async () => {
    const was = present(daemonState(profile));
    await run('window.sameWindow = true');
    assert.equal(await click('app-update-button'), true);
    await stands(`ready ${NEWER} (runtime) ready ${NEWER}`, 120_000);
    assert.deepEqual(tarballs(), [`/tarballs/@openartifactsai/cli-delta@${NEWER}-from.${CARRIED}.tgz`], 'only what changed is downloaded');
    assert.ok(await waitFor(`/Finish|完成更新/.test(${at('app-update-button')}?.textContent ?? '')`));
    assert.match(await text('app-update-dialog-install'), /^(Finish Update|完成更新)$/);
    // The service runs as it did; the version the app says it is has not changed either.
    assert.deepEqual([present(daemonState(profile)).pid, (await updates()).current], [was.pid, CARRIED]);
    await run(`desktop.test.saved(${js(doc.id)}, ${js({ state: 'unsaved', leaveLosesWork: true })})`);
    assert.equal(await click('app-update-dialog-install'), true);
    assert.ok(await waitFor(`${at('unsaved-dialog')}?.dataset.kind === 'update'`), await run<string>('document.body.innerText'));
    assert.match(await text('unsaved-dialog'), /Ferry/);
    assert.equal(await click('confirm-unsaved-cancel'), true);
    await stands(`ready ${NEWER} (runtime) ready ${NEWER}`);
    assert.equal(present(daemonState(profile)).pid, was.pid, 'the service restarted over unsaved work');
    await run(`desktop.test.saved(${js(doc.id)}, ${js({ state: 'saved', leaveLosesWork: false })})`);
    assert.equal(await click('app-update-dialog-install'), true);
    await stands('current', 90_000);
    assert.equal(present(daemonState(profile)).version, NEWER);
    assert.equal((await updates()).current, NEWER);
    assert.ok(await waitFor(`${at('open-artifacts-version')}?.textContent === ${js(`v${NEWER}`)} && !${at('app-update-button')}`, 30_000));
    assert.equal(await run<boolean>('window.sameWindow === true'), true, 'the page was loaded again');
    assert.ok(await until(async () => (await app.state()).tabs.find((t) => t.id === doc.id)?.status === 'ready', 30_000));
    await click('app-update-later');
  });

  it('another version within the day is said in Settings only, until it is asked for', T, async () => {
    registry.versions.set(LATER, { version: LATER, tarball: runtimeTarballOf(LATER, profile.tmp) });
    await library(daemonState(profile), 'runtime.check', {});
    assert.ok(await until(async () => (await run<RuntimeView>('desktop.runtime.get(true)')).available === LATER, 30_000));
    await stands(`available ${LATER} (runtime+code) quiet`);
    assert.equal((await updates()).current, NEWER);
    assert.equal(await exists('app-update-button'), false);
    await settings();
    assert.match(await text('app-update-line'), /0\.99\.1/);
    assert.equal(await click('app-update-check'), true);
    await stands(`available ${LATER} (runtime+code)`);
    assert.ok(await waitFor(`!!${at('app-update-button')}`));
  });

  it('a service updated elsewhere first leaves the app to be updated: only its code, when asked', T, async () => {
    assert.equal((await updates()).autoDownload, false);
    await library(daemonState(profile), 'runtime.update', {});
    const rt = await run<RuntimeView>('desktop.runtime.get(true)');
    assert.equal(rt.pending, LATER, js(rt));
    await stands(`available ${LATER} (code)`);
    assert.equal(await exists('open-artifacts-update'), false, 'no "restart the service" panel');
    assert.match(await text('app-update-button'), /^(Update|更新)$/);
    assert.equal(await click('app-update-button'), true);
    await stands(`ready ${LATER} (code) ready ${LATER}`);
    assert.ok(await waitFor(`/Restart|重启更新/.test(${at('app-update-button')}?.textContent ?? '')`));
    // Check stays available while an update is ready, and leaves it so.
    assert.equal(await click('app-update-check'), true);
    await stands(`ready ${LATER} (code) ready ${LATER}`);
    assert.equal(await click('app-update-dialog-install'), true);
    await app.line(/test mode does not start again on 0\.99\.1/);
  });
});
