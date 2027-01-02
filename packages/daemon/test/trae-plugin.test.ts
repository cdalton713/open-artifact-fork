/**
 * The Trae plugin (`plugins/trae`): its manifest (`.trae-plugin/plugin.json`) carries this build's version and names the
 * skills folder and the MCP file by path (Trae lists no plugin whose servers are written in the manifest); the MCP file
 * is the `trae` profile's server, started in the plugin's folder (`--no-workspace`: `${workspaceFolder}` in its arguments
 * keeps Trae from starting it in a window with no folder open). The plugin has no hooks (Trae drops the field): both
 * READMEs give the ones `agents install trae` writes. Then, run as Trae runs them: `open-artifacts hook … --harness trae`
 * with Trae's input, answered in the `claude-code` dialect; and the bridge, whose calls name their chat in
 * `_meta.chatSessionId`, and whose folder is the one that chat's hooks named.
 */

import { TEST_HOME, tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { after, before, test } from 'node:test';
import { artifactIdOf, type ToolCallResult } from '@openartifactsai/protocol';
import pkg from '../package.json' with { type: 'json' };
import { agentSessionOf } from '../src/agent-session.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { harnessProfile } from '../src/harness-profiles.ts';
import { sessionKeyOf } from '../src/store.ts';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const BIN = fileURLToPath(new URL('../src/bin/open-artifacts.ts', import.meta.url));
const PLUGIN = join(REPO, 'plugins', 'trae');
const LAUNCHER = './skills/open-artifacts/scripts/open-artifacts.mjs';
const json = (file: string): Record<string, any> => JSON.parse(readFileSync(join(PLUGIN, file), 'utf8')) as Record<string, any>;

let daemon: Daemon;
before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
});
after(() => daemon.close());

test('the manifest has the version of this build and names the skills and the MCP file by path', () => {
  const manifest = json('.trae-plugin/plugin.json');
  assert.equal(manifest.name, 'open-artifacts');
  assert.equal(manifest.version, (pkg as { version: string }).version, 'one version for the plugin and the runtime it carries');
  assert.equal(manifest.skills, './skills/');
  assert.equal(manifest.mcpServers, './.mcp.json', 'a path: Trae does not list a plugin whose servers are in the manifest');
  assert.equal(manifest.hooks, undefined, 'Trae takes no hooks from a plugin');
  assert.deepEqual([...readFileSync(join(PLUGIN, manifest.interface.logo)).subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'a PNG');
  for (const texts of Object.values(manifest.i18n as Record<string, Record<string, string>>)) assert.deepEqual(Object.keys(texts), ['en', 'zh-cn', 'ja']);
  // The build adds the skill.
  assert.equal(existsSync(join(PLUGIN, 'skills')), false);
});

test('the MCP server is the profile’s: the launcher in the plugin’s folder, which is no workspace', async () => {
  const { mcpServers } = json('.mcp.json');
  assert.deepEqual(Object.keys(mcpServers), ['open-artifacts']);
  assert.deepEqual(mcpServers['open-artifacts'], { command: 'node', args: [LAUNCHER, 'mcp', '--harness', 'trae', '--no-workspace'] });
  assert.ok(!JSON.stringify(mcpServers).includes('${'), 'a variable Trae cannot fill in stops the server');
  const profile = harnessProfile('trae');
  assert.deepEqual({ command: profile.mcp?.command, args: profile.mcp?.args }, mcpServers['open-artifacts']);
  assert.deepEqual([profile.title, profile.agentName, profile.entry, profile.plugin], ['Trae', 'Trae', 'mcp', 'open-artifacts']);
  assert.equal(profile.hookDialect, 'claude-code');
  assert.deepEqual(profile.wake, ['inbox']);
  assert.equal(profile.wakesIdle, false, 'nothing starts a turn in an idle chat');
  assert.equal(profile.policy?.artifacts, 'workspace');
  const { AGENT_PLUGIN_WRAPPERS, skillPathOf } = (await import(pathToFileURL(join(REPO, 'scripts', 'plugin-wrappers.mjs')).href)) as { AGENT_PLUGIN_WRAPPERS: string[]; skillPathOf: (name: string) => string };
  assert.ok(AGENT_PLUGIN_WRAPPERS.includes('trae'), 'the skill carries it for `agents install trae`');
  assert.equal(skillPathOf('trae'), 'skills/open-artifacts');
});

test('both READMEs give the hooks `agents install trae` writes, for a copy by hand', () => {
  const command = (event: string): string => `node "$HOME/.trae/plugins/local/open-artifacts/current/skills/open-artifacts/scripts/open-artifacts.mjs" hook ${event} --harness trae`;
  const entry = (event: string, more = {}): unknown => ({ ...more, hooks: [{ type: 'command', command: command(event), timeout: 30 }] });
  const expected = { version: 1, hooks: { SessionStart: [entry('SessionStart')], UserPromptSubmit: [entry('UserPromptSubmit')], Stop: [entry('Stop', { loop_limit: 10 })] } };
  for (const file of ['README.md', 'README.zh-CN.md']) {
    const block = [...readFileSync(join(PLUGIN, file), 'utf8').matchAll(/```json\r?\n([\s\S]*?)```/g)].map((match) => match[1]!).find((text) => text.includes('SessionStart'));
    assert.ok(block, file);
    assert.deepEqual(JSON.parse(block), expected, file);
  }
});

test('a command Trae’s agent runs is the trae harness’s, with its chat', () => {
  assert.deepEqual(agentSessionOf({ TRAE_CHAT_SESSION_ID: 't-1', TRAE_PROJECT_ID: 'p-1' }, [resolve(import.meta.dirname, '..', 'harnesses')]), { harness: 'trae', variable: 'TRAE_CHAT_SESSION_ID', session: 't-1' });
});

/** Runs `open-artifacts hook <event> --harness trae` as Trae does: in the workspace's root, its input on stdin. */
function hook(event: string, session: string, project: string, extra: Record<string, unknown> = {}): Promise<{ code: number | null; stdout: string }> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [BIN, 'hook', event, '--harness', 'trae'], { cwd: project, env: { ...process.env, OPEN_ARTIFACTS_HOME: TEST_HOME, TRAE_PROJECT_DIR: project }, stdio: ['pipe', 'pipe', 'inherit'] });
    let stdout = '';
    child.stdout!.on('data', (chunk) => (stdout += chunk));
    child.on('error', fail);
    child.on('close', (code) => done({ code, stdout }));
    child.stdin!.end(JSON.stringify({ hook_event_name: event, session_id: session, cwd: project, workspace_roots: [project], ...extra }));
  });
}

