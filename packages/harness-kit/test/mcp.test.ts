/**
 * `createHarness({ mcp })`: the adapter side of `mcp.listTools`, `mcp.callTool` and `mcp.cancel`, against the kit's
 * fake daemon.
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { HARNESS_FEATURES, RPC_ERRORS } from '@openartifactsai/protocol';
import { createHarness, type Harness, type HarnessOptions, type McpOptions } from '../src/index.ts';
import { startFakeDaemon, type FakeCallError, type FakeDaemon } from '../src/testing.ts';

const open: Array<{ close(): unknown }> = [];
after(async () => {
  for (const item of open.reverse()) await item.close();
});

async function fake(): Promise<FakeDaemon> {
  const daemon = await startFakeDaemon();
  open.push(daemon);
  return daemon;
}

async function harness(daemon: FakeDaemon, options: Partial<HarnessOptions> = {}): Promise<Harness> {
  const made = await createHarness({ harness: 'mcp-app', home: daemon.home, autoStart: false, reconnect: { minMs: 20, maxMs: 100 }, ...options });
  open.unshift(made);
  return made;
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const tools: McpOptions['listTools'] = () => ({
  servers: [{ server: 'notes', tools: [{ name: 'list', annotations: { readOnlyHint: true } }, { name: 'add' }] }],
});

test('caps.mcp follows the mcp option; without it the methods are unknown', async () => {
  assert.ok(HARNESS_FEATURES.includes('mcp.proxy'));
  const daemon = await fake();
  const plain = await harness(daemon, { caps: { mcp: true } });
  assert.equal(daemon.hellos.at(-1)!.caps!.mcp, undefined, 'caps.mcp is not claimed without the option');
  await assert.rejects(daemon.request('mcp.listTools', {}), (error: FakeCallError) => error.rpcCode === RPC_ERRORS.methodNotFound);
  plain.close();

  const daemon2 = await fake();
  await harness(daemon2, { mcp: { listTools: tools, callTool: () => ({ content: [] }) } });
  assert.equal(daemon2.hellos.at(-1)!.caps!.mcp, true);
  const listed = await daemon2.request('mcp.listTools', {});
  assert.deepEqual(listed.servers.map((s) => s.server), ['notes']);
  assert.deepEqual(listed.servers[0]!.tools.map((t) => t.name), ['list', 'add']);
});

test('callTool gets the params and answers its result; an isError result is an answer, not a refusal', async () => {
  const daemon = await fake();
  const seen: unknown[] = [];
  await harness(daemon, {
    mcp: {
      listTools: tools,
      callTool: (params) => {
        seen.push(params);
        if (params.tool === 'add') return { content: [{ type: 'text', text: 'no room' }], isError: true };
        return { content: [{ type: 'text', text: 'ok' }], structuredContent: { n: 1 } };
      },
    },
  });
  const ok = await daemon.mcpCall({ server: 'notes', tool: 'list', arguments: { q: 'a' }, artifactId: 'x1' }).result;
  assert.deepEqual(ok.structuredContent, { n: 1 });
  assert.deepEqual(seen[0], { id: (seen[0] as { id: string }).id, server: 'notes', tool: 'list', arguments: { q: 'a' }, artifactId: 'x1' });
  const failed = await daemon.mcpCall({ server: 'notes', tool: 'add' }).result;
  assert.equal(failed.isError, true);
});

test('a refusal keeps its code (and retryAfterMs for rate_limited); anything else is server_unavailable', async () => {
  const daemon = await fake();
  await harness(daemon, {
    mcp: {
      listTools: tools,
      callTool: (params) => {
        if (params.tool === 'slow') throw Object.assign(new Error('Too many calls.'), { code: 'rate_limited', retryAfterMs: 5000 });
        if (params.tool === 'auth') throw Object.assign(new Error('Sign in again.'), { code: 'needs_reauth' });
        throw new Error('boom');
      },
    },
  });
  await assert.rejects(daemon.mcpCall({ server: 'notes', tool: 'slow' }).result, (error: FakeCallError & { data?: { retryAfterMs?: number } }) => error.code === 'rate_limited' && error.data?.retryAfterMs === 5000);
  await assert.rejects(daemon.mcpCall({ server: 'notes', tool: 'auth' }).result, (error: FakeCallError) => error.code === 'needs_reauth');
  await assert.rejects(daemon.mcpCall({ server: 'notes', tool: 'other' }).result, (error: FakeCallError) => error.code === 'server_unavailable' && /boom/.test(error.message));
});

test('mcp.cancel aborts the call, which then sends no answer', async () => {
  const daemon = await fake();
  let aborted = false;
  let answered = false;
  await harness(daemon, {
    mcp: {
      listTools: tools,
      callTool: (_params, { signal }) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => {
            aborted = true;
            resolve({ content: [{ type: 'text', text: 'late' }] });
          });
        }),
    },
  });
  const call = daemon.mcpCall({ server: 'notes', tool: 'list' });
  void call.result.then(() => (answered = true), () => undefined);
  await sleep(50);
  call.cancel();
  await assert.rejects(call.result, (error: FakeCallError) => error.code === 'cancelled');
  for (let i = 0; i < 100 && !aborted; i++) await sleep(10);
  assert.equal(aborted, true);
  await sleep(50);
  assert.equal(answered, false);
});
