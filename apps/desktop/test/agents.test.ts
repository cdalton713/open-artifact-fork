import type { TestApp as DesktopTestApp } from './lib/app.ts';
import { present } from './lib/assertions.ts';
import type { TestProfile } from './lib/env.ts';
/**
 * Agent plugins, end to end: the carried command line's `agents` run by the app over a throwaway HOME and a fake
 * Applications folder (`OPEN_ARTIFACTS_AGENTS_APP_DIRS`, with no command-line folder and no login shell), so nothing of
 * this computer's agent apps is read or changed. Cursor, Antigravity and DeepSeek Harness are "installed" as empty
 * `.app` folders. The sidebar's Agent plugins row opens its page on the home tab (that row in front, not Library or
 * Settings; no such section in Settings), and the Library and Settings rows leave it; the app menu's Agent Plugins… opens
 * it too. Install and Uninstall (asked first) on Cursor; the folder of the old name moved to the new one with Migrate;
 * DeepSeek Harness's Steps; the skill for other agents: every global folder listed (not installed), Install in
 * `~/.agents/skills`, an older copy in `~/.claude/skills` (the dot) brought up to date, two projects at once through
 * the folders the test picks (`test.pickNext`), one of them uninstalled (asked first). A second app: a new version of
 * this app with a plugin to move says so once in the notice, whose button opens the page (in Chinese); the sidebar's
 * Agent plugins has a dot.
 *
 * Copy, Show in Finder and links are only logged in test mode.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { launchApp } from './lib/app.ts';
import { APP, freePort, leftovers, makeProfile, stopDaemon, until } from './lib/env.ts';

const T = { timeout: 180_000 };
const js = (value: unknown) => JSON.stringify(value);
const VERSION = (JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8')) as { version: string }).version;

/**
 * The fake Applications folder and the environment that points the engine at it. Windows has no `.app` (the engine
 * looks for one only on macOS): there each of the three is found by its configuration folder in the throwaway HOME.
 */
function fakeApps(profile: TestProfile) {
  const apps = join(profile.root, 'Applications');
  const bin = join(profile.root, 'bin');
  for (const name of ['Cursor.app', 'Antigravity.app', 'DeepSeek Harness.app']) mkdirSync(join(apps, name, 'Contents'), { recursive: true });
  if (process.platform === 'win32') for (const dir of [['.cursor'], ['.gemini', 'config'], ['.dsh']]) mkdirSync(join(profile.home, ...dir), { recursive: true });
  mkdirSync(bin, { recursive: true });
  return { OPEN_ARTIFACTS_AGENTS_APP_DIRS: apps, OPEN_ARTIFACTS_AGENTS_BIN_DIRS: bin, OPEN_ARTIFACTS_AGENTS_LOGIN_SHELL: 'off' };
}
/** Cursor's plugin folder under the old name, as Open Artifact 0.22 put it. */
function legacyCursor(profile: TestProfile) {
  const dir = join(profile.home, '.cursor', 'plugins', 'local', 'open-artifact');
  mkdirSync(join(dir, '.cursor-plugin'), { recursive: true });
  writeFileSync(join(dir, '.cursor-plugin', 'plugin.json'), js({ name: 'open-artifact', version: '0.22.0' }));
  return dir;
}

