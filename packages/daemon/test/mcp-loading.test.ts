/**
 * `OPEN_ARTIFACTS_LOADING` through the real bridge (`open-artifacts mcp`): the variable is in the environment the app
 * starts it with, and the daemon, which other apps use too, has another.
 */

import { TEST_HOME, tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { startDaemon, type Daemon } from '../src/daemon.ts';

const BIN = fileURLToPath(new URL('../src/bin/open-artifacts.ts', import.meta.url));

let daemon: Daemon;
before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
});
after(() => daemon.close());

/** What an app started with `loading` in its environment has in every request: the instructions and the tools. */
async function carried(loading: string | undefined): Promise<{ instructions: string; tools: Array<{ name: string; description: string }> }> {
  const { OPEN_ARTIFACTS_LOADING: _unset, ...rest } = process.env;
  const env = { ...rest, OPEN_ARTIFACTS_HOME: TEST_HOME, ...(loading === undefined ? {} : { OPEN_ARTIFACTS_LOADING: loading }) };
  const child = spawn(process.execPath, [BIN, 'mcp', '--harness', 'cursor'], { cwd: tempDir('open-artifacts-loading-ws-'), env, stdio: ['pipe', 'pipe', 'ignore'] });
  const replies: Array<{ id?: number; result?: any }> = [];
  let buffer = '';
  child.stdout!.on('data', (chunk) => {
    const lines = (buffer += chunk).split('\n');
    buffer = lines.pop()!;
    for (const line of lines) if (line.trim()) replies.push(JSON.parse(line));
  });
  const ask = async (id: number, method: string, params: object) => {
    child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return (await until(() => replies.find((reply) => reply.id === id), 15_000)).result;
  };
  try {
    const { instructions } = await ask(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    return { instructions, tools: (await ask(2, 'tools/list', {})).tools };
  } finally {
    child.stdin!.end();
    child.kill();
  }
}

test('an app has the short texts, and the whole ones with OPEN_ARTIFACTS_LOADING=always in its environment', async () => {
  // Cursor's `mcp.json` names the variable: unset, the bridge gets the name itself.
  const [short, named, whole] = await Promise.all([carried(undefined), carried('${env:OPEN_ARTIFACTS_LOADING}'), carried('always')]);
  const size = ({ instructions, tools }: typeof short): number => instructions.length + JSON.stringify(tools).length;
  assert.deepEqual(named, short);
  assert.deepEqual(short.tools.map((tool) => tool.name), whole.tools.map((tool) => tool.name));
  assert.ok(whole.instructions.includes('<making_artifacts>') && !short.instructions.includes('<making_artifacts>'));
  assert.ok(size(short) < size(whole) / 2, `${size(short)} of ${size(whole)}`);
});
