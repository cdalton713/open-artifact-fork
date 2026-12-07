/**
 * `open-artifacts mcp --session-env <VAR>`: the variable that holds the session id, for an app whose variable is in
 * every one of its terminals (Orca's `ORCA_PANE_KEY`). The `orca` profile names it only on its MCP command line, never
 * as `sessionEnv`, so the person's own commands in an Orca terminal are not taken for an agent's.
 */

import { TEST_HOME, tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { agentSessionOf, agentVariables } from '../src/agent-session.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { harnessProfile } from '../src/harness-profiles.ts';

const BIN = fileURLToPath(new URL('../src/bin/open-artifacts.ts', import.meta.url));
const SHIPPED = [resolve(import.meta.dirname, '..', 'harnesses')];

let daemon: Daemon;
before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
});
after(() => daemon.close());

/** Runs the MCP bridge with `args` and `env`, makes one artifact through it, and answers that artifact's owner. */
async function ownerThrough(args: string[], env: Record<string, string>, title: string) {
  const workspace = tempDir('open-artifacts-orca-ws-');
  const child = spawn(process.execPath, [BIN, 'mcp', ...args], { cwd: workspace, env: { ...process.env, OPEN_ARTIFACTS_HOME: TEST_HOME, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  const replies: Array<{ id?: number; result?: unknown; error?: unknown }> = [];
  let buffer = '';
  child.stdout!.on('data', (chunk) => {
    buffer += chunk;
    let at: number;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      if (line.trim()) replies.push(JSON.parse(line));
    }
  });
  const send = (message: object): void => void child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  try {
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
    await until(() => replies.find((reply) => reply.id === 1), 15_000);
    send({ method: 'notifications/initialized' });
    send({ id: 2, method: 'tools/call', params: { name: 'Artifact', arguments: { action: 'publish', type_url: 'open-artifacts://type/design', title, open: 'never' } } });
    await until(() => replies.find((reply) => reply.id === 2), 15_000);
    const made = await until(() => daemon.store.list().find((record) => record.title === title), 5_000);
    return made.owner;
  } finally {
    child.stdin!.end();
    child.kill();
  }
}

test('the orca profile names no session variable: ORCA_PANE_KEY alone is a person\'s terminal', () => {
  const profile = harnessProfile('orca');
  assert.equal(profile.sessionEnv, undefined);
  assert.equal(profile.policy?.artifacts, 'workspace');
  assert.deepEqual(profile.mcp?.args, ['mcp', '--harness', 'orca', '--session-env', 'ORCA_PANE_KEY']);
  assert.equal(agentVariables(SHIPPED).has('ORCA_PANE_KEY'), false);
  assert.equal(agentSessionOf({ ORCA_PANE_KEY: 'pane-1' }, SHIPPED), null);
});

test('mcp --session-env ORCA_PANE_KEY: the pane key is the session', async () => {
  const owner = await ownerThrough(['--harness', 'orca', '--session-env', 'ORCA_PANE_KEY'], { ORCA_PANE_KEY: 'pane-9' }, 'Pane deck');
  assert.equal(owner?.harness, 'orca');
  assert.equal(owner?.session, 'pane-9');
});

test('without --session-env the pane key is not a session; a name that is not a variable is ignored', async () => {
  const plain = await ownerThrough(['--harness', 'orca'], { ORCA_PANE_KEY: 'pane-10' }, 'No pane');
  assert.equal(plain?.harness, 'orca');
  assert.notEqual(plain?.session, 'pane-10');
  const odd = await ownerThrough(['--harness', 'orca', '--session-env', 'not a variable'], { ORCA_PANE_KEY: 'pane-11' }, 'Odd name');
  assert.notEqual(odd?.session, 'pane-11');
});