test('hook --harness trae: the chat and its folder from the input, context, and a Stop that goes on', async () => {
  const project = tempDir('open-artifacts-trae-ws-');
  const key = sessionKeyOf({ harness: 'trae', session: 't-hooks', workspace: project })!;
  daemon.inbox.append(key, { kind: 'wake', text: 'Rename the board' });
  const started = await hook('SessionStart', 't-hooks', project);
  assert.equal(started.code, 0);
  assert.deepEqual(JSON.parse(started.stdout), { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'Rename the board' } });
  assert.equal(daemon.harnesses.workspaceOf({ harness: 'trae', session: 't-hooks', workspace: null }), project);

  daemon.inbox.append(key, { kind: 'wake', text: 'Add a title' });
  const prompted = await hook('UserPromptSubmit', 't-hooks', project, { prompt: 'go on' });
  assert.deepEqual(JSON.parse(prompted.stdout), { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'Add a title' } });

  daemon.inbox.append(key, { kind: 'wake', text: 'Move the card' });
  const stopped = await hook('Stop', 't-hooks', project, { stop_hook_active: false, loop_count: 0, last_assistant_message: 'Done.' });
  assert.deepEqual(JSON.parse(stopped.stdout), { decision: 'block', reason: 'Move the card' });
  const done = await hook('Stop', 't-hooks', project, { stop_hook_active: true, loop_count: 1, last_assistant_message: 'Moved it.' });
  assert.deepEqual([done.code, done.stdout], [0, ''], 'nothing waits: the turn ends');
});

/** The stdio MCP bridge as Trae starts it: in the plugin's folder, which the launcher names. */
function bridge(plugin: string) {
  const child = spawn(process.execPath, [BIN, 'mcp', '--harness', 'trae', '--no-workspace'], { cwd: plugin, env: { ...process.env, OPEN_ARTIFACTS_HOME: TEST_HOME, OPEN_ARTIFACTS_PLUGIN_DIR: plugin }, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout! });
  const pending = new Map<number, (msg: Record<string, any>) => void>();
  lines.on('line', (line) => {
    try {
      const msg = JSON.parse(line) as Record<string, any>;
      if (typeof msg.id === 'number') pending.get(msg.id)?.(msg);
    } catch {
      /* not an answer */
    }
  });
  let id = 0;
  const call = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<Record<string, any>>((done, fail) => {
      const mine = ++id;
      const timer = setTimeout(() => fail(new Error(`no answer to ${method}`)), 10000);
      pending.set(mine, (msg) => {
        clearTimeout(timer);
        pending.delete(mine);
        done(msg);
      });
      child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id: mine, method, params })}\n`);
    });
  /** Makes a design artifact in chat `chat`; the artifact as the daemon keeps it. */
  const publish = async (title: string, chat: string) => {
    const answer = await call('tools/call', {
      name: 'Artifact',
      arguments: { action: 'publish', type_url: 'open-artifacts://type/design', title, open: 'never' },
      _meta: { chatSessionId: chat, messageId: 'm-1', planItemId: 'p-1', callId: 'c-1' },
    });
    assert.equal(answer.result?.isError, false, JSON.stringify(answer));
    const made = JSON.parse(answer.result.content[0].text as string) as ToolCallResult;
    return daemon.store.require(artifactIdOf(String(made.url))!);
  };
  const close = () => {
    lines.close();
    child.kill();
  };
  return { call, publish, close };
}

test('mcp: each call is its chat’s, in the folder that chat’s hooks named, for every chat of the window', async () => {
  const plugin = tempDir('open-artifacts-trae-plugin-');
  const folders = { 't-a': tempDir('open-artifacts-trae-a-'), 't-b': tempDir('open-artifacts-trae-b-') };
  for (const [chat, folder] of Object.entries(folders)) assert.equal((await hook('SessionStart', chat, folder)).code, 0);
  const mcp = bridge(plugin);
  try {
    assert.ok((await mcp.call('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'Trae', version: '3.6.38' } })).result);
    for (const [chat, folder] of Object.entries(folders)) {
      const made = await mcp.publish(`Made in ${chat}`, chat);
      assert.deepEqual(made.owner, { harness: 'trae', session: chat, workspace: folder });
      assert.ok(made.root.startsWith(join(folder, 'artifacts')), made.root);
    }
    // A chat no hook ran for (a copy by hand without the hooks): still its own, and never in the plugin's folder.
    const made = await mcp.publish('Made with no hooks', 't-none');
    assert.deepEqual(made.owner, { harness: 'trae', session: 't-none', workspace: null });
    assert.ok(made.root.startsWith(join(process.env.OPEN_ARTIFACTS_HOME_WORKSPACE!, 'artifacts')), made.root);
  } finally {
    mcp.close();
  }
});
