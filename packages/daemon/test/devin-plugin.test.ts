/**
 * The Devin plugin (`plugins/devin`): its manifest, MCP server and hooks agree with the `devin` harness profile, and
 * `open-artifacts hook … --harness devin` reads Devin's hook input (no folder in it: `DEVIN_PROJECT_DIR` names the
 * project) and answers in Devin's shape, which is Claude Code's.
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
const PLUGIN = resolve(import.meta.dirname, '..', '..', '..', 'plugins', 'devin');
const json = (file: string): Record<string, unknown> => JSON.parse(readFileSync(resolve(PLUGIN, file), 'utf8')) as Record<string, unknown>;

let daemon: Daemon;
before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
});
after(() => daemon.close());

/** Runs `open-artifacts hook <event> --harness devin` the way Devin does: Devin's input on stdin, its variables set. */
function hook(event: string, input: object, env: Record<string, string>): Promise<{ code: number | null; stdout: string }> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [BIN, 'hook', event, '--harness', 'devin'], {
      cwd: env.PLUGIN_ROOT,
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

test('the plugin is an Agent Plugins folder for local Devin, and its MCP server is the profile\'s', () => {
  const manifest = json('plugin.json');
  assert.equal(manifest.name, 'open-artifacts');
  assert.deepEqual(manifest.platforms, ['local'], 'a cloud session runs on a VM the person\'s pages cannot reach');
  assert.equal(manifest.mcpServers, '.mcp.json');
  const server = (json('.mcp.json').mcpServers as Record<string, { type: string; command: string; args: string[] }>)['open-artifacts']!;
  const profile = harnessProfile('devin');
  assert.equal(server.type, 'stdio');
  assert.equal(server.command, profile.mcp?.command);
  assert.deepEqual(server.args, ['${PLUGIN_ROOT}/skills/open-artifacts/scripts/open-artifacts.mjs', 'mcp', '--harness', 'devin']);
  assert.equal(profile.hookDialect, 'claude-code');
  assert.equal(profile.policy?.artifacts, 'workspace');
});

test('hooks.json is the whole hooks object, one command per event, each naming the devin harness', () => {
  const hooks = json('hooks.json') as Record<string, Array<{ hooks: Array<{ type: string; command: string; timeout: number }> }>>;
  assert.deepEqual(Object.keys(hooks), ['SessionStart', 'UserPromptSubmit', 'Stop']);
  for (const [event, groups] of Object.entries(hooks)) {
    assert.equal(groups.length, 1, event);
    const [command] = groups[0]!.hooks;
    assert.equal(command!.type, 'command');
    assert.equal(command!.command, `node "\${PLUGIN_ROOT}/skills/open-artifacts/scripts/open-artifacts.mjs" hook ${event} --harness devin`);
    assert.ok(command!.timeout >= 10, event);
  }
});

test('hook --harness devin: the session from session_id, its folder from DEVIN_PROJECT_DIR, the messages as context', async () => {
  const project = tempDir('open-artifacts-devin-ws-');
  const root = tempDir('open-artifacts-devin-plugin-');
  const env = { PLUGIN_ROOT: root, DEVIN_PLUGIN_ROOT: root, DEVIN_PROJECT_DIR: project };
  const ref = { harness: 'devin', session: 'devin-s1', workspace: project };
  const key = sessionKeyOf(ref)!;
  daemon.inbox.append(key, { kind: 'wake', text: 'Rename the board' });

  const started = await hook('SessionStart', { hook_event_name: 'SessionStart', session_id: 'devin-s1', source: 'startup' }, env);
  assert.equal(started.code, 0);
  assert.deepEqual(JSON.parse(started.stdout), { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'Rename the board' } });
  assert.equal(daemon.inbox.count(key), 0);
  // The project, not the plugin folder the hook runs in.
  assert.equal(daemon.harnesses.workspaceOf({ harness: 'devin', session: 'devin-s1', workspace: null }), project);

  daemon.inbox.append(key, { kind: 'wake', text: 'Add a title' });
  const prompted = await hook('UserPromptSubmit', { hook_event_name: 'UserPromptSubmit', session_id: 'devin-s1', prompt_id: 'p1', prompt: 'go on' }, env);
  assert.deepEqual(JSON.parse(prompted.stdout), { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'Add a title' } });

  daemon.inbox.append(key, { kind: 'wake', text: 'Move the card' });
  const stopped = await hook('Stop', { hook_event_name: 'Stop', session_id: 'devin-s1', prompt_id: 'p1', stop_hook_active: false }, env);
  assert.deepEqual(JSON.parse(stopped.stdout), { decision: 'block', reason: 'Move the card' });

  // Nothing waits: nothing printed, so the turn ends.
  const quiet = await hook('Stop', { hook_event_name: 'Stop', session_id: 'devin-s1', prompt_id: 'p1', stop_hook_active: true }, env);
  assert.equal(quiet.code, 0);
  assert.equal(quiet.stdout, '');
});

test('hook --harness devin without DEVIN_PROJECT_DIR, run in the plugin folder: no folder rather than the plugin\'s', async () => {
  const root = tempDir('open-artifacts-devin-plugin-');
  const done = await hook('SessionStart', { hook_event_name: 'SessionStart', session_id: 'devin-s2', source: 'startup' }, { PLUGIN_ROOT: root, DEVIN_PROJECT_DIR: '' });
  assert.equal(done.code, 0);
  assert.equal(daemon.harnesses.workspaceOf({ harness: 'devin', session: 'devin-s2', workspace: null }), null);
});