function on(app: DesktopTestApp) {
  const run = <T = unknown>(expression: string) => app.chrome.evaluate<T>(expression);
  const waitFor = (expression: string, timeoutMs = 60_000) => app.chrome.waitFor(expression, timeoutMs);
  const click = (selector: string) =>
    run<boolean>(`(() => { const b = document.querySelector(${js(selector)}); if (!b || b.disabled) return false; b.click(); return true; })()`);
  const row = (id: string) => `[data-testid=agent-row][data-app=${id}]`;
  return {
    run,
    waitFor,
    click,
    row,
    /** An app's row's state, or null when it is not among the detected. */
    state: (id: string) => run<string | null>(`document.querySelector(${js(row(id))})?.dataset.state ?? null`),
    text: (selector: string) => run<string | null>(`document.querySelector(${js(selector)})?.textContent ?? null`),
    /** Waits for nothing to be under way and the list read. */
    idle: () =>
      waitFor(
        `!!document.querySelector('[data-testid=agents-list]') && !document.querySelector('.agents-block .oa-spinner, [data-testid=agents-loading]') && ![...document.querySelectorAll('[data-testid=agent-primary], [data-testid=agents-add-projects], [data-testid=agents-redetect]')].some((b) => b.disabled)`,
      ),
    /** A place of the skill's: a global folder by its id, or a project's row by its folder's name. */
    place: (which: { target: string } | { project: string }) =>
      'target' in which
        ? `[data-testid=agent-skill-place][data-kind=global][data-target=${which.target}]`
        : `[data-testid=agent-skill-place][data-kind=project]:has(.agents-path[title*=${js(`${sep}${which.project}${sep}`)}])`,
    /** Says yes to the question showing. */
    async yes() {
      assert.ok(await waitFor(`!!document.querySelector('[data-testid=agents-confirm-yes]')`, 20_000), 'no question');
      assert.ok(await until(async () => (await app.state()).overlay, 5000), 'the window is not covered while the question shows');
      assert.equal(await click('[data-testid=agents-confirm-yes]'), true);
    },
    /** Opens Agent plugins from the sidebar's row. */
    async open() {
      assert.ok(await waitFor(`!!document.querySelector('[data-testid=nav-agents]')`), 'no Agent plugins in the sidebar');
      assert.equal(await click('[data-testid=nav-agents]'), true);
      assert.ok(await waitFor(`!!document.querySelector('[data-testid=agents-page]')`), 'the page did not open');
      assert.ok(await waitFor(`!!document.querySelector('[data-testid=agents-detected]')`), 'the list was not read');
    },
  };
}

const finish = async (app: DesktopTestApp | null, profile: TestProfile) => {
  await app?.quit();
  await stopDaemon(profile);
  const left = leftovers(profile);
  if (!process.env.OA_DESKTOP_KEEP) rmSync(profile.root, { recursive: true, force: true });
  assert.deepEqual(left, [], 'processes of the test profile still run');
};

