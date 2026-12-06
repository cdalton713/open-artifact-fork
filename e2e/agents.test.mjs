// `open-artifacts agents`, through the built command line (`skills/open-artifacts/scripts/open-artifacts.mjs`), on a
// throwaway HOME and Open Artifacts home, with fake `claude`, `codex`, `copilot` and `grok` on PATH
// (`lib/fake-agent-bin.mjs`: they record their argv and write their registries the way the real ones do). No real
// agent app, no login shell, no `.app` folder and no daemon is involved.
//
//  (a) `agents list --json`: every app absent, the four command lines found, nothing written.
//  (b) install into the four `cli` apps from an older runtime, then `update --all` from the built one: each runs its
//      app's commands, and the plugin the app runs is the built skill's, byte for byte.
//  (c) Cursor and Antigravity (copy): the folder in their plugin folder, with its install mark.
//  (d) uninstall everything: the apps' registries are empty again and the managed folder holds nothing of theirs.
//  (e) migrate from the name before 0.23 (Codex from a checkout, Cursor copied by hand) and remove a leftover old
//      marketplace (Claude Code).
//  (f) skills: a global whole copy, a light project copy that runs it by a `~` path, list and remove.
//  (g) inside an agent session (CLAUDECODE set) every change is refused and nothing is changed.
//
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { run } from './lib/cli.mjs';
import { removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 180000 };
const SKILL = path.join(repoRoot, 'skills', 'open-artifacts');
const CLI = path.join(SKILL, 'scripts', 'open-artifacts.mjs');
const FAKE = path.join(repoRoot, 'e2e', 'lib', 'fake-agent-bin.mjs');
const skip =
  process.platform === 'win32'
    ? 'the fake command lines are shell scripts'
    : !fs.existsSync(CLI) || !fs.existsSync(path.join(SKILL, 'vendor', 'agent-plugins', 'claude-code'))
      ? 'not built (npm run build, node scripts/build-skill.mjs)'
      : false;

const version = skip ? '0.0.0' : JSON.parse(fs.readFileSync(path.join(SKILL, 'vendor', 'runtime.json'), 'utf8')).version;
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

