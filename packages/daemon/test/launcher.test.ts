/**
 * The skill's launcher (skills/open-artifacts/scripts/open-artifacts.mjs): who it says is calling. It runs here with a
 * stand-in vendored daemon that prints the variables the launcher hands it.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { after, test } from 'node:test';

const launcher = resolve(import.meta.dirname, '..', '..', '..', 'skills', 'open-artifacts', 'scripts', 'open-artifacts.mjs');
/** A stand-in vendored daemon: prints what the launcher handed it. */
const STUB =
  'process.stdout.write(JSON.stringify({ harness: process.env.OPEN_ARTIFACTS_HARNESS ?? null, session: process.env.OPEN_ARTIFACTS_SESSION ?? null, plugin: process.env.OPEN_ARTIFACTS_PLUGIN_DIR ?? null }));\n';
const skill = mkdtempSync(join(tmpdir(), 'oa-launcher-'));
mkdirSync(join(skill, 'scripts'));
mkdirSync(join(skill, 'vendor'));
copyFileSync(launcher, join(skill, 'scripts', 'open-artifacts.mjs'));
writeFileSync(
  join(skill, 'vendor', 'open-artifacts.mjs'),
  STUB,
);
// The same launcher where a plugin carries it: `<plugin>/skills/open-artifacts`.
const plugin = realpathSync(mkdtempSync(join(tmpdir(), 'oa-plugin-')));
const pluginSkill = join(plugin, 'skills', 'open-artifacts');
mkdirSync(join(pluginSkill, 'scripts'), { recursive: true });
mkdirSync(join(pluginSkill, 'vendor'));
copyFileSync(launcher, join(pluginSkill, 'scripts', 'open-artifacts.mjs'));
writeFileSync(join(pluginSkill, 'vendor', 'open-artifacts.mjs'), STUB);
writeFileSync(join(plugin, 'plugin.json'), '{}');
// And where WorkBuddy's plugin carries it: at the plugin's root, beside `.codebuddy-plugin/` and `.mcp.json`.
const rootPlugin = realpathSync(mkdtempSync(join(tmpdir(), 'oa-root-plugin-')));
mkdirSync(join(rootPlugin, 'scripts'));
mkdirSync(join(rootPlugin, 'vendor'));
mkdirSync(join(rootPlugin, '.codebuddy-plugin'));
copyFileSync(launcher, join(rootPlugin, 'scripts', 'open-artifacts.mjs'));
writeFileSync(join(rootPlugin, 'vendor', 'open-artifacts.mjs'), STUB);
writeFileSync(join(rootPlugin, '.codebuddy-plugin', 'plugin.json'), '{}');
// And where Kimi Work's carries it: at the plugin's root too, beside `kimi.plugin.json` (its only manifest).
const kimiPlugin = realpathSync(mkdtempSync(join(tmpdir(), 'oa-kimi-plugin-')));
mkdirSync(join(kimiPlugin, 'scripts'));
mkdirSync(join(kimiPlugin, 'vendor'));
copyFileSync(launcher, join(kimiPlugin, 'scripts', 'open-artifacts.mjs'));
writeFileSync(join(kimiPlugin, 'vendor', 'open-artifacts.mjs'), STUB);
writeFileSync(join(kimiPlugin, 'kimi.plugin.json'), '{}');
// A whole skill copy in a skills folder (`~/.agents/skills/open-artifacts`), whose folders hold no plugin files.
const agents = realpathSync(mkdtempSync(join(tmpdir(), 'oa-agents-')));
const standalone = join(agents, 'skills', 'open-artifacts');
mkdirSync(join(standalone, 'scripts'), { recursive: true });
mkdirSync(join(standalone, 'vendor'));
copyFileSync(launcher, join(standalone, 'scripts', 'open-artifacts.mjs'));
writeFileSync(join(standalone, 'vendor', 'open-artifacts.mjs'), STUB);
// Each carries the shipped harness profiles, as a built skill does (vendor/harnesses).
const shipped = resolve(import.meta.dirname, '..', 'harnesses');
for (const dir of [skill, pluginSkill, rootPlugin, kimiPlugin, standalone]) cpSync(shipped, join(dir, 'vendor', 'harnesses'), { recursive: true });
// The Open Artifacts home the launcher reads the person's profiles from: never the real one.
const home = mkdtempSync(join(tmpdir(), 'oa-launcher-home-'));
after(() => {
  rmSync(skill, { recursive: true, force: true });
  rmSync(plugin, { recursive: true, force: true });
  rmSync(rootPlugin, { recursive: true, force: true });
  rmSync(kimiPlugin, { recursive: true, force: true });
  rmSync(agents, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

/** The launcher's caller for `args`, with only `vars` (and PATH) in its environment. */
function caller(args: string[], vars: Record<string, string>): { harness: string | null; session: string | null } {
  const { harness, session } = run(skill, args, vars);
  return { harness, session };
}

/** What the launcher in `dir` hands the daemon. */
function run(dir: string, args: string[], vars: Record<string, string> = {}): { harness: string | null; session: string | null; plugin: string | null } {
  const out = execFileSync(process.execPath, [join(dir, 'scripts', 'open-artifacts.mjs'), ...args], {
    env: { PATH: process.env.PATH ?? '', OPEN_ARTIFACTS_HOME: home, ...vars },
    encoding: 'utf8',
  });
  return JSON.parse(out) as { harness: string | null; session: string | null; plugin: string | null };
}

const claudeCode = { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'claude-session' };
const codex = { CODEX_THREAD_ID: 'codex-thread' };
const antigravity = { ANTIGRAVITY_AGENT: '1', ANTIGRAVITY_CONVERSATION_ID: 'ag-conv-1' };

test('launcher: a plugin naming its harness never takes another agent app’s session', () => {
  // An app started from inside a Claude Code, Codex or Antigravity session holds that session's variables.
  for (const harness of ['cursor', 'copilot', 'chatgpt']) {
    for (const leaked of [claudeCode, codex, antigravity, { ...claudeCode, ...codex, ...antigravity }]) {
      assert.deepEqual(caller(['mcp', '--harness', harness], leaked), { harness, session: null }, `${harness} with ${Object.keys(leaked)}`);
      assert.deepEqual(caller(['hook', 'Stop', '--harness', harness], leaked), { harness, session: null });
    }
  }
  for (const leaked of [claudeCode, codex, { ...claudeCode, ...codex }]) {
    assert.deepEqual(caller(['mcp', '--harness', 'antigravity'], leaked), { harness: 'antigravity', session: null });
    assert.deepEqual(caller(['hook', 'Stop', '--harness', 'antigravity'], leaked), { harness: 'antigravity', session: null });
  }
  assert.deepEqual(caller(['mcp', '--harness', 'antigravity'], { ...claudeCode, ...antigravity }), { harness: 'antigravity', session: 'ag-conv-1' });
  assert.deepEqual(caller(['mcp', '--harness', 'codex'], { ...claudeCode, ...antigravity }), { harness: 'codex', session: null });
  assert.deepEqual(caller(['mcp', '--harness', 'codex'], { ...claudeCode, ...codex, ...antigravity }), { harness: 'codex', session: 'codex-thread' });
  assert.deepEqual(caller(['mcp', '--harness', 'claude-code'], { ...codex, ...antigravity }), { harness: 'claude-code', session: null });
  assert.deepEqual(caller(['mcp', '--harness', 'claude-code'], { ...claudeCode, ...codex, ...antigravity }), { harness: 'claude-code', session: 'claude-session' });
});

test('launcher: without --harness it goes by the variables', () => {
  assert.deepEqual(caller(['artifact', '{}'], claudeCode), { harness: 'claude-code', session: 'claude-session' });
  assert.deepEqual(caller(['artifact', '{}'], codex), { harness: 'codex', session: 'codex-thread' });
  assert.deepEqual(caller(['artifact', '{}'], antigravity), { harness: 'antigravity', session: 'ag-conv-1' });
  assert.deepEqual(caller(['artifact', '{}'], { ANTIGRAVITY_CONVERSATION_ID: 'ag-only' }), { harness: 'antigravity', session: 'ag-only' });
  assert.deepEqual(caller(['artifact', '{}'], { ANTIGRAVITY_AGENT: '1' }), { harness: 'antigravity', session: null });
  // Kimi Work's shell commands carry the session they run in (its hooks' `session_id`).
  assert.deepEqual(caller(['artifact', '{}'], { KIMI_CODE_SESSION_ID: 'kimi-session', KIMI_CODE_WORKSPACE_ID: 'w-1' }), { harness: 'kimi', session: 'kimi-session' });
  // And Trae's (its MCP calls name the same chat, `chatSessionId`).
  assert.deepEqual(caller(['artifact', '{}'], { TRAE_CHAT_SESSION_ID: 'trae-chat', TRAE_PROJECT_ID: 'p-1' }), { harness: 'trae', session: 'trae-chat' });
  assert.deepEqual(caller(['artifact', '{}'], {}), { harness: null, session: null });
  // Variables the person set win over both.
  assert.deepEqual(caller(['mcp', '--harness', 'cursor'], { ...claudeCode, ...antigravity, OPEN_ARTIFACTS_HARNESS: 'x', OPEN_ARTIFACTS_SESSION: 's' }), {
    harness: 'x',
    session: 's',
  });
});

test('launcher: Orca\u2019s pane key is no agent marker; the orca MCP server leaves it to the command (--session-env)', () => {
  const orca = { ORCA_PANE_KEY: 'pane-1' };
  assert.deepEqual(caller(['artifact', '{}'], orca), { harness: null, session: null }, 'a person\u2019s own command in an Orca terminal');
  assert.deepEqual(caller(['mcp', '--harness', 'orca', '--session-env', 'ORCA_PANE_KEY'], { ...orca, ...claudeCode, ...codex }), { harness: 'orca', session: null });
});

test('launcher: the app and its session variable before the command (Grok Bot’s skill)', () => {
  const flags = ['--harness', 'grok-bot', '--session-env', 'CURSOR_CONVERSATION_ID'];
  const bot = { CURSOR_CONVERSATION_ID: 'chat-1' };
  assert.deepEqual(caller([...flags, 'artifact', '{}'], bot), { harness: 'grok-bot', session: 'chat-1' });
  assert.deepEqual(caller([...flags, 'artifact', '{}'], { ...bot, ...claudeCode, ...codex }), { harness: 'grok-bot', session: 'chat-1' }, 'never another app’s session');
  assert.deepEqual(caller([...flags, 'artifact', '{}'], {}), { harness: 'grok-bot', session: null });
  // Told by its own variable where a command leaves the flags out; Cursor sets the session variable too, and is not it.
  assert.deepEqual(caller(['artifact', '{}'], { SAND_LOCAL_EXEC_GENERATION: '1', ...bot }), { harness: 'grok-bot', session: null });
  assert.deepEqual(caller(['artifact', '{}'], bot), { harness: null, session: null });
});

test('launcher: `open` works after them too', () => {
  const out = execFileSync(process.execPath, [join(skill, 'scripts', 'open-artifacts.mjs'), '--harness', 'grok-bot', '--session-env', 'CURSOR_CONVERSATION_ID', 'open', 'art_1'], {
    env: { PATH: process.env.PATH ?? '', OPEN_ARTIFACTS_HOME: home, CURSOR_CONVERSATION_ID: 'chat-1' },
    encoding: 'utf8',
  });
  assert.deepEqual(JSON.parse(out), { harness: 'grok-bot', session: 'chat-1', plugin: null });
});

test('launcher: `open --browser` opens nothing where OPEN_ARTIFACTS_BROWSER turns opening off, and says so', async () => {
  // A daemon that shows the page nowhere itself, and stand-ins for the system's opener that write down what they open.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oa-launcher-open-')));
  after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ['scripts', 'vendor', 'bin']) mkdirSync(join(dir, name));
  copyFileSync(launcher, join(dir, 'scripts', 'open-artifacts.mjs'));
  const view = 'http://127.0.0.1:4800/a/art_1';
  const next = 'Give the person this link to open it in a browser.';
  writeFileSync(join(dir, 'vendor', 'open-artifacts.mjs'), `process.stdout.write(${JSON.stringify(JSON.stringify({ opened: false, view_url: view, next }))});\n`);
  const log = join(dir, 'opened.log');
  for (const name of ['open', 'xdg-open']) writeFileSync(join(dir, 'bin', name), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\n`, { mode: 0o755 });
  const open = (vars: Record<string, string>, ...flags: string[]) =>
    JSON.parse(
      execFileSync(process.execPath, [join(dir, 'scripts', 'open-artifacts.mjs'), 'open', 'art_1', ...flags], {
        env: { PATH: [join(dir, 'bin'), process.env.PATH ?? ''].join(delimiter), OPEN_ARTIFACTS_HOME: home, DISPLAY: ':0', ...vars },
        encoding: 'utf8',
      }),
    );
  const shut = { opened: false, view_url: view, next };
  for (const value of ['none', 'off', '0', 'False', ' none ']) assert.deepEqual(open({ OPEN_ARTIFACTS_BROWSER: value }, '--browser'), shut, value);
  // Not on Windows from here: `start` is part of cmd, so nothing can stand in for it.
  if (process.platform === 'win32') return;
  if (process.platform !== 'darwin') assert.deepEqual(open({ DISPLAY: '' }, '--browser'), shut, 'no screen');
  assert.deepEqual(open({}), shut, 'not asked to');
  // Last, so its line would come after any the calls above had written.
  assert.deepEqual(open({}, '--browser'), { opened: true, view_url: view, opened_in: 'system browser' });
  for (let i = 0; i < 100 && !existsSync(log); i++) await new Promise((done) => setTimeout(done, 50));
  assert.equal(readFileSync(log, 'utf8'), `${view}\n`);
});

test('launcher: names the plugin it came in, whose folder is never the workspace', () => {
  assert.equal(run(pluginSkill, ['mcp', '--harness', 'codex']).plugin, plugin);
  assert.equal(run(rootPlugin, ['mcp', '--harness', 'workbuddy']).plugin, rootPlugin, 'the skill at the plugin\'s root (WorkBuddy)');
  assert.equal(run(kimiPlugin, ['hook', 'Stop', '--harness', 'kimi']).plugin, kimiPlugin, 'and Kimi Work\'s, known by kimi.plugin.json');
  assert.equal(run(skill, ['mcp', '--harness', 'codex']).plugin, null, 'a skill folder on its own is no plugin');
  assert.equal(run(standalone, ['mcp', '--harness', 'codex']).plugin, null, 'nor a skill copy in a skills folder');
});

test('launcher: a harness of the person\'s own is told by the markers its profile names', () => {
  mkdirSync(join(home, 'harnesses'), { recursive: true });
  writeFileSync(join(home, 'harnesses', 'myagent.json'), JSON.stringify({ name: 'myagent', markers: ['MYAGENT'], sessionEnv: 'MYAGENT_SESSION', source: 'user' }));
  // An adapter-reported profile of a shipped harness adds a marker and never takes one away.
  writeFileSync(join(home, 'harnesses', 'codex.json'), JSON.stringify({ name: 'codex', source: 'adapter', markers: ['CODEX_EXTRA'] }));
  try {
    assert.deepEqual(caller(['artifact', '{}'], { MYAGENT: '1', MYAGENT_SESSION: 'm-1' }), { harness: 'myagent', session: 'm-1' });
    assert.deepEqual(caller(['artifact', '{}'], { MYAGENT_SESSION: 'm-2' }), { harness: 'myagent', session: 'm-2' });
    assert.deepEqual(caller(['mcp', '--harness', 'myagent'], { ...claudeCode, MYAGENT_SESSION: 'm-3' }), { harness: 'myagent', session: 'm-3' });
    assert.deepEqual(caller(['artifact', '{}'], codex), { harness: 'codex', session: 'codex-thread' });
    assert.deepEqual(caller(['artifact', '{}'], { CODEX_EXTRA: '1' }), { harness: 'codex', session: null });
  } finally {
    rmSync(join(home, 'harnesses'), { recursive: true, force: true });
  }
});
