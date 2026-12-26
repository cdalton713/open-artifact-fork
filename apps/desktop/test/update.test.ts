import type { ArtifactView } from '@openartifactsai/protocol';
import type { RuntimeView } from '../src/runtime.ts';
import type { TestApp as DesktopTestApp } from './lib/app.ts';
import { present } from './lib/assertions.ts';
import type { TestProfile } from './lib/env.ts';
/**
 * The runtime's updates in the app, against a fake npm registry on 127.0.0.1 (never the real one) serving a newer
 * runtime that really runs (the carried one with its version raised): Check finds it and the library offers it;
 * Update downloads it and says it takes effect when the service restarts, and its Restart now goes through the service
 * panel's confirmation, after which the daemon runs the newer runtime; a check that cannot reach the registry says so;
 * the "check for updates" switch writes the person's setting (`bundled`, then back to `prompt`) and takes Check away
 * while off; and with updates off for the computer nothing is offered and no button is shown.
 *
 * Throwaway profiles, free ports that are not 4800; daemons are stopped by the pid their own daemon.json names.
 */
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { launchApp, library } from './lib/app.ts';
import { waitForEditorPaint } from './lib/editing.ts';
import { alive, daemonState, freePort, leftovers, makeProfile, stopDaemon, until } from './lib/env.ts';
import { CARRIED, runtimeTarballOf, startRegistry } from './lib/registry.ts';

const T = { timeout: 240_000 };
const NEWER = '0.99.0';
const inDocs = (url: string) => /\/docs\/[0-9a-f]+\//.test(url);
const js = (value: unknown) => JSON.stringify(value);

/** Helpers over the window's page. */
function on(app: DesktopTestApp) {
  const page = app.chrome;
  const run = <T = unknown>(expression: string) => page.evaluate<T>(expression);
  return {
    run,
    waitFor: (expression: string, timeoutMs = 20_000) => page.waitFor(expression, timeoutMs),
    click: (testid: string) =>
      run<boolean>(`(() => { const b = document.querySelector('[data-testid=${testid}]'); if (!b || b.disabled) return false; b.click(); return true; })()`),
    text: async (testid: string) => present(await run<string | null>(`document.querySelector('[data-testid=${testid}]')?.textContent ?? null`)),
    exists: (testid: string) => run<boolean>(`!!document.querySelector('[data-testid=${testid}]')`),
    /** Settings → a section, from the sidebar (the home tab's settings view, at General, then the section's item). */
    settingsAt: async (section: string) => {
      if (!(await run<boolean>(`(() => { const b = document.querySelector('[data-testid=nav-settings]'); if (!b) return false; b.click(); return true; })()`))) return false;
      if (!(await page.waitFor(`document.querySelector('[data-testid=settings-view]')?.dataset.section === 'general'`, 20_000))) return false;
      await run<boolean>(`document.querySelector('.oa-set-nav-item[data-section=${section}]').click(), true`);
      return page.waitFor(`document.querySelector('[data-testid=settings-view]')?.dataset.section === ${js(section)}`, 20_000);
    },
    /** Clicks a button of the update panel at the top of the library by its words. */
    updateButton: (words: string[]) =>
      run<boolean>(
        `(() => { const b = [...document.querySelectorAll('[data-testid=open-artifacts-update] .oa-btn')].find((b) => ${js(words)}.includes(b.textContent.trim())); if (!b) return false; b.click(); return true; })()`,
      ),
    runtime: () => run<RuntimeView>('desktop.runtime.get()'),
  };
}

