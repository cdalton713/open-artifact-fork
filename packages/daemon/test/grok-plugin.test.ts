/**
 * The Grok Build plugin (`plugins/grok`): its manifest, MCP server and hooks agree with the `grok` harness profile,
 * and `open-artifacts hook … --harness grok` reads Grok's hook input and answers in the shape Grok reads: messages as
 * PostToolUse context or as a Stop that blocks, never from SessionStart (Grok shows the model nothing it prints).
 */

import { TEST_HOME, tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { harnessProfile } from '../src/harness-profiles.ts';
import { sessionKeyOf } from '../src/store.ts';

const BIN = fileURLToPath(new URL('../src/bin/open-artifacts.ts', import.meta.url));
const PLUGIN = resolve(import.meta.dirname, '..', '..', '..', 'plugins', 'grok');
const json = (file: string): Record<string, unknown> => JSON.parse(readFileSync(resolve(PLUGIN, file), 'utf8')) as Record<string, unknown>;
const SCRIPT = '${GROK_PLUGIN_ROOT}/skills/open-artifacts/scripts/open-artifacts.mjs';

let daemon: Daemon;
before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
});
after(() => daemon.close());

/** Runs `open-artifacts hook <event> --harness grok` the way Grok does: its input on stdin, run in `cwd`. */
function hook(event: string, input: object, cwd: string, env: Record<string, string> = {}): Promise<{ code: number | null; stdout: string }> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [BIN, 'hook', event, '--harness', 'grok'], {
      cwd,
      env: { ...process.env, OPEN_ARTIFACTS_HOME: TEST_HOME, ...env },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    let stdout = '';
    child.stdout!.on('data', (chunk) => (stdout += chunk));
    child.on('error', fail);
    child.on('close', (code) => done({ code, stdout }));
    child.stdin!.end(JSON.stringify(input));
  });
}

test('the plugin is a Grok plugin folder, and its MCP server is the profile\'s', () => {
  const manifest = json('.grok-plugin/plugin.json');
  assert.equal(manifest.name, 'open-artifacts');
  const version = (JSON.parse(readFileSync(resolve(PLUGIN, '..', 'claude-code', '.claude-plugin', 'plugin.json'), 'utf8')) as { version: string }).version;
  assert.equal(manifest.version, version, 'one version for every plugin');
  const server = (json('.mcp.json').mcpServers as Record<string, { command: string; args: string[]; env: Record<string, string> }>)['open-artifacts']!;
  const profile = harnessProfile('grok');
  assert.equal(server.command, profile.mcp?.command);
  assert.deepEqual(server.args, profile.mcp?.args);
  assert.deepEqual(server.args, [SCRIPT, 'mcp', '--harness', 'grok']);
  // Grok starts the server with only the variables the file names: a remote is passed on by name, empty when unset.
  for (const name of ['OPEN_ARTIFACTS_PLUGIN', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_NAME', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_PUBLISH', 'OPEN_ARTIFACTS_REMOTE_INSECURE_HTTP']) {
    assert.equal(server.env[name], `\${${name}:-}`, name);
  }
  assert.equal(profile.hookDialect, 'grok');
  assert.equal(profile.sessionEnv, 'GROK_SESSION_ID');
  assert.equal(profile.policy?.artifacts, 'workspace');
});

test('hooks.json installs SessionStart, PostToolUse and Stop, each naming the grok harness', () => {
  const hooks = json('hooks/hooks.json').hooks as Record<string, Array<{ hooks: Array<{ type: string; command: string; args: string[]; timeout: number }> }>>;
  assert.deepEqual(Object.keys(hooks), ['SessionStart', 'PostToolUse', 'Stop']);
  for (const [event, groups] of Object.entries(hooks)) {
    assert.equal(groups.length, 1, event);
    const [command] = groups[0]!.hooks;
    assert.equal(command!.type, 'command');
    assert.equal(command!.command, 'node');
    assert.deepEqual(command!.args, [SCRIPT, 'hook', event, '--harness', 'grok']);
    assert.ok(command!.timeout >= 10, event);
  }
});

test('the marketplace entry points at the plugin folder', () => {
  const market = JSON.parse(readFileSync(resolve(PLUGIN, '..', '_marketplace', '.grok-plugin', 'marketplace.json'), 'utf8')) as { plugins: Array<{ name: string; source: string }> };
  assert.deepEqual(market.plugins.map((p) => [p.name, p.source]), [['open-artifacts', './grok']]);
});

test('hook --harness grok: SessionStart registers, PostToolUse carries the messages, Stop blocks', async () => {
  const project = tempDir('open-artifacts-grok-ws-');
  const root = tempDir('open-artifacts-grok-plugin-');
  const env = { GROK_PLUGIN_ROOT: root, GROK_SESSION_ID: 'grok-s1' };
  const ref = { harness: 'grok', session: 'grok-s1', workspace: project };
  const key = sessionKeyOf(ref)!;
  const input = (event: string, extra: object = {}): object => ({ hook_event_name: event, hookEventName: event, sessionId: 'grok-s1', cwd: project, workspaceRoot: project, ...extra });
  daemon.inbox.append(key, { kind: 'wake', text: 'Rename the board' });

  // Grok shows the model nothing a SessionStart hook prints, so the message waits for the next hook that can carry it.
  const started = await hook('SessionStart', input('SessionStart', { source: 'startup' }), project, env);
  assert.equal(started.code, 0);
  assert.equal(started.stdout, '');
  assert.equal(daemon.inbox.count(key), 1);
  assert.equal(daemon.harnesses.workspaceOf({ harness: 'grok', session: 'grok-s1', workspace: null }), project);

  const used = await hook('PostToolUse', input('PostToolUse', { tool_name: 'read_file' }), project, env);
  assert.deepEqual(JSON.parse(used.stdout), { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'Rename the board' } });
  assert.equal(daemon.inbox.count(key), 0);

  daemon.inbox.append(key, { kind: 'wake', text: 'Move the card' });
  const stopped = await hook('Stop', input('Stop', { reason: 'end_turn' }), project, env);
  assert.deepEqual(JSON.parse(stopped.stdout), { decision: 'block', reason: 'Move the card' });

  // The Stop Grok sends as the session closes is not read: the message stays for the next session.
  daemon.inbox.append(key, { kind: 'wake', text: 'Add a title' });
  const closed = await hook('Stop', input('Stop', { reason: 'channel_closed' }), project, env);
  assert.equal(closed.code, 0);
  assert.equal(closed.stdout, '');
  assert.equal(daemon.inbox.count(key), 1);
});

test('hook --harness grok run in the plugin folder with no cwd in the input: no folder rather than the plugin\'s', async () => {
  const root = tempDir('open-artifacts-grok-plugin-');
  const done = await hook('SessionStart', { hook_event_name: 'SessionStart', sessionId: 'grok-s2' }, root, { GROK_PLUGIN_ROOT: root });
  assert.equal(done.code, 0);
  assert.equal(daemon.harnesses.workspaceOf({ harness: 'grok', session: 'grok-s2', workspace: null }), null);
});
