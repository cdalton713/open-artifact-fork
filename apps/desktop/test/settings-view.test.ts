import type { SettingsSnapshot } from '../src/contracts.ts';
import type { SettingsValues } from '../src/settings.ts';
import type { Reply } from '../src/types.ts';
import type { TestApp as DesktopTestApp } from './lib/app.ts';
import { present } from './lib/assertions.ts';
import type { TestProfile } from './lib/env.ts';
/**
 * Settings: the home tab's settings view (the library page's), with this app's own sections around the shared ones.
 * The sidebar's Settings, the menu's Settings… and Check for Updates… bring the home tab to the front at a section
 * (General; Service & updates), even with an artifact in front; the page's Settings tab opens it too, its Artifacts tab and Search leave
 * it. General: the look changes the window at once; a changed language says it takes effect when the app is opened
 * again and offers to reopen it (test mode only logs that). Artifacts: the folder for new artifacts (given through the
 * test-mode bridge, as the system's dialog is never shown in test mode) is where a new artifact goes, named as the
 * daemon would name it, `-2` past one that exists. Service & updates: the service line opens the service panel over
 * the view; this app's own update preferences are kept apart from the runtime's. Advanced: "Show in Finder" is only
 * logged. The shared sections reach the daemon through the main process, which takes only the view's own routes and
 * never the runtime's update. With no switches and no settings file the app follows the system (no reopen prompt);
 * test mode's `--locale` and `--theme` make those controls read-only.
 *
 * Throwaway profiles, free ports that are not 4800; daemons are stopped by the pid their own daemon.json names.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { launchApp } from './lib/app.ts';
import { freePort, leftovers, makeProfile, stopDaemon, until } from './lib/env.ts';

const T = { timeout: 180_000 };
const js = (value: unknown) => JSON.stringify(value);
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
/** The sections, in the order the view lists them. */
const SECTIONS = ['general', 'artifacts', 'sharing', 'send', 'models', 'access', 'usage', 'types', 'statistics', 'service', 'advanced'];

function on(app: DesktopTestApp) {
  const run = <T = unknown>(expression: string) => app.chrome.evaluate<T>(expression);
  const waitFor = (expression: string, timeoutMs = 20_000) => app.chrome.waitFor(expression, timeoutMs);
  const click = (selector: string) =>
    run<boolean>(`(() => { const b = document.querySelector(${js(selector)}); if (!b || b.disabled) return false; b.click(); return true; })()`);
  /** The section on screen, or null when the library is. */
  const section = () => run<string | null>(`document.querySelector('[data-testid=settings-view]')?.dataset.section ?? null`);
  return {
    run,
    waitFor,
    click,
    section,
    text: async (testid: string) => present(await run<string | null>(`document.querySelector('[data-testid=${testid}]')?.textContent ?? null`)),
    disabled: (selector: string) => run(`document.querySelector(${js(selector)})?.disabled ?? null`),
    /** Waits for the view at `id`. */
    at: (id: string) => waitFor(`document.querySelector('[data-testid=settings-view]')?.dataset.section === ${js(id)}`),
    /** Goes to a section from the view's list. */
    go: async (id: string) => {
      assert.equal(await click(`.oa-set-nav-item[data-section=${id}]`), true, `no ${id} in the list`);
      assert.ok(await waitFor(`document.querySelector('[data-testid=settings-view]')?.dataset.section === ${js(id)}`), `${id} is not on screen`);
    },
    /** A custom property as the page's root computes it. */
    token: (name: string) => run<string>(`getComputedStyle(document.querySelector('.oa-page')).getPropertyValue(${js(name)}).trim().toLowerCase()`),
  };
}

const finish = async (app: DesktopTestApp, profile: TestProfile) => {
  await app?.quit();
  await stopDaemon(profile);
  const left = leftovers(profile);
  if (!process.env.OA_DESKTOP_KEEP) rmSync(profile.root, { recursive: true, force: true });
  assert.deepEqual(left, [], 'processes of the test profile still run');
};