describe('Agent plugins', () => {
  let profile: TestProfile;
  let app: DesktopTestApp | null = null;
  let ui: ReturnType<typeof on>;

  before(async () => {
    profile = makeProfile('oa-desktop-agents-');
    app = await launchApp(profile, await freePort(), { env: fakeApps(profile) });
    await app.line(/\[desktop\] ready /);
    await app.connect();
    ui = on(present(app));
    await app.line(/agents: \d+ app\(s\) found/);
  });

  after(() => finish(app, profile));

  it('lists the apps found in the fake Applications folder, none with the plugin; the rest are folded away', T, async () => {
    await ui.open();
    // A page of its own on the home tab, in place of the library: its title, no settings list beside it, its row the
    // one in front.
    const current = (id: string) => `document.querySelector('[data-testid=nav-${id}]').getAttribute('aria-current')`;
    const only = (id: string) => `${['library', 'agents', 'settings'].map((row) => `${current(row)} ${row === id ? "=== 'page'" : '=== null'}`).join(' && ')}`;
    assert.ok(await ui.waitFor(only('agents')));
    assert.equal(await ui.text('[data-testid=agents-page] h1'), 'Agent plugins');
    assert.equal(await ui.run<boolean>(`document.querySelector('[data-testid=home]').hidden`), true);
    assert.equal(await ui.run<boolean>(`!!document.querySelector('[data-testid=agents] .oa-set-nav')`), false);
    assert.equal((await present(app).state()).overlay, false);
    // Library leaves it; Settings has no such section and leaves it too.
    assert.equal(await ui.click('[data-testid=nav-library]'), true);
    assert.ok(await ui.waitFor(`!document.querySelector('[data-testid=agents-page]') && !document.querySelector('[data-testid=home]').hidden && ${only('library')}`));
    await ui.open();
    assert.equal(await ui.click('[data-testid=nav-settings]'), true);
    assert.ok(await ui.waitFor(`!document.querySelector('[data-testid=agents-page]') && !!document.querySelector('[data-testid=settings-view]') && ${only('settings')}`));
    assert.equal(await ui.run<boolean>(`[...document.querySelectorAll('.oa-set-nav-item')].some((item) => item.dataset.section === 'agents')`), false);
    // The app menu's Agent Plugins…, from the settings view.
    assert.ok((await present(app).command('agents')).ok);
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=agents-detected]') && ${only('agents')}`), 'Agent Plugins… did not open the page');
    assert.equal(await ui.state('cursor'), 'absent');
    assert.equal(await ui.state('antigravity'), 'absent');
    assert.equal(await ui.run(`document.querySelector('${ui.row('cursor')} [data-testid=agent-primary]')?.dataset.action`), 'install');
    assert.equal(await ui.run(`document.querySelector('${ui.row('dsh')} [data-testid=agent-primary]')?.dataset.action`), 'guide');
    // Not found: folded, with a link to each one's setup page.
    assert.equal(await ui.run(`document.querySelectorAll('[data-testid=agent-missing]').length`), 0);
    assert.equal(await ui.click('[data-testid=agents-not-detected-toggle]'), true);
    assert.ok(await ui.waitFor(`document.querySelectorAll('[data-testid=agent-missing]').length > 0`));
    assert.ok(await ui.run<boolean>(`!!document.querySelector('[data-testid=agent-missing][data-app=claude-code]')`));
    assert.equal(await ui.click('[data-testid=agent-missing][data-app=claude-code] [data-testid=agent-docs]'), true);
    assert.ok(await present(app).line(/plugins\/claude-code/, 5000));
    // The carried version, Node not found here (no node on the test's PATH), no dot on Agent plugins.
    assert.match(present(await ui.text('[data-testid=agents-version]')), new RegExp(VERSION.replace(/\./g, '\\.')));
    assert.ok(await ui.run<boolean>(`!!document.querySelector('[data-testid=agents-node]')`));
    assert.equal(await ui.run<boolean>(`!!document.querySelector('[data-testid=agents-dot]')`), false);
  });

  it('Install puts the plugin in Cursor’s plugin folder of the throwaway HOME; Uninstall asks first', T, async () => {
    const folder = join(profile.home, '.cursor', 'plugins', 'local', 'open-artifacts');
    assert.equal(await ui.click(`${ui.row('cursor')} [data-testid=agent-primary]`), true);
    assert.ok(await ui.waitFor(`document.querySelector(${js(ui.row('cursor'))})?.dataset.state === 'current'`), await ui.text('[data-testid=agents-result]') ?? '');
    assert.ok(existsSync(join(folder, '.cursor-plugin', 'plugin.json')), 'no plugin folder');
    assert.equal(await ui.run(`document.querySelector('[data-testid=agents-result]')?.dataset.ok`), 'true');
    assert.ok(await ui.run<number>(`document.querySelectorAll('[data-testid=agents-next]').length`), 'no next steps');
    // Up to date: no main button; Uninstall in the menu.
    await ui.idle();
    assert.equal(await ui.run<boolean>(`!!document.querySelector('${ui.row('cursor')} [data-testid=agent-primary]')`), false);
    assert.equal(await ui.click(`${ui.row('cursor')} [data-testid=agent-more]`), true);
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=agent-menu-uninstall]')`));
    assert.equal(await ui.click('[data-testid=agent-menu-reveal]'), true);
    assert.ok(await present(app).line(new RegExp(`reveal ${folder.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')} \\(test mode: not shown\\)`), 5000));
    assert.equal(await ui.click(`${ui.row('cursor')} [data-testid=agent-more]`), true);
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=agent-menu-uninstall]')`));
    assert.equal(await ui.click('[data-testid=agent-menu-uninstall]'), true);
    assert.ok(await ui.waitFor(`document.querySelector('[data-testid=agents-confirm-reason]')?.dataset.code === 'uninstall'`));
    // Cancel leaves it.
    assert.equal(await ui.click('[data-testid=agents-confirm-cancel]'), true);
    assert.ok(await ui.waitFor(`!document.querySelector('[data-testid=agents-confirm]')`));
    assert.ok(existsSync(folder));
    assert.equal(await ui.click(`${ui.row('cursor')} [data-testid=agent-more]`), true);
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=agent-menu-uninstall]')`));
    assert.equal(await ui.click('[data-testid=agent-menu-uninstall]'), true);
    await ui.yes();
    assert.ok(await ui.waitFor(`document.querySelector(${js(ui.row('cursor'))})?.dataset.state === 'absent'`));
    assert.equal(existsSync(folder), false, 'the plugin folder is still there');
  });

  it('the folder of the old name is found again on Re-detect and moved with Migrate; Agent plugins has a dot meanwhile', T, async () => {
    const old = legacyCursor(profile);
    await ui.idle();
    assert.equal(await ui.click('[data-testid=agents-redetect]'), true);
    assert.ok(await ui.waitFor(`document.querySelector(${js(ui.row('cursor'))})?.dataset.state === 'legacy'`));
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=agents-dot]')`), 'no dot on Agent plugins');
    assert.equal(await ui.run(`document.querySelector('[data-testid=agents-dot]').getAttribute('aria-label')`), 'Updates available');
    assert.equal(await ui.run(`document.querySelector('${ui.row('cursor')} [data-testid=agent-primary]')?.dataset.action`), 'migrate');
    assert.equal(await ui.click(`${ui.row('cursor')} [data-testid=agent-primary]`), true);
    await ui.yes();
    assert.ok(await ui.waitFor(`document.querySelector(${js(ui.row('cursor'))})?.dataset.state === 'current'`), await ui.text('[data-testid=agents-result]') ?? '');
    assert.equal(existsSync(old), false, 'the old folder is still there');
    assert.ok(existsSync(join(profile.home, '.cursor', 'plugins', 'local', 'open-artifacts', '.cursor-plugin', 'plugin.json')));
    assert.ok(await ui.waitFor(`!document.querySelector('[data-testid=agents-dot]')`), 'the dot stayed');
  });

  it("DeepSeek Harness installs its plugin itself: its Steps say how; nothing is changed", T, async () => {
    await ui.idle();
    assert.equal(await ui.click(`${ui.row('dsh')} [data-testid=agent-primary]`), true);
    assert.ok(await ui.waitFor(`document.querySelectorAll('[data-testid=agents-step]').length >= 2`), 'no steps');
    assert.ok(await until(async () => (await present(app).state()).overlay, 5000), 'the window is not covered while the steps show');
    const codes = await ui.run<string[]>(`[...document.querySelectorAll('[data-testid=agents-step]')].map((s) => s.dataset.code)`);
    assert.ok(codes.includes('guide-dsh-add-plugin'), js(codes));
    // In this app's words, not a code.
    assert.equal(await ui.run<boolean>(`[...document.querySelectorAll('[data-testid=agents-step]')].some((s) => /guide-/.test(s.textContent))`), false);
    assert.equal(await ui.click('[data-testid=agents-steps-close]'), true);
    assert.ok(await ui.waitFor(`!document.querySelector('[data-testid=agents-steps]')`));
    // On Windows its folder in HOME is how it was found (`fakeApps`): left empty.
    if (process.platform === 'win32') assert.deepEqual(readdirSync(join(profile.home, '.dsh')), []);
    else assert.equal(existsSync(join(profile.home, '.dsh')), false);
  });

  it("Hermes, a guide app with Prepare: the plugin folder is put in the managed folder and the steps are read again", T, async () => {
    await ui.idle();
    mkdirSync(join(profile.home, '.hermes'), { recursive: true });
    assert.equal(await ui.click('[data-testid=agents-redetect]'), true);
    assert.ok(await ui.waitFor(`!!document.querySelector('${ui.row('hermes')}')`), 'Hermes is not listed');
    assert.equal(await ui.click(`${ui.row('hermes')} [data-testid=agent-primary]`), true);
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=agents-prepare]')`), 'no Prepare button');
    assert.equal(await ui.click('[data-testid=agents-prepare]'), true);
    // The result, with the next step in words, shows inside the dialog.
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=agents-steps] [data-testid=agents-result][data-ok=true] [data-testid=agents-next]')`), 'no result in the dialog');
    assert.equal(await ui.run<boolean>(`!/prepared-follow-guide/.test(document.querySelector('[data-testid=agents-steps]').textContent)`), true);
    // The steps were read again: the folder is there, so no step prepares it.
    assert.ok(await ui.waitFor(`document.querySelectorAll('[data-testid=agents-step]').length > 0 && ![...document.querySelectorAll('[data-testid=agents-step]')].some((s) => s.dataset.code === 'guide-prepare')`), 'the steps still prepare the folder');
    assert.ok(existsSync(join(profile.oaHome, 'agent-plugins', 'hermes', 'plugin.yaml')), 'the folder was not prepared');
    assert.equal(await ui.click('[data-testid=agents-steps-close]'), true);
    // Nothing of Hermes's own was changed.
    assert.equal(existsSync(join(profile.home, '.hermes', 'plugins')), false);
  });

  it('the skill for other agents: every global folder, installed or not; Install in ~/.agents/skills', T, async () => {
    await ui.idle();
    // Every known skills folder is a row, the shared one first, none with the skill yet.
    const targets = await ui.run<string[]>(`[...document.querySelectorAll('[data-testid=agent-skill-place][data-kind=global]')].map((r) => r.dataset.target)`);
    assert.equal(targets[0], 'default');
    assert.ok(targets.includes('claude-code') && targets.includes('cursor'), js(targets));
    assert.equal(await ui.run<boolean>(`[...document.querySelectorAll('[data-testid=agent-skill-place][data-kind=global]')].every((r) => r.dataset.state === 'absent')`), true);
    assert.match(present(await ui.text(`${ui.place({ target: 'claude-code' })} [data-testid=agent-skill-state]`)), /Claude Code · Not installed/);
    assert.match(present(await ui.text(`${ui.place({ target: 'claude-code' })} .agents-path`)), /^~\/\.claude\/skills$/);
    assert.ok(await ui.run<boolean>(`!!document.querySelector('[data-testid=agents-no-projects]')`));
    assert.equal(await ui.click(`${ui.place({ target: 'default' })} [data-testid=agent-skill-install]`), true);
    assert.ok(await ui.waitFor(`document.querySelector(${js(ui.place({ target: 'default' }))})?.dataset.state === 'current'`), (await ui.text('[data-testid=agents-result]')) ?? '');
    assert.ok(existsSync(join(profile.home, '.agents', 'skills', 'open-artifacts', 'SKILL.md')));
    // The MCP entry to paste, once a global copy is there; Copy is only logged.
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=agents-mcp]')`));
    assert.equal(await ui.click('[data-testid=agents-mcp-copy]'), true);
    assert.ok(await present(app).line(/agents: copy \d+ characters \(test mode: not copied\)/, 5000));
  });

  it('an older copy in ~/.claude/skills puts the dot on Agent plugins; Update brings it to this version and the dot goes', T, async () => {
    const copy = join(profile.home, '.claude', 'skills', 'open-artifacts');
    mkdirSync(join(copy, 'vendor'), { recursive: true });
    writeFileSync(join(copy, 'vendor', 'runtime.json'), js({ version: '0.0.1' }));
    await ui.idle();
    assert.equal(await ui.click('[data-testid=agents-redetect]'), true);
    assert.ok(await ui.waitFor(`document.querySelector(${js(ui.place({ target: 'claude-code' }))})?.dataset.state === 'outdated'`));
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=agents-dot]')`), 'no dot on Agent plugins');
    assert.match(present(await ui.text(`${ui.place({ target: 'claude-code' })} [data-testid=agent-skill-state]`)), new RegExp(`0\\.0\\.1 → ${VERSION.replace(/\./g, '\\.')}`));
    await ui.idle();
    assert.equal(await ui.click(`${ui.place({ target: 'claude-code' })} [data-testid=agent-skill-update]`), true);
    assert.ok(await ui.waitFor(`document.querySelector(${js(ui.place({ target: 'claude-code' }))})?.dataset.state === 'current'`), (await ui.text('[data-testid=agents-result]')) ?? '');
    assert.equal((JSON.parse(readFileSync(join(copy, 'vendor', 'runtime.json'), 'utf8')) as { version: string }).version, VERSION);
    assert.ok(await ui.waitFor(`!document.querySelector('[data-testid=agents-dot]')`), 'the dot stayed');
  });

  it('Add Projects installs into two projects at once; each is listed with its version; Uninstall one asks first', T, async () => {
    const projects = ['ferry-project', 'harbor-project'].map((name) => join(profile.root, name));
    for (const project of projects) {
      mkdirSync(project);
      await present(app).chrome.evaluate(`desktop.test.pickNext(${js(project)})`);
    }
    await ui.idle();
    assert.equal(await ui.click('[data-testid=agents-add-projects]'), true);
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=agents-project-dialog]')`));
    assert.equal(await ui.run(`document.querySelector('[data-testid=agents-project-form] [aria-checked=true]')?.dataset.value`), 'light');
    assert.equal(await ui.click('[data-testid=agents-project-choose]'), true);
    assert.ok(await ui.waitFor(`document.querySelectorAll('[data-testid=agent-skill-place][data-kind=project]').length === 2`), (await ui.text('[data-testid=agents-batch]')) ?? '');
    // How it went, for each folder.
    assert.ok(await ui.waitFor(`document.querySelectorAll('[data-testid=agents-batch] [data-testid=agents-batch-item][data-ok=true]').length === 2`));
    for (const project of projects) {
      assert.ok(existsSync(join(project, '.agents', 'skills', 'open-artifacts', 'SKILL.md')), project);
      const row = ui.place({ project: project.split(/[\\/]/).pop() ?? '' });
      assert.equal(await ui.run(`document.querySelector(${js(row)})?.dataset.state`), 'current');
      assert.equal(await ui.run(`document.querySelector(${js(row)})?.dataset.form`), 'light');
      assert.match(present(await ui.text(`${row} [data-testid=agent-skill-state]`)), new RegExp(`\\.agents/skills · ${VERSION.replace(/\./g, '\\.')} · Up to date`));
    }

    await ui.idle();
    const ferry = ui.place({ project: 'ferry-project' });
    assert.equal(await ui.click(`${ferry} [data-testid=agent-skill-more]`), true);
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=agent-skill-remove]')`));
    assert.equal(await ui.click('[data-testid=agent-skill-remove]'), true);
    assert.ok(await ui.waitFor(`document.querySelector('[data-testid=agents-confirm-reason]')?.dataset.code === 'remove-skill'`));
    await ui.yes();
    assert.ok(await ui.waitFor(`document.querySelectorAll('[data-testid=agent-skill-place][data-kind=project]').length === 1`));
    assert.equal(existsSync(join(projects[0], '.agents', 'skills', 'open-artifacts')), false, 'the copy is still there');
    assert.ok(existsSync(join(projects[1], '.agents', 'skills', 'open-artifacts', 'SKILL.md')), 'the other project lost its copy');
    assert.ok(existsSync(join(profile.home, '.agents', 'skills', 'open-artifacts', 'SKILL.md')), 'the global copy went too');
  });

  it('an action that fails says why, with the failing step', T, async () => {
    // Antigravity's plugin folder cannot be made: a file stands where it goes.
    mkdirSync(join(profile.home, '.gemini', 'config'), { recursive: true });
    writeFileSync(join(profile.home, '.gemini', 'config', 'plugins'), 'not a folder');
    await ui.idle();
    assert.equal(await ui.click(`${ui.row('antigravity')} [data-testid=agent-primary]`), true);
    assert.ok(await ui.waitFor(`document.querySelector('[data-testid=agents-result]')?.dataset.ok === 'false'`, 60_000));
    assert.match(present(await ui.text('[data-testid=agents-error]')), /Antigravity/);
    assert.equal(await ui.state('antigravity'), 'absent');
  });
});

