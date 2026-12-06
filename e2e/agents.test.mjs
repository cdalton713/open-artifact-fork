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
//  (f) skills: a global whole copy, a light project copy (`--light`) that runs it by a `~` path, linked from the
//      project's `.claude/skills` (`--link`), list (every global folder, installed or not; the project's links) and
//      remove (the copy and its link); then a project with no `--light`, which gets a whole copy with its runtime.
//  (g) inside an agent session (CLAUDECODE set) every change is refused and nothing is changed.
//  (h) `agents prepare hermes` assembles <home>/agent-plugins/hermes (the built wrapper, its skill, byte for byte), the guide
//      names it, a link to it makes the plugin `current` and `managed`, and `doctor --harness hermes` reads the same.
//  (i) the apps that can also be set up by hand, found from their files: Pi (settings.json + its npm folder), OMP
//      (inferred layout), Orca (its lock file; macOS), and Devin and ZCode, whose plugin is never reported; without their
//      command lines only the guide is offered. Then with fake `hermes`, `pi`, `omp` and `devin` on PATH (and, on
//      macOS, fake `Orca.app` and `DeepSeek Harness.app` with their command lines inside): `update --all` updates OMP;
//      Hermes is uninstalled and installed again (linked, turned on, its skill rendered by the real node from the
//      linked plugin); Pi reinstalled pinned; Devin refused signed out (`sign_in_first`), then installed and shown from
//      the ledger; Orca refused while not running (`app_not_running`), then migrated once `--approve` gives the
//      fingerprint it asked for; DeepSeek Harness installed into its desktop profile, with no check that the app is
//      quit, and told to reopen it; npm's dsh on PATH, without the app, installs into the web profile.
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
const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
};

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
    assert.deepEqual(report.apps.map(a => a.id), ['claude-code', 'codex', 'copilot', 'grok', 'cursor', 'antigravity', 'hermes', 'devin', 'pi', 'omp', 'dsh', 'orca', 'zcode']);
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

  it('(f) installs the skill globally and into projects (light, and a whole copy by default), lists and removes it', T, async () => {
    const global = path.join(home, '.agents', 'skills', 'open-artifacts');
    const installed = await agents(['skill', 'install', '--global', '--json']);
    assert.equal(installed.code, 0, installed.stdout + installed.stderr);
    assert.equal(readJson(path.join(global, 'vendor', 'runtime.json')).version, version);
    assert.ok(fs.existsSync(path.join(global, 'scripts', 'open-artifacts.mjs')));
    const project = path.join(root, 'project');
    fs.mkdirSync(project);
    const light = await agents(['skill', 'install', '--project', project, '--link', '.claude/skills', '--light', '--json']);
    assert.equal(light.code, 0, light.stdout + light.stderr);
    // .claude/skills/open-artifacts is a relative link to the copy (a junction on Windows).
    const link = path.join(project, '.claude', 'skills', 'open-artifacts');
    assert.ok(fs.lstatSync(link).isSymbolicLink(), 'no link in .claude/skills');
    assert.equal(fs.realpathSync(link), fs.realpathSync(path.join(project, '.agents', 'skills', 'open-artifacts')));
    if (process.platform !== 'win32') assert.equal(fs.readlinkSync(link), path.join('..', '..', '.agents', 'skills', 'open-artifacts'));
    assert.deepEqual(light.json.skill.links, ['.claude/skills']);
    const skillFile = fs.readFileSync(path.join(project, '.agents', 'skills', 'open-artifacts', 'SKILL.md'), 'utf8');
    assert.match(skillFile, /^generated-by: open-artifacts /m);
    assert.ok(skillFile.includes('node "$HOME/.agents/skills/open-artifacts/scripts/open-artifacts.mjs"'));
    assert.ok(!skillFile.includes(home));
    const listed = (await agents(['skill', 'list', '--json'])).json;
    assert.deepEqual(listed.skills.map(s => [s.scope, s.form, s.state]), [['global', 'full', 'current'], ['project', 'light', 'current']]);
    assert.deepEqual(listed.mcp.args, [path.join(global, 'scripts', 'open-artifacts.mjs'), 'mcp']);
    // Every global folder with the copy in it, by its place in skills; the project copy with its project.
    assert.equal(listed.skillTargets[0].id, 'default');
    assert.equal(listed.skillTargets[0].skill, 0);
    assert.ok(listed.skillTargets.slice(1).every(t => t.skill === null && t.title), JSON.stringify(listed.skillTargets));
    assert.deepEqual(listed.skills[1].project, { dir: project, display: listed.skills[1].project.display, subdir: '.agents/skills' });
    assert.deepEqual(listed.skills[1].links, ['.claude/skills']);
    assert.equal(listed.skillUpdates, 0);
    const text = await agents(['skill', 'list']);
    assert.match(text.stdout, /^ {2}~\/\.agents\/skills \(shared\) {2}current /m);
    assert.match(text.stdout, /^ {2}\S+ \(Claude Code\) {2}not installed$/m);
    assert.match(text.stdout, /^Projects:\n {2}\S+ \(\.agents\/skills, linked from \.claude\/skills\) {2}current \S+, light$/m);
    const removed = await agents(['skill', 'remove', path.join(project, '.agents', 'skills', 'open-artifacts'), '--json']);
    assert.equal(removed.code, 0, removed.stdout + removed.stderr);
    assert.equal(fs.existsSync(path.join(project, '.agents', 'skills', 'open-artifacts')), false);
    assert.throws(() => fs.lstatSync(link), /ENOENT/, 'the link is still there');
    // With no --light, a project gets a whole copy, its runtime with it.
    const whole = path.join(root, 'project-whole');
    fs.mkdirSync(whole);
    const full = await agents(['skill', 'install', '--project', whole, '--json']);
    assert.equal(full.code, 0, full.stdout + full.stderr);
    assert.equal(full.json.skill.form, 'full');
    assert.equal(readJson(path.join(whole, '.agents', 'skills', 'open-artifacts', 'vendor', 'runtime.json')).version, version);
    assert.match((await agents(['skill', 'list'])).stdout, /^Projects:\n {2}\S+ \(\.agents\/skills\) {2}current \S+, full$/m);
    const gone = await agents(['skill', 'remove', path.join(whole, '.agents', 'skills', 'open-artifacts'), '--json']);
    assert.equal(gone.code, 0, gone.stdout + gone.stderr);
    assert.equal(fs.existsSync(path.join(whole, '.agents', 'skills', 'open-artifacts')), false);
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
    assert.deepEqual(guide.json.steps.map(s => s.code), ['guide-dsh-open-plugins', 'guide-dsh-add-plugin', 'guide-restart-app', 'guide-dsh-cli', 'guide-dsh-npx']);
    assert.deepEqual(guide.json.steps.slice(-2).map(s => s.command), ['dsh plugin --profile web add dsh-open-artifacts', 'npx -p @deepseek-ai/dsh dsh plugin --profile web add dsh-open-artifacts']);
  });
  it('(h) prepare hermes: the folder, the guide, the link, doctor', T, async () => {
    fs.mkdirSync(path.join(home, '.hermes'), { recursive: true });
    const before = (await agents(['guide', 'hermes', '--json'])).json;
    assert.equal(before.steps[0].code, 'guide-prepare');
    assert.equal(before.steps[0].command, 'open-artifacts agents prepare hermes');
    assert.equal(before.steps[0].path, path.join(market(), 'hermes'));
    const listed = (await agents(['list', '--json'])).json;
    assert.deepEqual(appOf(listed, 'hermes').actions, ['guide', 'prepare']);
    assert.equal(fs.existsSync(path.join(market(), 'hermes')), false, 'the guide prepares nothing');

    const refused = await agents(['prepare', 'hermes'], { CLAUDECODE: '1' });
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /person's decision/);
    assert.match(refused.stderr, /open-artifacts agents prepare hermes/);
    assert.equal(fs.existsSync(path.join(market(), 'hermes')), false);

    const result = await agents(['prepare', 'hermes', '--json']);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.equal(result.json.ok, true);
    assert.deepEqual(result.json.steps.map(step => step.label), ['step-assemble']);
    assert.deepEqual(result.json.next.map(next => next.code), ['prepared-follow-guide']);
    const folder = path.join(market(), 'hermes');
    const built = path.join(SKILL, 'vendor', 'agent-plugins', 'hermes');
    assert.equal(fs.readFileSync(path.join(folder, 'plugin.yaml'), 'utf8'), fs.readFileSync(path.join(built, 'plugin.yaml'), 'utf8'));
    assert.equal(fs.readFileSync(path.join(folder, '__init__.py'), 'utf8'), fs.readFileSync(path.join(built, '__init__.py'), 'utf8'));
    assert.equal(readJson(path.join(folder, 'skills', 'open-artifacts', 'vendor', 'runtime.json')).version, version);
    assert.equal(readJson(path.join(market(), 'installs.json')).apps.hermes.version, version);
    assert.deepEqual(callLines(), [], 'no command line runs');

    const again = await agents(['prepare', 'hermes', '--json']);
    assert.equal(again.code, 1);
    assert.equal(again.json.error.code, 'not_available');
    const after = (await agents(['guide', 'hermes', '--json'])).json;
    assert.ok(!after.steps.some(step => step.code === 'guide-prepare'));
    assert.ok(after.steps.some(step => step.command === 'hermes plugins enable open-artifacts'));

    // Linked as the guide says: the plugin the list finds is the prepared folder, current and managed.
    fs.mkdirSync(path.join(home, '.hermes', 'plugins'), { recursive: true });
    fs.symlinkSync(folder, path.join(home, '.hermes', 'plugins', 'open-artifacts'), 'dir');
    const linked = appOf((await agents(['list', '--json'])).json, 'hermes');
    assert.equal(linked.plugin.state, 'current');
    assert.equal(linked.plugin.source, 'managed');
    assert.equal(linked.plugin.version, version);
    assert.deepEqual(linked.actions, ['guide']);
    const doctor = await run(CLI, ['doctor', '--harness', 'hermes', '--json'], { cwd: root, env, timeout: 120000 });
    const finding = (doctor.json.findings ?? doctor.json.checks ?? []).find(f => f.id === 'harness-plugin');
    assert.equal(finding?.status, 'ok', doctor.stdout.slice(0, 600) + doctor.stderr);
    assert.match(finding.message, new RegExp(`Open Artifacts plugin ${version.replace(/\./g, '\\.')}`));
  });

  it('(i) finds the apps set up by hand from their files, then installs them with their command lines', T, async () => {
    // Pi: settings.json names the package, its npm folder has the version.
    writeJson(path.join(home, '.pi', 'agent', 'settings.json'), { packages: ['npm:pi-open-artifacts'] });
    writeJson(path.join(home, '.pi', 'agent', 'npm', 'node_modules', 'pi-open-artifacts', 'package.json'), { name: 'pi-open-artifacts', version });
    // OMP: the layout is inferred (dependencies of ~/.omp/plugins/package.json); one that is behind.
    writeJson(path.join(home, '.omp', 'plugins', 'package.json'), { dependencies: { 'omp-open-artifacts': '^0.1.0' } });
    writeJson(path.join(home, '.omp', 'plugins', 'node_modules', 'omp-open-artifacts', 'package.json'), { name: 'omp-open-artifacts', version: '0.1.0' });
    // Devin and ZCode: only the app's folder.
    fs.mkdirSync(path.join(home, '.config', 'devin'), { recursive: true });
    fs.mkdirSync(path.join(home, '.zcode'), { recursive: true });
    // Orca: its lock file (macOS).
    const orca = path.join(home, 'Library', 'Application Support', 'orca', 'plugins');
    writeJson(path.join(orca, 'plugins.lock.json'), { version: 1, plugins: { 'someone.open-artifact': { version: '0.20.0', source: { kind: 'git', url: 'https://github.com/someone/open-artifact-orca', ref: 'v0.20.0' } } } });
    fs.mkdirSync(path.join(orca, 'someone.open-artifact', 'abc'), { recursive: true });
    fs.writeFileSync(path.join(orca, 'someone.open-artifact', 'current'), 'abc');
    writeJson(path.join(orca, 'someone.open-artifact', 'abc', 'orca-plugin.json'), { id: 'open-artifact', version: '0.20.0' });

    const report = (await agents(['list', '--json'])).json;
    const pi = appOf(report, 'pi');
    assert.deepEqual([pi.app.by, pi.plugin.state, pi.plugin.version, pi.plugin.source], ['config', 'current', version, 'npm']);
    const omp = appOf(report, 'omp');
    assert.deepEqual([omp.plugin.state, omp.plugin.version], ['outdated', '0.1.0']);
    for (const id of ['devin', 'zcode']) {
      const app = appOf(report, id);
      assert.equal(app.app.found, true, id);
      assert.equal(app.plugin.state, 'absent', id);
      assert.ok(app.notes.some(n => n.code === 'detection-unknown'), id);
    }
    assert.deepEqual(appOf(report, 'devin').actions, ['guide', 'prepare'], 'no devin command line: only the steps by hand');
    assert.ok(appOf(report, 'devin').notes.some(n => n.code === 'cli-not-found'));
    const found = appOf(report, 'orca');
    if (process.platform === 'darwin') {
      assert.deepEqual([found.app.by, found.plugin.state, found.plugin.version, found.plugin.source], ['config', 'legacy', '0.20.0', 'git']);
      assert.deepEqual(found.actions, ['guide']);
      const guide = (await agents(['guide', 'orca', '--json'])).json;
      assert.equal(guide.steps.at(-1).command, 'orca plugin uninstall someone.open-artifact');
    } else {
      assert.equal(found.app.found, false, 'Orca is only looked for on macOS');
    }
    // update --all leaves an app without its command line alone (OMP is behind).
    const batch = await agents(['update', '--all', '--json']);
    assert.equal(batch.code, 0, batch.stdout + batch.stderr);
    assert.deepEqual(batch.json.results, []);
    assert.deepEqual(callLines(), []);

    // Their command lines: fakes on PATH, and on macOS fake .app folders with theirs inside.
    const bin = path.join(root, 'bin-by-hand');
    const script = (file, app) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE)} ${app} "$@"\n`);
      fs.chmodSync(file, 0o755);
    };
    for (const app of ['hermes', 'pi', 'omp', 'devin']) script(path.join(bin, app), app);
    const apps = path.join(root, 'Applications');
    script(path.join(apps, 'Orca.app', 'Contents', 'Resources', 'bin', 'orca'), 'orca');
    script(path.join(apps, 'DeepSeek Harness.app', 'Contents', 'Resources', 'runtime', 'cli', 'bin', 'dsh'), 'dsh');
    const withApps = { PATH: [bin, env.PATH].join(path.delimiter), OPEN_ARTIFACTS_AGENTS_APP_DIRS: apps };
    const act = async (...args) => {
      const result = await agents([...args, '--json'], withApps);
      assert.ok(result.json, result.stdout + result.stderr);
      return result;
    };

    const listed = (await act('list')).json;
    assert.deepEqual(appOf(listed, 'omp').actions, ['update', 'uninstall', 'repair', 'guide'], 'the main action is the engine’s');
    assert.deepEqual(appOf(listed, 'devin').actions, ['install', 'guide', 'prepare']);
    assert.equal(appOf(listed, 'zcode').method, 'guide', 'ZCode stays by hand');
    const updated = await act('update', '--all');
    assert.equal(updated.code, 0, updated.stdout + updated.stderr);
    assert.deepEqual(updated.json.results.map(r => [r.app.id, r.ok, r.app.plugin.version]), [['omp', true, version]]);
    assert.deepEqual(callLines(), [`omp plugin install omp-open-artifacts@${version}`]);

    // Hermes (linked by hand in (h)): uninstall, then install.
    clearCalls();
    const link = path.join(home, '.hermes', 'plugins', 'open-artifacts');
    const removed = await act('uninstall', 'hermes');
    assert.equal(removed.code, 0, removed.stdout + removed.stderr);
    assert.deepEqual(callLines(), ['hermes plugins disable open-artifacts']);
    assert.throws(() => fs.lstatSync(link), /ENOENT/);
    assert.equal(fs.existsSync(path.join(market(), 'hermes')), false);
    clearCalls();
    const hermes = await act('install', 'hermes');
    assert.equal(hermes.code, 0, hermes.stdout + hermes.stderr);
    assert.deepEqual(hermes.json.steps.map(step => step.label), ['step-assemble', 'step-link-plugin', 'step-write-skill', 'step-plugin-enable', 'step-plugin-config']);
    assert.deepEqual(callLines(), ['hermes plugins enable open-artifacts', 'hermes config set plugins.entries.open-artifacts.allow_gateway_injection true'], 'node is the real one');
    assert.equal(fs.realpathSync(link), fs.realpathSync(path.join(market(), 'hermes')));
    const skill = fs.readFileSync(path.join(home, '.hermes', 'skills', 'open-artifacts', 'SKILL.md'), 'utf8');
    assert.match(skill, new RegExp(`^generated-by: open-artifacts ${version.replace(/\./g, '\\.')}$`, 'm'));
    assert.deepEqual([hermes.json.app.plugin.state, hermes.json.app.plugin.source], ['current', 'managed']);
    assert.deepEqual(hermes.json.next.map(next => next.code), ['hermes-restart', 'hermes-grant-model']);
    assert.match(fs.readFileSync(path.join(home, '.hermes', 'config.yaml'), 'utf8'), /- open-artifacts/);

    // Pi: pinned to the built version.
    clearCalls();
    assert.equal((await act('uninstall', 'pi')).code, 0);
    const pi2 = await act('install', 'pi');
    assert.equal(pi2.code, 0, pi2.stdout + pi2.stderr);
    assert.deepEqual(callLines(), ['pi remove npm:pi-open-artifacts', `pi install npm:pi-open-artifacts@${version}`]);
    assert.equal(pi2.json.app.plugin.state, 'current');

    // Devin: signed out, refused and nothing kept; signed in, installed and shown from the ledger.
    clearCalls();
    const out = await act('install', 'devin');
    assert.equal(out.code, 1);
    assert.equal(out.json.error.code, 'sign_in_first');
    assert.equal(fs.existsSync(path.join(market(), 'devin')), false);
    fs.writeFileSync(path.join(home, '.config', 'devin', 'fake-signed-in'), '');
    const devin = await act('install', 'devin');
    assert.equal(devin.code, 0, devin.stdout + devin.stderr);
    assert.deepEqual(callLines().at(-1), `devin plugins install --local -y ${path.join(market(), 'devin')}`);
    assert.equal(appOf((await act('list')).json, 'devin').plugin.state, 'current');
    assert.equal(readJson(path.join(market(), 'installs.json')).apps.devin.method, 'cli');

    if (process.platform === 'darwin') {
      // Orca: only while it runs, and the fingerprint it asks for is the person's to give.
      clearCalls();
      const closed = await act('migrate', 'orca');
      assert.equal(closed.json.error.code, 'app_not_running');
      writeJson(path.join(home, 'Library', 'Application Support', 'orca', 'orca-runtime.json'), { pid: 1 });
      const asked = await act('migrate', 'orca');
      assert.equal(asked.code, 1);
      assert.equal(asked.json.error.code, 'needs_approval');
      const fingerprint = /--approve (\S+?)\.$/.exec(asked.json.error.message)[1];
      assert.equal(appOf((await act('list')).json, 'orca').plugin.state, 'legacy', 'nothing changed before the approval');
      const migrated = await act('migrate', 'orca', '--approve', fingerprint);
      assert.equal(migrated.code, 0, migrated.stdout + migrated.stderr);
      assert.deepEqual(callLines().slice(-2), [`orca plugin install openartifactsai/open-artifacts-orca@v${version} --json --approve ${fingerprint}`, 'orca plugin uninstall someone.open-artifact --json']);
      assert.deepEqual([migrated.json.app.plugin.state, migrated.json.app.plugin.legacy], ['current', null]);

      // DeepSeek Harness: its own command line, in the desktop profile it made, whether the app is open or not.
      clearCalls();
      writeJson(path.join(home, '.dsh', 'profiles', 'desktop', 'package.json'), { name: 'dsh-profile-desktop', private: true });
      const dsh = await act('install', 'dsh');
      assert.equal(dsh.code, 0, dsh.stdout + dsh.stderr);
      assert.deepEqual(callLines(), [`dsh plugin --profile desktop add dsh-open-artifacts@${version}`]);
      assert.equal(dsh.json.app.plugin.state, 'current');
      assert.deepEqual(dsh.json.next.map(n => n.code), ['dsh-restart']);
    }

    // npm's dsh on PATH, without the app: the web profile, made on its first add (a pnpm on PATH, which it needs).
    clearCalls();
    const cliBin = path.join(root, 'bin-dsh-cli');
    script(path.join(cliBin, 'dsh'), 'dsh-cli');
    script(path.join(cliBin, 'pnpm'), 'pnpm');
    const dshHome = path.join(root, 'dsh-cli-home');
    const cliOnly = await agents(['install', 'dsh', '--json'], { PATH: [cliBin, env.PATH].join(path.delimiter), OPEN_ARTIFACTS_AGENTS_APP_DIRS: path.join(root, 'no-apps'), DSH_HOME: dshHome });
    assert.equal(cliOnly.code, 0, cliOnly.stdout + cliOnly.stderr);
    assert.deepEqual(callLines(), [`dsh-cli plugin --profile web add dsh-open-artifacts@${version}`]);
    assert.equal(cliOnly.json.app.plugin.path, path.join(dshHome, 'profiles', 'web', 'node_modules', 'dsh-open-artifacts'));
    assert.deepEqual(cliOnly.json.next, [{ code: 'dsh-profile-restart', args: { profile: 'web' } }]);
  });
});