describe('the settings view', () => {
  let profile: TestProfile;
  let port: number;
  let app: DesktopTestApp | null;
  let ui: ReturnType<typeof on>;

  before(async () => {
    profile = makeProfile('oa-desktop-settings-view-');
    port = await freePort();
    // No --locale: the language is the person's setting here.
    app = await launchApp(profile, port, { defaultLocale: false });
    await app.line(/\[desktop\] ready /);
    await app.connect();
    ui = on(present(app));
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=nav-settings]')`));
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=tab-settings]')`), 'no Settings tab under the heading');
  });

  after(() => finish(present(app), profile));

  it("opens from the sidebar at General, in the home tab; this app's sections are listed around the shared ones", T, async () => {
    assert.equal(await ui.click('[data-testid=nav-settings]'), true);
    assert.ok(await ui.at('general'), 'Settings did not open at General');
    assert.equal((await present(app).state()).current, 'home');
    assert.equal((await present(app).state()).overlay, false, 'the settings view is no dialog');
    assert.deepEqual(await ui.run<string[]>(`[...document.querySelectorAll('.oa-set-nav-item')].map((b) => b.dataset.section)`), SECTIONS);
    assert.equal(await ui.run<string | null>(`document.querySelector('[data-testid=nav-settings]').getAttribute('aria-current')`), 'page');
    assert.equal(await ui.run<string | null>(`document.querySelector('[data-testid=nav-library]').getAttribute('aria-current')`), null);
    assert.equal(await ui.run<string | null>(`document.querySelector('[data-testid=nav-agents]').getAttribute('aria-current')`), null);
    // The app's own names and lines, in the language the window has.
    const names = await ui.run<Record<string, string>>(
      `Object.fromEntries([...document.querySelectorAll('.oa-set-nav-item')].map((b) => [b.dataset.section, b.textContent.trim()]))`,
    );
    assert.match(names.general, /^(General|通用)$/);
    assert.match(names.artifacts, /^(Artifacts|作品)$/);
    assert.match(names.service, /^(Service & updates|服务与更新)$/);
    assert.match(names.advanced, /^(Advanced|高级)$/);
    for (const id of ['general', 'artifacts', 'service', 'advanced']) {
      assert.equal(await ui.run<number>(`document.querySelectorAll('.oa-set-nav-item[data-section=${id}] svg').length`), 1, `${id} has no icon`);
    }
    assert.ok(await ui.waitFor(`!!document.querySelector('.oa-set-main[data-settings-section=general] [data-testid=look]')`));
  });

  it('the look changes the window at once, and the page takes the success and warning colours of the look', T, async () => {
    assert.equal(await ui.run<string | undefined>(`document.querySelector('[data-testid=look] [aria-checked=true]').dataset.value`), 'system');
    assert.equal(await ui.disabled('[data-testid=language]'), false);

    assert.equal(await ui.click('[data-testid=look] [data-value=dark]'), true);
    assert.ok(await ui.waitFor(`document.documentElement.dataset.theme === 'dark'`), 'the window did not turn dark');
    assert.equal((await present(app).state()).look.theme, 'dark');
    assert.equal(await ui.run<string | undefined>(`document.querySelector('[data-testid=look] [aria-checked=true]').dataset.value`), 'dark');
    assert.equal(await ui.run<boolean>(`matchMedia('(prefers-color-scheme: dark)').matches`), true);
    assert.ok(await until(async () => (await ui.token('--oa-set-success')) === '#3fb760', 5000), await ui.token('--oa-set-success'));
    assert.equal(await ui.token('--oa-set-warning'), '#e0a84a');
    assert.equal(await ui.click('[data-testid=look] [data-value=light]'), true);
    assert.ok(await ui.waitFor(`document.documentElement.dataset.theme === 'light'`));
    assert.ok(await until(async () => (await ui.token('--oa-set-success')) === '#1d8a3a', 5000), await ui.token('--oa-set-success'));
    assert.equal(await ui.token('--oa-set-warning'), '#b7791f');
    // What theme.js reads to start in before the first state: it follows the setting, not only the system.
    assert.equal(await ui.run<boolean>(`matchMedia('(prefers-color-scheme: dark)').matches`), false);
    assert.equal((JSON.parse(readFileSync(join(profile.oaHome, 'desktop', 'user-data', 'settings.json'), 'utf8')) as SettingsValues).theme, 'light');
  });

  it('the Artifacts tab and Search leave it for the library; the Settings tab opens it again', T, async () => {
    assert.equal(await ui.click('[data-testid=tab-artifacts]'), true);
    assert.ok(await ui.waitFor(`!document.querySelector('[data-testid=settings-view]')`), 'the Artifacts tab did not leave Settings');
    assert.equal(await ui.run<string | null>(`document.querySelector('[data-testid=nav-library]').getAttribute('aria-current')`), 'page');
    assert.equal(await ui.click('[data-testid=tab-settings]'), true);
    assert.ok(await ui.at('general'), 'the Settings tab did not open Settings');
    assert.equal(await ui.run<string | null>(`document.querySelector('[data-testid=tab-settings]').getAttribute('aria-current')`), 'page');
    assert.equal(await ui.run<string | null>(`document.querySelector('[data-testid=tab-artifacts]').getAttribute('aria-current')`), null);
    assert.equal(await ui.click('[data-testid=nav-search]'), true);
    assert.ok(await ui.waitFor(`!document.querySelector('[data-testid=settings-view]')`), 'Search did not leave Settings');
    assert.ok(
      await ui.waitFor(`document.activeElement?.closest('.oa-search') !== null && document.activeElement?.tagName === 'INPUT'`),
      'the search field did not take the keyboard',
    );
    // The library's own row leaves it too.
    assert.equal(await ui.click('[data-testid=nav-settings]'), true);
    assert.ok(await ui.at('general'));
    assert.equal(await ui.click('[data-testid=nav-library]'), true);
    assert.ok(await ui.waitFor(`!document.querySelector('[data-testid=settings-view]')`), 'Library did not leave Settings');
  });

  it("the sidebar's Templates row opens the Templates view and is the current row, not Settings; Library leaves it", T, async () => {
    const current = (id: string) => ui.run<string | null>(`document.querySelector('[data-testid=${id}]').getAttribute('aria-current')`);
    assert.equal(await ui.click('[data-testid=nav-templates]'), true);
    assert.ok(await ui.waitFor(`document.querySelector('[data-testid=nav-templates]').getAttribute('aria-current') === 'page'`), 'Templates is not the current row');
    assert.equal(await current('nav-settings'), null);
    assert.equal(await current('nav-library'), null);
    assert.equal(await ui.click('[data-testid=nav-library]'), true);
    assert.ok(await ui.waitFor(`document.querySelector('[data-testid=nav-library]').getAttribute('aria-current') === 'page'`), 'Library did not leave Templates');
    assert.equal(await current('nav-templates'), null);
  });

  it("with an artifact in front, the sidebar's Settings and the menu's bring the home tab to the front", T, async () => {
    const made = await ui.run<Reply<{ id: string }>>(`desktop.library.create('docs', 'Settings errand')`);
    assert.ok(made.ok, js(made));
    const id = made.value.id;
    assert.ok(await until(async () => (await present(app).state()).current === id, 15_000), 'the new artifact is not in front');
    assert.equal(await ui.click('[data-testid=nav-settings]'), true);
    assert.ok(await until(async () => (await present(app).state()).current === 'home', 5000), 'the home tab did not come to the front');
    assert.ok(await ui.at('general'));

    await ui.run(`desktop.select(${js(id)})`);
    assert.ok(await until(async () => (await present(app).state()).current === id, 5000));
    const ran = await present(app).command('check-updates');
    assert.ok(ran.ok, js(ran));
    assert.ok(await until(async () => (await present(app).state()).current === 'home', 5000), 'Check for Updates… did not bring the home tab');
    assert.ok(await ui.at('service'), 'Check for Updates… did not open Service & updates');

    await ui.run(`desktop.select(${js(id)})`);
    assert.ok(await until(async () => (await present(app).state()).current === id, 5000));
    assert.ok((await present(app).command('settings')).ok);
    assert.ok(await until(async () => (await present(app).state()).current === 'home', 5000), 'Settings… did not bring the home tab');
    assert.ok(await ui.at('general'), 'Settings… did not open General');
  });

  it('desktop updates have separate saved preferences and cannot contact GitHub or install in test mode', T, async () => {
    const run = <V>(expression: string) => ui.run<V>(expression);
    await ui.go('service');
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=app-update-settings]')`));
    assert.match(await ui.text('app-update-line'), /test mode|测试模式/i);
    assert.equal(await ui.disabled('[data-testid=app-update-check]'), true);
    const updates = () => run<import('../src/app-update.ts').AppUpdateView>('desktop.updates.get()');
    assert.equal((await updates()).unavailable, 'test');
    assert.equal(await ui.run<boolean>('!!document.querySelector("[data-testid=app-update-button]")'), false);
    assert.equal((await updates()).autoCheck, true);
    assert.equal((await updates()).autoDownload, false);
    for (const action of ['check', 'download', 'install']) {
      const out = await run<Reply<unknown>>(`desktop.updates.do(${js(action)})`);
      assert.equal(out.ok, false);
    }
    assert.equal(await ui.click('[data-testid=app-update-auto-check]'), true);
    assert.ok(await ui.waitFor(`document.querySelector('[data-testid=app-update-auto-check]')?.getAttribute('aria-checked') === 'false'`));
    assert.equal(await ui.click('[data-testid=app-update-auto-download]'), true);
    assert.ok(await ui.waitFor(`document.querySelector('[data-testid=app-update-auto-download]')?.getAttribute('aria-checked') === 'true'`));
    const saved = JSON.parse(readFileSync(join(profile.oaHome, 'desktop', 'user-data', 'settings.json'), 'utf8')) as SettingsValues;
    assert.equal(saved.appAutoCheck, false);
    assert.equal(saved.appAutoDownload, true);
    assert.equal((await updates()).phase, 'idle');
    const invalid = await run<Reply<unknown>>(`desktop.updates.do('checking', 'true')`);
    assert.equal(invalid.ok, false);
    assert.equal((await updates()).checkedAt, null);
    // The runtime's own group is there too, apart from this app's.
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=settings-runtime] [data-testid=settings-runtime-line]')`));
  });

  it('the service line says the state and opens the service panel over the view', T, async () => {
    assert.ok(
      await ui.waitFor(`/running|运行中/i.test(document.querySelector('[data-testid=service-line]')?.textContent ?? '')`),
      await ui.text('service-line'),
    );
    assert.equal(await ui.click('[data-testid=settings-manage]'), true);
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=service-panel]')`));
    assert.equal(await ui.section(), 'service', 'the settings view did not stay under the panel');
    await ui.run<boolean>(`document.querySelector('[data-testid=service-panel] .icon-button').click(), true`);
    assert.ok(await ui.waitFor(`!document.querySelector('[data-testid=service-panel]')`));
    assert.equal(await ui.section(), 'service');
  });

  it("the shared sections reach the daemon through the main process: the view's routes only, never the runtime's update", T, async () => {
    const call = (route: unknown, init?: unknown) => ui.run<Reply<unknown>>(`desktop.library.settings(${js(route)}, ${js(init ?? null)})`);
    const models = await call('models.list');
    assert.ok(models.ok, js(models));
    const usage = await call('usage.summary', { query: { days: '7' } });
    assert.ok(usage.ok, js(usage));
    // The sites (Settings → Sharing) through the same list.
    const sites = await call('sites');
    assert.ok(sites.ok && Array.isArray((sites.value as { sites?: unknown }).sites), js(sites));
    for (const refused of ['runtime.update', 'runtime.policy', 'runtime.restart', 'artifacts.delete', 'desktop.settings', 'config.set', 'owner.access', '__proto__', 7]) {
      const out = await call(refused, { body: {} });
      assert.equal(out.ok, false, js(refused));
      if (!out.ok) assert.match(out.error, /not a settings route/, js(refused));
    }
    const badQuery = await call('models.catalog', { query: { refresh: 1 } });
    assert.equal(badQuery.ok, false);
    // The sections draw from those answers.
    for (const id of ['sharing', 'send', 'models', 'access', 'usage', 'types', 'statistics']) {
      await ui.go(id);
      const main = `.oa-set-main[data-settings-section=${id}]`;
      assert.ok(await ui.waitFor(`!!document.querySelector('${main} .oa-set-group')`, 20_000), `${id} drew nothing`);
      // Not a failed read of the section's own route (its whole-section error line).
      assert.equal(await ui.run<boolean>(`!!document.querySelector('${main} > .oa-set-note[data-tone=danger], ${main} .oa-set-stack > .oa-set-note[data-tone=danger]')`), false, id);
    }
  });

  it('previews agent permissions, saves only on request and lets the owner take them back', T, async () => {
    const get = async () => {
      const result = await ui.run<Reply<{ agentAccess: string }>>(`desktop.library.settings('access.status', null)`);
      assert.ok(result.ok, js(result));
      return result.value.agentAccess;
    };
    const choose = async (level: string) => {
      await ui.run(`(() => {
        const select = document.getElementById('oa-agent-access');
        select.value = ${js(level)};
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
    };
    const buttons = '.oa-set-main[data-settings-section=access] .oa-set-form-actions';
    await ui.go('access');
    assert.ok(await ui.waitFor(`document.getElementById('oa-agent-access')?.value === 'protected'`));
    await choose('full');
    assert.ok(await ui.waitFor(`document.getElementById('oa-agent-detail')?.dataset.tone === 'warning'`));
    assert.equal(await get(), 'protected');
    assert.equal(await ui.click(`${buttons} [data-variant=quiet]`), true);
    assert.ok(await ui.waitFor(`document.getElementById('oa-agent-access')?.value === 'protected'`));
    for (const level of ['full', 'protected']) {
      await choose(level);
      assert.equal(await ui.click(`${buttons} [data-variant=${level === 'full' ? 'danger' : 'primary'}]`), true);
      assert.ok(await ui.waitFor(`!!document.querySelector('#oa-agent-detail ~ [role=status]')`));
      assert.equal(await get(), level);
      await ui.go('usage');
      await ui.go('access');
      assert.ok(await ui.waitFor(`document.getElementById('oa-agent-access')?.value === ${js(level)}`));
    }
  });

  it('a changed language says it takes effect when the app opens again, and Reopen is only logged in test mode', T, async () => {
    await ui.go('general');
    assert.equal(await ui.run<boolean>(`document.querySelector('[data-testid=relaunch-note]') === null`), true);
    const before = (await present(app).state()).look.locale;
    const other = before === 'zh' ? 'en' : 'zh-CN';
    assert.equal(
      await ui.run<boolean>(`(() => {
        const select = document.querySelector('[data-testid=language]');
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, ${js(other)});
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`),
      true,
    );
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=relaunch-note]')`), await ui.text('settings-general'));
    assert.equal((await present(app).state()).settings.restartNeeded, true);
    // The window keeps its language until it is opened again.
    assert.equal((await present(app).state()).look.locale, before);
    assert.equal(await ui.click('[data-testid=relaunch]'), true);
    await present(app).line(/relaunch \[.*\] \(test mode: not done\)/);
    assert.equal(present(app).exited, null, 'the app quit');
  });

  it('new artifacts go to the chosen folder, named as the daemon names them; Change and Show in Finder are only logged', T, async () => {
    await ui.go('artifacts');
    // The default is the library's own folder.
    assert.match(await ui.text('folder'), new RegExp(escape(join(`${profile.oaHome}-workspace`, 'artifacts'))));
    assert.equal(await ui.click('[data-testid=folder-change]'), true);
    await present(app).line(/choose folder \(test mode: no dialog\)/);

    const chosen = join(profile.artifacts, 'chosen');
    mkdirSync(chosen, { recursive: true });
    // A folder that does not exist is refused.
    const missing = await ui.run<string>(
      `desktop.settings.set('artifactsFolder', ${js(join(profile.root, 'nowhere'))}).then((v) => v.artifactsFolder, (e) => 'refused: ' + e.message)`,
    );
    assert.ok(missing === '' || /^refused/.test(missing), missing);
    const set = await ui.run<SettingsSnapshot>(`desktop.settings.set('artifactsFolder', ${js(chosen)})`);
    assert.equal(set.artifactsFolder, chosen);
    assert.ok(await ui.waitFor(`document.querySelector('[data-testid=folder]')?.textContent === ${js(chosen)}`), await ui.text('folder'));

    const first = await ui.run<Reply<{ id: string; title: string }>>(`desktop.library.create('docs', 'Tide Tables')`);
    assert.ok(first.ok, js(first));
    const second = await ui.run<Reply<{ id: string; title: string }>>(`desktop.library.create('docs', 'Tide Tables')`);
    assert.ok(second.ok, js(second));
    assert.ok(existsSync(join(chosen, 'tide-tables')), 'not in <folder>/tide-tables');
    assert.ok(existsSync(join(chosen, 'tide-tables-2')), 'the second is not in <folder>/tide-tables-2');
    await ui.run<boolean>(`desktop.select('home')`);
    // The home tab kept its page: Settings, at Artifacts.
    assert.ok(await ui.at('artifacts'), 'the settings view did not stay in the home tab');
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=folder-reset]')`));
    assert.equal(await ui.click('[data-testid=folder-reset]'), true);
    assert.ok(await ui.waitFor(`!document.querySelector('[data-testid=folder-reset]')`));
    assert.equal((await ui.run<SettingsSnapshot>('desktop.settings.get()')).artifactsFolder, '');

    await ui.go('advanced');
    assert.equal(await ui.click('[data-testid=reveal-home]'), true);
    await present(app).line(new RegExp(`reveal ${escape(profile.oaHome)} \\(test mode: not shown\\)`));
    assert.equal(await ui.text('home-path'), profile.oaHome);
    assert.match(await ui.text('versions'), /\d+\.\d+\.\d+/);
  });
});

