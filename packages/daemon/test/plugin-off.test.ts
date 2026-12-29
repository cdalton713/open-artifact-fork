/**
 * `OPEN_ARTIFACTS_PLUGIN=off` (the kit's `plugin-switch.ts`, `src/plugin-off.ts`): in a session of an agent app started
 * with it, the app's Open Artifacts plugin gives nothing. The commands are the ones the plugins' manifests run, in a home
 * with no daemon: none of them starts one.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PLUGIN_SWITCH, pluginOff } from '@openartifactsai/harness-kit';
import pkg from '../package.json' with { type: 'json' };
import { runTestCli } from './cli-helper.ts';
import { tempDir } from './helpers.ts';

const BIN = fileURLToPath(new URL('../src/bin/open-artifacts.ts', import.meta.url));

test('off, none, 0 and false turn it off; anything else, and a variable an app did not fill in, leaves it on', () => {
  for (const value of ['off', 'OFF', ' none ', '0', 'false']) assert.equal(pluginOff({ [PLUGIN_SWITCH]: value }), true, value);
  for (const value of [undefined, '', 'on', '1', '${env:OPEN_ARTIFACTS_PLUGIN}']) assert.equal(pluginOff({ [PLUGIN_SWITCH]: value }), false, value);
});

test('the MCP server answers with no tools and no instructions, stays up until its client leaves, and starts no daemon', async () => {
  const home = tempDir('open-artifacts-off-');
  const child = spawn(process.execPath, [BIN, 'mcp', '--harness', 'copilot'], { env: { ...process.env, OPEN_ARTIFACTS_HOME: home, [PLUGIN_SWITCH]: 'off' }, stdio: ['pipe', 'pipe', 'inherit'] });
  const ended = new Promise<number | null>((done) => child.on('exit', done));
  let text = '';
  child.stdout.on('data', (chunk) => (text += chunk));
  const answers = async (count: number): Promise<any[]> => {
    for (const end = Date.now() + 20_000; text.split('\n').length <= count; await new Promise((done) => setTimeout(done, 20))) if (Date.now() > end) assert.fail(`only ${text}`);
    return text.trim().split('\n').map((line) => JSON.parse(line));
  };
  const send = (message: object): void => void child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
  send({ method: 'notifications/initialized' });
  send({ id: 2, method: 'tools/list' });
  send({ id: 3, method: 'server/discover' });
  send({ id: 4, method: 'tools/call', params: { name: 'Artifact', arguments: { action: 'list' } } });
  const [init, tools, discover, call] = await answers(4);
  assert.equal(init.result.serverInfo.version, pkg.version);
  assert.equal(init.result.instructions, '');
  assert.deepEqual(tools, { jsonrpc: '2.0', id: 2, result: { tools: [] } });
  assert.equal(discover.error.code, -32601);
  assert.equal(call.result.isError, true);
  assert.equal(child.exitCode, null, 'it is still there');
  child.stdin.end();
  assert.equal(await ended, 0);
  assert.equal(existsSync(join(home, 'daemon.json')), false);
});

test('the hooks and the watcher end at once and say nothing', async () => {
  const home = tempDir('open-artifacts-off-');
  const env = { OPEN_ARTIFACTS_HOME: home, [PLUGIN_SWITCH]: 'off' };
  const stdin = JSON.stringify({ hook_event_name: 'SessionStart', session_id: 's1', cwd: home });
  for (const args of [['hook', 'SessionStart', '--harness', 'copilot'], ['hook', 'Stop', '--harness', 'claude-code'], ['watch', '--harness', 'claude-code'], ['watch', '--rewake', '--harness', 'claude-code']]) {
    assert.deepEqual(await runTestCli(args, { env, stdin }), { code: 0, stdout: '', stderr: '' }, args.join(' '));
  }
  assert.deepEqual(readdirSync(home).filter((name) => /^daemon/.test(name)), []);
});

test('the plugin’s skill does not lead the agent around it: its launcher’s commands say why they do not run', async () => {
  const home = tempDir('open-artifacts-off-');
  const env = { OPEN_ARTIFACTS_HOME: home, [PLUGIN_SWITCH]: 'off', OPEN_ARTIFACTS_PLUGIN_DIR: home };
  for (const args of [['artifact', '{"action":"list"}'], ['data', '{}'], ['comments', '{"action":"read"}'], ['open', 'art_x'], ['wait']]) {
    const { code, stdout } = await runTestCli(args, { env });
    assert.equal(code, 1, args[0]);
    const { error } = JSON.parse(stdout) as { error: { code: string; message: string } };
    assert.equal(error.code, 'plugin_off');
    assert.match(error.message, /OPEN_ARTIFACTS_PLUGIN=off/);
  }
  assert.equal(existsSync(join(home, 'daemon.json')), false);
  // What makes no artifact still answers, and so does a command line that is not the plugin's.
  assert.equal((await runTestCli(['home'], { env })).stdout.trim(), home);
  assert.match((await runTestCli(['artifact', 'not json'], { env: { ...env, OPEN_ARTIFACTS_PLUGIN_DIR: undefined } })).stderr, /the argument is JSON/);
});