describe('Agent plugins: the notice of a new version, in Chinese', () => {
  let profile: TestProfile;
  let app: DesktopTestApp | null = null;
  let port: number;

  before(async () => {
    profile = makeProfile('oa-desktop-agents-notice-');
    port = await freePort();
    legacyCursor(profile);
    mkdirSync(join(profile.oaHome, 'desktop', 'user-data'), { recursive: true });
    writeFileSync(join(profile.oaHome, 'desktop', 'user-data', 'settings.json'), js({ locale: 'zh-CN', agentsNoticeVersion: '0.0.1' }));
  });

  after(() => finish(app, profile));

  it('says once that an app has a plugin to move; its button opens Agent plugins', T, async () => {
    app = await launchApp(profile, port, { env: fakeApps(profile), defaultLocale: false });
    await app.line(/\[desktop\] ready /);
    await app.connect();
    const ui = on(app);
    const shown = await until(() => present(app).chrome.evaluate<{ id: string | null; name: string } | null>('desktop.test.notice()'), 60_000);
    assert.equal(shown?.name, '1 个 agent 应用里的插件可以升级', 'no notice');
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=agents-dot]')`));
    const settings = JSON.parse(readFileSync(join(profile.oaHome, 'desktop', 'user-data', 'settings.json'), 'utf8')) as { agentsNoticeVersion: string };
    assert.equal(settings.agentsNoticeVersion, VERSION);
    // Its button, from the notice's own page.
    const target = await present(app).cdp.waitTarget((t) => t.type === 'page' && t.url.endsWith('/renderer/notice/notice.html'));
    const page = await present(app).cdp.attach(target.targetId);
    await page.send('Runtime.enable');
    assert.equal(await page.evaluate<string>(`document.querySelector('[data-testid=notice-reveal]').textContent`), '打开 Agent 插件');
    await page.evaluate<boolean>(`document.querySelector('[data-testid=notice-reveal]').click(), true`);
    assert.ok(await ui.waitFor(`!!document.querySelector('[data-testid=agents-page]')`), 'Agent plugins did not open');
    assert.equal(await ui.run(`document.querySelector('[data-testid=nav-agents]').getAttribute('aria-current')`), 'page');
    assert.equal((await ui.text('[data-testid=nav-agents]'))?.trim(), 'Agent 插件');
    assert.ok(await ui.waitFor(`document.querySelector(${js(ui.row('cursor'))})?.dataset.state === 'legacy'`));
    // The page in Chinese.
    assert.equal(await ui.text('[data-testid=agents-page] h1'), 'Agent 插件');
    assert.equal(await ui.run(`document.querySelector('${ui.row('cursor')} [data-testid=agent-primary]')?.textContent.trim()`), '迁移');
    assert.match(present(await ui.text(`${ui.row('cursor')} [data-testid=agent-state]`)), /0\.22\.0/);
    assert.equal(await ui.run<boolean>(`/[\\u4e00-\\u9fff]/.test(document.querySelector('[data-testid=agents-detected]').textContent)`), true);
    assert.equal(await present(app).chrome.evaluate(`desktop.test.notice()`), null);
  });

  it('not again for the same version', T, async () => {
    await present(app).quit();
    app = await launchApp(profile, port, { env: fakeApps(profile), defaultLocale: false });
    await app.line(/\[desktop\] ready /);
    await app.connect();
    await app.line(/agents: \d+ app\(s\) found/);
    await new Promise((done) => setTimeout(done, 1000));
    assert.equal(await app.chrome.evaluate('desktop.test.notice()'), null);
    assert.equal(app.lines.some((line) => line.includes('notice says')), false);
    // The dot stays while there is something to do.
    assert.ok(await app.chrome.waitFor(`!!document.querySelector('[data-testid=agents-dot]')`, 20_000));
  });
});