describe('runtime updates offered, downloaded and finished with a restart', () => {
  let profile: TestProfile;
  let port: number;
  let registry: Awaited<ReturnType<typeof startRegistry>> | null;
  let app: DesktopTestApp;
  let ui: ReturnType<typeof on>;
  let doc: ArtifactView;

  before(async () => {
    profile = makeProfile('oa-desktop-update-');
    port = await freePort();
    registry = await startRegistry([{ version: NEWER, tarball: runtimeTarballOf(NEWER, profile.tmp) }]);
    // Updates as the person has them: not off for the computer (the fake registry, no machine policy file).
    app = await launchApp(profile, port, { env: { OPEN_ARTIFACTS_RUNTIME_UPDATE: undefined, OPEN_ARTIFACTS_REGISTRY: registry.url } });
    await app.line(/\[desktop\] ready /);
    await app.connect();
    ui = on(app);
    doc = await library(daemonState(profile), 'artifacts.create', { type: 'docs', title: 'Ferry', blank: true, folder: join(profile.artifacts, 'ferry') });
    // A tab stays open: the daemon is not idle, so it does not switch to a downloaded runtime by itself.
    assert.equal((await app.open(doc.id)).ok, true);
    const view = await app.view(doc.id);
    assert.ok(await waitForEditorPaint(view, inDocs, "!!document.querySelector('.doc-text p')"), 'the doc editor did not draw');
    await app.chrome.evaluate<boolean>(`desktop.select('home')`);
  });

  after(async () => {
    await app?.quit();
    await stopDaemon(profile);
    await registry?.close();
    const left = leftovers(profile);
    if (!process.env.OA_DESKTOP_KEEP) rmSync(profile.root, { recursive: true, force: true });
    assert.deepEqual(left, [], 'processes of the test profile still run');
  });

  it("before a check: the policy is the app's (prompt), nothing is offered, Check is there", T, async () => {
    const rt = await ui.run<RuntimeView>('desktop.runtime.get(true)');
    assert.equal(rt.running, CARRIED);
    assert.deepEqual(rt.policy, { update: 'prompt', source: 'adapter' });
    assert.equal(rt.available, null);
    assert.equal(rt.toggle, 'on');
    assert.equal(await ui.exists('open-artifacts-update'), false);
    // The library says which runtime runs, beside its title, with the notes the app carries.
    assert.ok(await ui.waitFor(`document.querySelector('[data-testid=open-artifacts-version]')?.textContent === ${js(`v${CARRIED}`)}`), await ui.run<string>('document.body.innerText'));
    assert.equal(await ui.run<string | null>(`document.querySelector('[data-testid=open-artifacts-version]').dataset.update`), 'false');
    assert.equal(await ui.click('service-status'), true);
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=runtime-check]')`));
    assert.match(await ui.text('runtime-line'), /Not checked|还没检查|未检查/);
  });

  it('Check asks the fake registry and finds the newer runtime; the library offers it', T, async () => {
    assert.equal(await ui.click('runtime-check'), true);
    assert.ok(await until(async () => (await ui.runtime()).available === NEWER, 60_000), js(await ui.runtime()));
    assert.ok(
      present(registry).requests.some((r) => r.path === '/@openartifactsai%2fcli'),
      js(present(registry).requests.map((r) => r.path)),
    );
    assert.ok(await ui.waitFor(`document.querySelector('[data-testid=runtime-line]')?.textContent.includes(${js(NEWER)})`));
    // Close the panel: the offer is at the top of the library.
    await ui.run<boolean>(`document.querySelector('[data-testid=service-panel] .icon-button').click(), true`);
    assert.ok(
      await ui.waitFor(`document.querySelector('[data-testid=open-artifacts-update]')?.dataset.phase === 'idle'`),
      await ui.run<string>('document.body.innerText'),
    );
    const offer = await ui.text('open-artifacts-update');
    assert.ok(offer.includes(NEWER) && offer.includes(CARRIED), offer);
    // No notes for the offered runtime: the tests ask the web for none (OPEN_ARTIFACTS_RELEASE_NOTES=off).
    assert.equal(await ui.run<number>(`document.querySelectorAll('[data-testid=open-artifacts-update] a').length`), 0);
    // The version beside the title says an update is on offer.
    assert.equal(await ui.run<string | null>(`document.querySelector('[data-testid=open-artifacts-version]')?.dataset.update ?? null`), 'true');
  });

  it('Update downloads it and says a restart finishes it; Restart now asks in the service panel, then the newer runtime runs', T, async () => {
    const was = daemonState(profile);
    assert.equal(await ui.updateButton(['Update', '更新']), true, await ui.text('open-artifacts-update'));
    assert.ok(
      await ui.waitFor(`document.querySelector('[data-testid=open-artifacts-update]')?.dataset.phase === 'done'`, 120_000),
      await ui.text('open-artifacts-update'),
    );
    assert.ok(present(registry).requests.some((r) => r.path === `/tarballs/${NEWER}.tgz`));
    assert.match(await ui.text('open-artifacts-update'), /takes effect when the service restarts|重启服务后生效/);
    const rt = await ui.runtime();
    assert.equal(rt.pending, NEWER, js(rt));
    // It waits: the same daemon still runs the carried runtime.
    assert.equal(present(daemonState(profile)).pid, present(was).pid);
    assert.equal(present(daemonState(profile)).version, CARRIED);

    assert.equal(await ui.updateButton(['Restart now', '现在重启以生效']), true, await ui.text('open-artifacts-update'));
    assert.ok(
      await ui.waitFor(`!!document.querySelector('[data-testid=service-panel] [data-testid=confirm-restart]')`),
      await ui.run<string>('document.body.innerText'),
    );
    assert.equal(present(daemonState(profile)).pid, present(was).pid, 'the restart did not wait for the confirmation');
    assert.equal(await ui.click('confirm-restart-yes'), true);
    assert.ok(await until(() => daemonState(profile)?.version === NEWER && alive(present(daemonState(profile)).pid), 90_000), js(daemonState(profile)));
    assert.equal(alive(present(was).pid), false);
    assert.ok(await ui.waitFor(`document.querySelector('[data-testid=service-panel]')?.dataset.state === 'running'`, 30_000));
    assert.ok(await until(async () => (await ui.run<RuntimeView>('desktop.runtime.get(true)')).running === NEWER, 30_000), js(await ui.runtime()));
    assert.ok(
      await ui.waitFor(`document.querySelector('[data-testid=service-version]')?.textContent.startsWith(${js(NEWER)})`),
      await ui.text('service-version'),
    );
    assert.match(await ui.text('service-version'), /shared|共用/);
    // The library's version follows the runtime that runs now.
    assert.ok(
      await ui.waitFor(`document.querySelector('[data-testid=open-artifacts-version]')?.textContent === ${js(`v${NEWER}`)}`, 30_000),
      await ui.text('open-artifacts-version'),
    );
    // The tab came back on the new daemon, and the offer is gone.
    assert.ok(await until(async () => (await app.state()).tabs.find((t) => t.id === doc.id)?.status === 'ready', 30_000));
    assert.equal(await ui.exists('open-artifacts-update'), false);
  });

  it('a check that cannot reach the registry says it failed', T, async () => {
    await present(registry).close();
    registry = null;
    assert.equal(await ui.click('runtime-check'), true);
    assert.ok(await until(async () => !!(await ui.runtime()).check?.error, 60_000), js(await ui.runtime()));
    assert.ok(
      await ui.waitFor(`/failed|失败|没有/.test(document.querySelector('[data-testid=runtime-line]')?.textContent ?? '')`),
      await ui.text('runtime-line'),
    );
    assert.equal(await ui.exists('open-artifacts-update'), false);
    await ui.run<boolean>(`document.querySelector('[data-testid=service-panel] .icon-button').click(), true`);
  });

  it('the "check for updates" switch writes the person\'s setting: off is bundled (no Check), on is prompt', T, async () => {
    assert.ok(await ui.settingsAt('service'), 'Settings → Service & updates did not open');
    assert.ok(await ui.waitFor(`document.querySelector('[data-testid=auto-check-switch]')?.getAttribute('aria-checked') === 'true'`));
    assert.ok(await ui.exists('settings-runtime-check'));
    assert.equal(await ui.click('auto-check-switch'), true);
    assert.ok(
      await ui.waitFor(`document.querySelector('[data-testid=auto-check-switch]')?.getAttribute('aria-checked') === 'false'`, 60_000),
      await ui.text('settings-service'),
    );
    const settings = (): { runtime?: { update?: 'auto' | 'prompt' | 'bundled' } } => JSON.parse(readFileSync(join(profile.oaHome, 'settings.json'), 'utf8'));
    assert.equal(settings().runtime?.update, 'bundled');
    assert.deepEqual((await ui.runtime()).policy, { update: 'bundled', source: 'settings' });
    assert.equal(await ui.exists('settings-runtime-check'), false);
    assert.match(await ui.text('settings-runtime-line'), /off|关/i);
    const refused = await ui.run<import('../src/types.ts').Reply<unknown>>(`desktop.runtime.do('check')`);
    assert.ok(!refused.ok);

    assert.equal(await ui.click('auto-check-switch'), true);
    assert.ok(await ui.waitFor(`document.querySelector('[data-testid=auto-check-switch]')?.getAttribute('aria-checked') === 'true'`, 60_000));
    assert.equal(settings().runtime?.update, 'prompt');
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=settings-runtime-check]')`));
    await ui.click('tab-artifacts');
    assert.ok(await ui.waitFor(`!document.querySelector('[data-testid=settings-view]')`));
  });
});

