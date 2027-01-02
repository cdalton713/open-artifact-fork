/**
 * The MCP bridge of a desktop chat app (the Gemini app, Claude Desktop): the app starts it in a folder nobody works in
 * (the temp folder, `/`), with no session variable and no hooks. That folder is no workspace, and an app whose profile
 * cannot tell its sessions apart (`L1`, no `sessionEnv`, no hooks) counts as one session, `app`, across its chats.
 */

import { TEST_HOME, tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import type { ArtifactRecord } from '@openartifactsai/protocol';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { harnessProfile } from '../src/harness-profiles.ts';
import { isNoProjectFolder, samePath } from '../src/paths.ts';

const BIN = fileURLToPath(new URL('../src/bin/open-artifacts.ts', import.meta.url));

let daemon: Daemon;
before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
});
after(() => daemon.close());

type Reply = { id?: number; result?: { content?: Array<{ text?: string }> }; error?: unknown };

/** Runs the MCP bridge in `cwd` with `args`, sends `calls` (tools/call arguments of Artifact) and answers their results. */
async function through(cwd: string, args: string[], calls: Array<Record<string, unknown>>): Promise<unknown[]> {
  // No session of whatever runs the tests (an agent app's variables) reaches the bridge.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^OPEN_ARTIFACTS?_(SESSION|HARNESS|NO_WORKSPACE)$|SESSION|_THREAD_ID$|CONVERSATION_ID$/.test(key)));
  const child = spawn(process.execPath, [BIN, 'mcp', ...args], { cwd, env: { ...env, OPEN_ARTIFACTS_HOME: TEST_HOME }, stdio: ['pipe', 'pipe', 'pipe'] });
  const replies: Reply[] = [];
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
    const results: unknown[] = [];
    for (const [i, call] of calls.entries()) {
      const id = 10 + i;
      send({ id, method: 'tools/call', params: { name: 'Artifact', arguments: call } });
      const reply = await until(() => replies.find((r) => r.id === id), 15_000);
      results.push(JSON.parse(reply.result?.content?.[0]?.text ?? 'null'));
    }
    return results;
  } finally {
    child.stdin!.end();
    child.kill();
  }
}

const publish = (title: string) => ({ action: 'publish', type_url: 'open-artifacts://type/design', title, open: 'never' });
const made = (title: string): Promise<ArtifactRecord> => until(() => daemon.store.list().find((record) => record.title === title), 5_000);

test('a drive root and the temp folder are no project; a folder inside one is', () => {
  assert.equal(isNoProjectFolder(parse(process.cwd()).root), true);
  assert.equal(isNoProjectFolder(tmpdir()), true);
  assert.equal(isNoProjectFolder(realpathSync(tmpdir())), true);
  assert.equal(isNoProjectFolder(tempDir('open-artifacts-project-')), false);
  assert.equal(isNoProjectFolder(process.cwd()), false);
  if (process.platform === 'win32') {
    const windows = process.env.SystemRoot ?? 'C:\\Windows';
    assert.equal(isNoProjectFolder(join(windows, 'System32')), true);
  } else {
    assert.equal(isNoProjectFolder('/tmp'), true);
    // Windows' folders count only where the variables name them.
    assert.equal(isNoProjectFolder(join(tmpdir(), 'System32'), { SystemRoot: tmpdir() }), true);
  }
});

test('the gemini profile: an MCP-only app that cannot tell its chats apart', () => {
  const profile = harnessProfile('gemini');
  assert.equal(profile.source, 'shipped');
  assert.equal(profile.level, 'L1');
  assert.equal(profile.entry, 'mcp');
  assert.equal(profile.sessionEnv, undefined);
  assert.equal(profile.hookDialect, undefined);
  assert.equal(profile.wakesIdle, false);
  assert.equal(profile.policy?.artifacts, undefined, 'no workspace to keep them in: the Open Artifacts folder');
  assert.deepEqual(profile.mcp?.args, ['mcp', '--harness', 'gemini']);
  assert.ok((profile.rules ?? '').length <= 4000);
  assert.match(profile.rules ?? '', /check the comments/);
});

test('started in the temp folder, a chat app is one session with no workspace: its artifacts go to the Open Artifacts folder', async () => {
  await through(tmpdir(), ['--harness', 'gemini'], [publish('Gemini deck')]);
  const record = await made('Gemini deck');
  assert.equal(record.owner?.harness, 'gemini');
  assert.equal(record.owner?.session, 'app');
  assert.ok(!record.owner?.workspace, 'the temp folder is no workspace');
  assert.ok(!samePath(dirname(dirname(record.root)), tmpdir()), `not under the temp folder: ${record.root}`);
  // Another chat (another bridge) of the same app finds it among its own.
  const [listed] = (await through(tmpdir(), ['--harness', 'gemini'], [{ action: 'list' }])) as Array<{ artifacts: Array<{ title: string; mine: boolean }> }>;
  assert.ok(listed!.artifacts.some((a) => a.title === 'Gemini deck' && a.mine), JSON.stringify(listed));
});

test('in a project folder the chat app keeps that folder as its workspace and gets no fixed session', async () => {
  const project = tempDir('open-artifacts-gemini-project-');
  await through(project, ['--harness', 'gemini'], [publish('Project deck')]);
  const record = await made('Project deck');
  assert.equal(record.owner?.harness, 'gemini');
  assert.notEqual(record.owner?.session, 'app');
  assert.ok(record.owner?.workspace && samePath(record.owner.workspace, project));
});

test('an app with a session variable or hooks is never the fixed session, even in the temp folder', async () => {
  await through(tmpdir(), ['--harness', 'claude-code'], [publish('Desktop chat deck')]);
  const record = await made('Desktop chat deck');
  assert.notEqual(record.owner?.session, 'app');
  assert.ok(!record.owner?.workspace || !samePath(record.owner.workspace, tmpdir()));
});