describe('open-artifacts agents', { skip }, () => {
  let root;
  let home;
  let oaHome;
  let log;
  let oldRuntime;
  let env;

  /** The built command line with the world's environment (`extra` added). */
  const agents = async (args, extra = {}) => {
    const result = await run(CLI, ['agents', ...args], { cwd: root, env: { ...env, ...extra }, timeout: 120000 });
    return result;
  };
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)) : []);
  const callLines = () => calls().map(c => `${c.app} ${c.args.join(' ')}`);
  const clearCalls = () => fs.rmSync(log, { force: true });
  const appOf = (report, id) => report.apps.find(a => a.id === id);
  const market = () => path.join(oaHome, 'agent-plugins');

  before(() => {
    root = tmpDir('agents');
    home = path.join(root, 'home');
    oaHome = path.join(root, 'oa-home');
    log = path.join(root, 'calls.jsonl');
    const bin = path.join(root, 'bin');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(bin, { recursive: true });
    for (const app of ['claude', 'codex', 'copilot', 'grok']) {
      const file = path.join(bin, app);
      fs.writeFileSync(file, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE)} ${app} "$@"\n`);
      fs.chmodSync(file, 0o755);
    }
    // An older runtime: the built skill's plugin files, with an older version (the skill's own entries, small).
    oldRuntime = path.join(root, 'old-runtime');
    fs.mkdirSync(path.join(oldRuntime, 'vendor'), { recursive: true });
    fs.cpSync(path.join(SKILL, 'vendor', 'agent-plugins'), path.join(oldRuntime, 'vendor', 'agent-plugins'), { recursive: true });
    fs.writeFileSync(path.join(oldRuntime, 'vendor', 'runtime.json'), JSON.stringify({ version: '0.24.0' }));
    fs.copyFileSync(path.join(SKILL, 'SKILL.md'), path.join(oldRuntime, 'SKILL.md'));
    for (const [wrapper, manifest] of [['claude-code', '.claude-plugin/plugin.json'], ['codex', 'plugin.json'], ['copilot', 'plugin.json'], ['grok', '.grok-plugin/plugin.json'], ['cursor', '.cursor-plugin/plugin.json'], ['antigravity', 'plugin.json']]) {
      const file = path.join(oldRuntime, 'vendor', 'agent-plugins', wrapper, manifest);
      fs.writeFileSync(file, JSON.stringify({ ...readJson(file), version: '0.24.0' }, null, 2));
    }
    // Only what the suite gives: no agent session, no real home, no login shell, no /Applications.
    env = {
      HOME: home,
      PATH: [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter),
      TMPDIR: process.env.TMPDIR ?? '/tmp',
      OPEN_ARTIFACTS_HOME: oaHome,
      OPEN_ARTIFACTS_PORT: '47391',
      OPEN_ARTIFACTS_APP_HOME: home,
      OPEN_ARTIFACTS_AGENTS_LOGIN_SHELL: 'off',
      OPEN_ARTIFACTS_AGENTS_APP_DIRS: '',
      OPEN_ARTIFACTS_AGENTS_BIN_DIRS: '',
      OPEN_ARTIFACTS_RUNTIME_UPDATE: 'bundled',
      FAKE_AGENT_LOG: log,
    };
  });
  after(removeTmp);

  it('(a) lists every app as absent, finds the four command lines, and writes nothing', T, async () => {
    const result = await agents(['list', '--json']);
    assert.equal(result.code, 0, result.stderr);
    const report = result.json;
    assert.equal(report.version, version);
    assert.deepEqual(report.apps.map(a => a.id), ['claude-code', 'codex', 'copilot', 'grok', 'cursor', 'antigravity', 'dsh']);
    for (const id of ['claude-code', 'codex', 'copilot', 'grok']) {
      const app = appOf(report, id);
      assert.equal(app.app.by, 'cli', id);
      assert.equal(app.plugin.state, 'absent', id);
      assert.deepEqual(app.actions, ['install'], id);
    }
    assert.equal(appOf(report, 'cursor').app.found, false);
    assert.equal(report.node.ok, true);
    assert.deepEqual(calls(), [], 'no app command line runs for the list');
    assert.equal(fs.existsSync(oaHome), false, 'the Open Artifacts home is not made');
    const text = await agents(['list']);
    assert.match(text.stdout, /Claude Code \[claude-code\] {2}absent/);
  });

  it('(b) installs into the four cli apps, then update --all brings them to the built runtime', T, async () => {
    for (const id of ['claude-code', 'codex', 'copilot', 'grok']) {
      const result = await agents(['install', id, '--json'], { OPEN_ARTIFACTS_AGENTS_RUNTIME: oldRuntime });
      assert.equal(result.code, 0, `${id}: ${result.stdout}${result.stderr}`);
      assert.equal(result.json.ok, true, id);
      assert.equal(result.json.app.plugin.state, 'current', id);
      assert.equal(result.json.app.plugin.version, '0.24.0', id);
    }
    assert.deepEqual(callLines(), [
      `claude plugin marketplace add ${market()} --json`,
      'claude plugin install open-artifacts@open-artifacts --json',
      `codex plugin marketplace add ${market()}`,
      'codex plugin add open-artifacts@open-artifacts --json',
      `copilot plugin marketplace add ${market()}`,
      'copilot plugin install open-artifacts@open-artifacts',
      `grok plugin install ${path.join(market(), 'grok')} --trust`,
    ]);
    assert.deepEqual(Object.keys(readJson(path.join(market(), 'installs.json')).apps).sort(), ['claude-code', 'codex', 'copilot', 'grok']);

    const listed = (await agents(['list', '--json'])).json;
    for (const id of ['claude-code', 'codex', 'copilot', 'grok']) assert.equal(appOf(listed, id).plugin.state, 'outdated', id);

    clearCalls();
    const batch = await agents(['update', '--all', '--json']);
    assert.equal(batch.code, 0, batch.stdout + batch.stderr);
    assert.deepEqual(batch.json.results.map(r => [r.app.id, r.ok, r.app.plugin.version]), [
      ['claude-code', true, version],
      ['codex', true, version],
      ['copilot', true, version],
      ['grok', true, version],
    ]);
    assert.deepEqual(callLines(), [
      'claude plugin update open-artifacts@open-artifacts --json',
      'codex plugin add open-artifacts@open-artifacts --json',
      'grok plugin uninstall open-artifacts',
      `grok plugin install ${path.join(market(), 'grok')} --trust`,
    ]);
    // What the app runs is the built skill.
    const claudePlugin = readJson(path.join(home, '.claude', 'plugins', 'installed_plugins.json')).plugins['open-artifacts@open-artifacts'][0].installPath;
    assert.equal(readJson(path.join(claudePlugin, 'skills', 'open-artifacts', 'vendor', 'runtime.json')).version, version);
    assert.equal(fs.readFileSync(path.join(claudePlugin, 'skills', 'open-artifacts', 'SKILL.md'), 'utf8'), fs.readFileSync(path.join(SKILL, 'SKILL.md'), 'utf8'));
    assert.equal(readJson(path.join(market(), 'copilot', 'plugin.json')).version, version);
  });

  it('(c) copies the plugin folder into Cursor and Antigravity', T, async () => {
    fs.mkdirSync(path.join(home, '.cursor'), { recursive: true });
    fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
    for (const [id, folder, manifest] of [
      ['cursor', path.join(home, '.cursor', 'plugins', 'local', 'open-artifacts'), '.cursor-plugin/plugin.json'],
      ['antigravity', path.join(home, '.gemini', 'config', 'plugins', 'open-artifacts'), 'plugin.json'],
    ]) {
      const result = await agents(['install', id, '--json']);
      assert.equal(result.code, 0, result.stdout + result.stderr);
      assert.equal(readJson(path.join(folder, manifest)).version, version);
      assert.equal(readJson(path.join(folder, '.open-artifacts-install.json')).version, version);
      assert.equal(readJson(path.join(folder, 'skills', 'open-artifacts', 'vendor', 'runtime.json')).version, version);
      assert.equal(result.json.app.plugin.source, 'managed');
    }
  });

  it('(d) uninstalls everything: the registries are empty again', T, async () => {
    clearCalls();
    for (const id of ['claude-code', 'codex', 'copilot', 'grok', 'cursor', 'antigravity']) {
      const result = await agents(['uninstall', id, '--json']);
      assert.equal(result.code, 0, `${id}: ${result.stdout}${result.stderr}`);
      assert.equal(result.json.app.plugin.state, 'absent', id);
    }
    assert.deepEqual(readJson(path.join(home, '.claude', 'plugins', 'installed_plugins.json')).plugins, {});
    assert.deepEqual(readJson(path.join(home, '.claude', 'plugins', 'known_marketplaces.json')), {});
    assert.equal(readJson(path.join(home, '.copilot', 'settings.json')).enabledPlugins['open-artifacts@open-artifacts'], false);
    assert.deepEqual(readJson(path.join(home, '.grok', 'installed-plugins', 'registry.json')).repos, {});
    assert.ok(!fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8').includes('open-artifacts'));
    assert.deepEqual(fs.readdirSync(market()).sort(), ['installs.json']);
    assert.deepEqual(readJson(path.join(market(), 'installs.json')).apps, {});
    assert.equal(fs.existsSync(path.join(home, '.cursor', 'plugins', 'local', 'open-artifacts')), false);
  });

  it('(e) migrates from the old name and removes a leftover old marketplace', T, async () => {
    // Codex: the old name from a checkout's marketplace, cached.
    const checkout = path.join(root, 'checkout', 'dist', 'plugins');
    fs.mkdirSync(path.join(checkout, '.agents', 'plugins'), { recursive: true });
    fs.writeFileSync(path.join(checkout, '.agents', 'plugins', 'marketplace.json'), JSON.stringify({ name: 'open-artifact', plugins: [{ name: 'open-artifact', source: { source: 'local', path: './codex' } }] }));
    fs.mkdirSync(path.join(checkout, 'codex'), { recursive: true });
    fs.writeFileSync(path.join(checkout, 'codex', 'plugin.json'), JSON.stringify({ name: 'open-artifact', version: '0.21.0' }));
    const fake = (app, ...args) => run(FAKE, [app, ...args], { env: { HOME: home, PATH: env.PATH } });
    assert.equal((await fake('codex', 'plugin', 'marketplace', 'add', checkout)).code, 0);
    assert.equal((await fake('codex', 'plugin', 'add', 'open-artifact@open-artifact')).code, 0);
    // Claude Code: only the old marketplace is left.
    fs.mkdirSync(path.join(checkout, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(path.join(checkout, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'open-artifact', plugins: [] }));
    assert.equal((await fake('claude', 'plugin', 'marketplace', 'add', checkout)).code, 0);
    // Cursor: the old folder copied by hand.
    const oldCursor = path.join(home, '.cursor', 'plugins', 'local', 'open-artifact');
    fs.mkdirSync(path.join(oldCursor, '.cursor-plugin'), { recursive: true });
    fs.writeFileSync(path.join(oldCursor, '.cursor-plugin', 'plugin.json'), JSON.stringify({ name: 'open-artifact', version: '0.18.0' }));

    const listed = (await agents(['list', '--json'])).json;
    assert.equal(appOf(listed, 'codex').plugin.state, 'legacy');
    assert.deepEqual(appOf(listed, 'codex').actions, ['migrate', 'remove-legacy']);
    assert.equal(appOf(listed, 'claude-code').plugin.state, 'absent');
    assert.ok(appOf(listed, 'claude-code').notes.some(n => n.code === 'legacy-leftover'));
    assert.equal(appOf(listed, 'cursor').plugin.state, 'legacy');

    clearCalls();
    const codex = await agents(['migrate', 'codex', '--json']);
    assert.equal(codex.code, 0, codex.stdout + codex.stderr);
    assert.equal(codex.json.app.plugin.state, 'current');
    assert.equal(codex.json.app.plugin.legacy, null);
    assert.deepEqual(callLines(), [
      'codex plugin remove open-artifact@open-artifact --json',
      'codex plugin marketplace remove open-artifact',
      `codex plugin marketplace add ${market()}`,
      'codex plugin add open-artifacts@open-artifacts --json',
    ]);
    const claude = await agents(['remove-legacy', 'claude-code', '--json']);
    assert.equal(claude.code, 0, claude.stdout + claude.stderr);
    assert.deepEqual(readJson(path.join(home, '.claude', 'plugins', 'known_marketplaces.json')), {});
    const cursor = await agents(['migrate', 'cursor', '--json']);
    assert.equal(cursor.code, 0, cursor.stdout + cursor.stderr);
    assert.equal(fs.existsSync(oldCursor), false);
    assert.ok(fs.existsSync(path.join(home, '.cursor', 'plugins', 'local', 'open-artifacts', '.open-artifacts-install.json')));
  });

  it('(f) installs the skill globally and into a project, lists and removes it', T, async () => {
    const global = path.join(home, '.agents', 'skills', 'open-artifacts');
    const installed = await agents(['skill', 'install', '--global', '--json']);
    assert.equal(installed.code, 0, installed.stdout + installed.stderr);
    assert.equal(readJson(path.join(global, 'vendor', 'runtime.json')).version, version);
    assert.ok(fs.existsSync(path.join(global, 'scripts', 'open-artifacts.mjs')));
    const project = path.join(root, 'project');
    fs.mkdirSync(project);
    const light = await agents(['skill', 'install', '--project', project, '--json']);
    assert.equal(light.code, 0, light.stdout + light.stderr);
    const skillFile = fs.readFileSync(path.join(project, '.agents', 'skills', 'open-artifacts', 'SKILL.md'), 'utf8');
    assert.match(skillFile, /^generated-by: open-artifacts /m);
    assert.ok(skillFile.includes('node ~/.agents/skills/open-artifacts/scripts/open-artifacts.mjs'));
    assert.ok(!skillFile.includes(home));
    const listed = (await agents(['skill', 'list', '--json'])).json;
    assert.deepEqual(listed.skills.map(s => [s.scope, s.form, s.state]), [['global', 'full', 'current'], ['project', 'light', 'current']]);
    assert.deepEqual(listed.mcp.args, [path.join(global, 'scripts', 'open-artifacts.mjs'), 'mcp']);
    const removed = await agents(['skill', 'remove', path.join(project, '.agents', 'skills', 'open-artifacts'), '--json']);
    assert.equal(removed.code, 0, removed.stdout + removed.stderr);
    assert.equal(fs.existsSync(path.join(project, '.agents', 'skills', 'open-artifacts')), false);
  });

  it('(g) refuses every change inside an agent session; the list and the guide still answer', T, async () => {
    clearCalls();
    const before = fs.readFileSync(path.join(market(), 'installs.json'), 'utf8');
    for (const args of [['install', 'grok'], ['uninstall', 'codex'], ['update', '--all'], ['skill', 'install', '--global']]) {
      const result = await agents(args, { CLAUDECODE: '1' });
      assert.equal(result.code, 1, args.join(' '));
      assert.match(result.stderr, /person's decision/);
      assert.match(result.stderr, new RegExp(`open-artifacts agents ${args.join(' ')}`));
    }
    assert.deepEqual(calls(), []);
    assert.equal(fs.readFileSync(path.join(market(), 'installs.json'), 'utf8'), before);
    assert.equal((await agents(['list', '--json'], { CLAUDECODE: '1' })).code, 0);
    const guide = await agents(['guide', 'dsh', '--json'], { CLAUDECODE: '1' });
    assert.equal(guide.code, 0, guide.stderr);
    assert.deepEqual(guide.json.steps.map(s => s.code), ['guide-dsh-open-plugins', 'guide-dsh-add-plugin', 'guide-restart-app']);
  });
});