describe('runtime updates off for the computer', () => {
  let profile: TestProfile;
  let port: number;
  let app: DesktopTestApp;
  let ui: ReturnType<typeof on>;

  before(async () => {
    profile = makeProfile('oa-desktop-update-off-');
    port = await freePort();
    // cleanEnv's OPEN_ARTIFACTS_RUNTIME_UPDATE=off: the computer's switch.
    app = await launchApp(profile, port);
    await app.line(/\[desktop\] ready /);
    await app.connect();
    ui = on(app);
  });

  after(async () => {
    await app?.quit();
    await stopDaemon(profile);
    const left = leftovers(profile);
    if (!process.env.OA_DESKTOP_KEEP) rmSync(profile.root, { recursive: true, force: true });
    assert.deepEqual(left, [], 'processes of the test profile still run');
  });

  it('says so, offers nothing and shows no button that could not work', T, async () => {
    const rt = await ui.run<RuntimeView>('desktop.runtime.get(true)');
    assert.deepEqual(rt.policy, { update: 'off', source: 'machine' });
    assert.equal(rt.canCheck, false);
    assert.equal(rt.toggle, 'fixed');
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=service-status]')`));
    assert.equal(await ui.click('service-status'), true);
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=runtime-line]')`));
    assert.match(await ui.text('runtime-line'), /computer|这台电脑/);
    assert.equal(await ui.exists('runtime-check'), false);
    await ui.run<boolean>(`document.querySelector('[data-testid=service-panel] .icon-button').click(), true`);
    assert.equal(await ui.exists('open-artifacts-update'), false);
    assert.ok(await ui.settingsAt('service'), 'Settings → Service & updates did not open');
    assert.ok(await ui.waitFor(`document.querySelector('[data-testid=auto-check]')?.dataset.fixed === 'true'`));
    assert.equal(await ui.exists('auto-check-switch'), false);
    assert.equal(await ui.exists('settings-runtime-check'), false);
    assert.match(await ui.text('settings-runtime-line'), /computer|这台电脑/);
    const refused = await ui.run<import('../src/types.ts').Reply<unknown>>(`desktop.runtime.do('check')`);
    assert.ok(!refused.ok);
    await ui.click('tab-artifacts');
  });
});
