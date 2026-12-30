import type { ArtifactView } from '@openartifactsai/protocol';
import type { RuntimeView } from '../src/runtime.ts';
import type { TestApp } from './lib/app.ts';
import type { TestProfile } from './lib/env.ts';
/**
 * One update for the app and the runtime, where the app updates itself: test mode's `--app-update <versions>` stands in
 * for releases on GitHub (nothing is fetched or installed) and a fake npm registry has a newer runtime too.
 *
 * - The release notes are no panel: a quiet dot on the version beside the title until the changelog was opened.
 * - A newer runtime on npm is not offered: no panel at the top of the library, no Check in the service panel, one
 *   group of updates in Settings.
 * - The app's own release is the sidebar's button, the dot on the version and an Update button in the changelog.
 * - A runtime updated elsewhere first: the app downloads its release by itself.
 * - A newer release that comes out while that one waits for a restart: offered beside it, then installed in its place.
 */
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { launchApp, library } from './lib/app.ts';
import { present } from './lib/assertions.ts';
import { daemonState, freePort, leftovers, makeProfile, stopDaemon, until } from './lib/env.ts';
import { CARRIED, runtimeTarballOf, startRegistry } from './lib/registry.ts';

const T = { timeout: 240_000 };
const NEWER = '0.99.0';
/** Out once `NEWER` is downloaded. */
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

  before(async () => {
    profile = makeProfile('oa-desktop-one-update-');
    registry = await startRegistry([{ version: NEWER, tarball: runtimeTarballOf(NEWER, profile.tmp) }]);
    app = await launchApp(profile, await freePort(), {
      args: ['--app-update', `${NEWER},${LATER}`],
      env: { OPEN_ARTIFACTS_RUNTIME_UPDATE: undefined, OPEN_ARTIFACTS_REGISTRY: registry.url },
    });
    await app.line(/\[desktop\] ready /);
    await app.connect();
    // A tab stays open, so the daemon does not switch to a downloaded runtime by itself.
    const doc: ArtifactView = await library(daemonState(profile), 'artifacts.create', { type: 'docs', title: 'Ferry', blank: true, folder: join(profile.artifacts, 'ferry') });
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

  it('a newer runtime on npm is not offered; Settings has one group of updates', T, async () => {
    // As the daemon's own background check, or another app, would find it.
    await library(daemonState(profile), 'runtime.check', {});
    assert.ok(await until(async () => (await run<RuntimeView>('desktop.runtime.get(true)')).available === NEWER, 60_000));
    assert.equal(await exists('open-artifacts-update'), false);
    assert.equal(await exists('open-artifacts-update-line'), false);
    assert.equal(await click('service-status'), true);
    assert.ok(await waitFor(`!!${at('runtime-line')}`));
    assert.match(await text('runtime-line'), /together with the app|随 App/);
    assert.equal(await exists('runtime-check'), false);
    await run(`document.querySelector('[data-testid=service-panel] .icon-button').click()`);
    await click('nav-settings');
    assert.ok(await waitFor(`!!document.querySelector('.oa-set-nav-item[data-section=service]')`));
    await run(`document.querySelector('.oa-set-nav-item[data-section=service]').click()`);
    assert.ok(await waitFor(`!!${at('app-update-settings')}`));
    assert.equal(await exists('settings-runtime'), false);
    assert.ok(await run<boolean>(`!!document.querySelector('[data-testid=app-update-settings] [data-testid=auto-check-switch]')`));
    await click('tab-artifacts');
  });

  it("the app's release is the sidebar's button and the version's dot, with Update in the changelog", T, async () => {
    // A check may run by itself first: either way the release is found, and nothing is downloaded unasked.
    await run(`desktop.updates.do('check')`);
    assert.ok(await until(async () => (await updates()).phase === 'available'), js(await updates()));
    assert.ok(await waitFor(`!!${at('app-update-button')} && ${at('open-artifacts-version')}?.dataset.update === 'true'`));
    assert.equal(await exists('open-artifacts-update'), false);
    await click('open-artifacts-version');
    assert.ok(await waitFor(`!!${at('open-artifacts-changelog-update')}`));
    await run(`document.querySelector('.oa-dialog-actions button').click()`);
    assert.ok(await waitFor(`!document.querySelector('.oa-changelog')`));
  });

  it('a runtime updated elsewhere first brings the app to it without asking', T, async () => {
    assert.equal((await updates()).autoDownload, false);
    await library(daemonState(profile), 'runtime.update', {});
    const rt = await run<RuntimeView>('desktop.runtime.get(true)');
    assert.equal(rt.pending, NEWER, js(rt));
    assert.ok(await until(async () => (await updates()).phase === 'ready', 30_000), js(await updates()));
    assert.match(await text('app-update-button'), /Restart|重启更新/);
    assert.equal(await exists('open-artifacts-update'), false, 'no "restart the service" panel');
    // The button opens the window with Restart and Update.
    assert.equal(await click('app-update-button'), true);
    assert.ok(await waitFor(`!!${at('app-update-dialog-install')}`));
    await click('app-update-later');
  });

  it('a release that comes out while one waits for a restart is offered beside it and takes its place', T, async () => {
    // Opening the window looked again, and nothing is downloaded unasked: the service is on the version that is ready.
    const standing = async () => { const { phase, release, staged } = await updates(); return `${phase} ${release?.version} ${staged?.version}`; };
    assert.ok(await until(async () => (await standing()) === `available ${LATER} ${NEWER}`, 10_000), await standing());
    await click('nav-settings');
    assert.ok(await waitFor(`!!document.querySelector('.oa-set-nav-item[data-section=service]')`));
    await run(`document.querySelector('.oa-set-nav-item[data-section=service]').click()`);
    assert.ok(await waitFor(`!!${at('app-update-staged')}`));
    assert.match(await text('app-update-line'), /0\.99\.1/);
    assert.match(await text('app-update-staged'), /0\.99\.0/);
    assert.match(await text('app-update-install'), /0\.99\.0/);
    assert.equal(await exists('app-update-download'), true);
    // The sidebar offers the newer one again; its window has both.
    assert.match(await text('app-update-button'), /^(Update|更新)$/);
    assert.equal(await click('app-update-button'), true);
    assert.ok(await until(async () => (await standing()) === `ready ${LATER} ${LATER}`, 10_000), await standing());
    assert.ok(await waitFor(`/Restart|重启更新/.test(${at('app-update-button')}?.textContent ?? '') && !${at('app-update-staged')}`));
    // Check stays available while an update is ready, and leaves it so.
    assert.equal(await click('app-update-check'), true);
    assert.ok(await until(async () => (await standing()) === `ready ${LATER} ${LATER}`, 10_000), await standing());
    assert.equal(await click('app-update-dialog-install'), true);
    await app.line(/test mode does not install 0\.99\.1/);
  });
});