describe("the settings by default, and under test mode's switches", () => {
  let profile: TestProfile;
  let port: number;
  let app: DesktopTestApp | null;

  before(async () => {
    profile = makeProfile('oa-desktop-settings-default-');
    port = await freePort();
  });

  after(() => finish(present(app), profile));

  it("no --locale, no --theme, no settings file: the system's, and nothing to reopen for", T, async () => {
    assert.equal(existsSync(join(profile.oaHome, 'desktop', 'user-data', 'settings.json')), false);
    app = await launchApp(profile, port, { defaultLocale: false });
    await app.line(/\[desktop\] ready /);
    await app.connect();
    const { settings } = await app.state();
    assert.equal(settings.theme, 'system');
    assert.equal(settings.locale, 'system');
    assert.equal(settings.restartNeeded, false);
    assert.deepEqual(settings.forced, { theme: null, locale: null });
    assert.equal(settings.artifactsFolder, '');
    await app.quit();
    app = null;
  });

  it('--locale and --theme: the language and the look are shown and not changed here', T, async () => {
    app = await launchApp(profile, port, { args: ['--locale', 'en', '--theme', 'dark'] });
    await app.line(/\[desktop\] ready /);
    await app.connect();
    const ui = on(present(app));
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=nav-settings]')`));
    assert.equal(await ui.click('[data-testid=nav-settings]'), true);
    assert.ok(await ui.at('general'));
    assert.equal(await ui.disabled('[data-testid=language]'), true);
    assert.equal(await ui.run<boolean>(`[...document.querySelectorAll('[data-testid=look] button')].every((b) => b.disabled)`), true);
    assert.ok(await ui.text('forced-theme'));
    assert.ok(await ui.text('forced-locale'));
    // English: this app's section names are its own words, the shared ones the page's.
    assert.deepEqual(
      await ui.run<string[]>(`[...document.querySelectorAll('.oa-set-nav-item')].map((b) => b.textContent.trim())`).then((names) => [names[0], names[1], names.at(-2), names.at(-1)]),
      ['General', 'Artifacts', 'Service & updates', 'Advanced'],
    );
  });
});
