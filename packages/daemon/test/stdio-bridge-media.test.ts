/**
 * `open-artifacts harness --stdio` and media: a host that declares `caps.media` gets `media.create` and `media.cancel`,
 * its `media.progress` notifications reach the daemon, its answer and its refusals go back; a host that declares no
 * `media` gets none of it.
 */

import { tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { startFakeDaemon } from '@openartifactsai/harness-kit/testing';
import { runStdioBridge } from '../src/stdio-bridge.ts';

type Message = { jsonrpc: '2.0'; id?: string | number | null; method?: string; params?: any; result?: any; error?: any };

function bridge(harness: string, home: string) {
  const input = new PassThrough();
  const output = new PassThrough();
  const seen: Message[] = [];
  let buffer = '';
  output.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    let at: number;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      if (line.trim()) seen.push(JSON.parse(line));
    }
  });
  const send = (message: Record<string, unknown>): void => void input.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const running = runStdioBridge({ harness, input, output, log: () => undefined, daemon: { home, env: { ...process.env, OPEN_ARTIFACTS_HOME: home } } });
  let next = 1;
  return {
    seen,
    send,
    find: (match: (m: Message) => boolean): Promise<Message> => until(() => seen.find(match), 10_000),
    async call(method: string, params: unknown = {}): Promise<Message> {
      const id = next++;
      send({ id, method, params });
      return until(() => seen.find((m) => m.id === id && m.method === undefined), 10_000);
    },
    async end(): Promise<void> {
      input.end();
      await running;
    },
  };
}

test('a stdio host that declares caps.media makes media: progress, answer, cancel, refusals', async () => {
  const home = tempDir('open-artifacts-fake-home-');
  const fake = await startFakeDaemon({ home, version: '999.0.0' });
  const h = bridge('stdiomedia', home);
  const hello = await h.call('hello', { caps: { media: { image: { maxCount: 1 } } } });
  assert.ok(hello.result.features.includes('media.create'), 'the daemon lists media.create');
  assert.deepEqual(fake.hellos[0]?.caps?.media, { image: { maxCount: 1 } }, 'caps.media reaches the daemon');

  const call = fake.media({ kind: 'image', request: { kind: 'image', prompt: 'A kite' } });
  const asked = await h.find((m) => m.method === 'media.create');
  assert.equal(asked.params.id, call.id);
  assert.equal(asked.params.request.prompt, 'A kite');
  assert.equal(asked.params.put.dir, call.dir);
  h.send({ method: 'media.progress', params: { id: call.id, done: 1, total: 2, note: 'Drawing' } });
  await until(() => call.progress.length === 1 || undefined, 10_000);
  h.send({ id: asked.id, result: { files: [{ path: 'kite.png' }], model: 'host-image' } });
  assert.deepEqual(await call.result, { files: [{ path: 'kite.png' }], model: 'host-image' });
  assert.deepEqual(call.progress, [{ id: call.id, done: 1, total: 2, note: 'Drawing' }]);

  const second = fake.media({ kind: 'image', request: { kind: 'image', prompt: 'x' } });
  const asked2 = await h.find((m) => m.method === 'media.create' && m.params.id === second.id);
  second.cancel();
  await assert.rejects(second.result, (e: { code?: string }) => e.code === 'cancelled');
  const cancel = await h.find((m) => m.method === 'media.cancel');
  assert.deepEqual(cancel.params, { id: second.id });
  h.send({ id: asked2.id, result: { files: [] } });

  for (const code of ['unsupported', 'rate_limited', 'session_expired']) {
    const refused = fake.media({ kind: 'image', request: { kind: 'image', prompt: code } });
    const asked3 = await h.find((m) => m.method === 'media.create' && m.params.id === refused.id);
    h.send({ id: asked3.id, error: { code: -32000, message: `no: ${code}`, data: { code, message: `no: ${code}` } } });
    await assert.rejects(refused.result, (e: { code?: string }) => e.code === code);
  }

  await h.end();
  await fake.close();
});

test('a stdio host without caps.media is sent no media call', async () => {
  const home = tempDir('open-artifacts-fake-home-');
  const fake = await startFakeDaemon({ home, version: '999.0.0' });
  const h = bridge('plainmedia', home);
  await h.call('hello', { caps: { media: { image: 'yes' } } });
  const call = fake.media({ kind: 'image', request: { kind: 'image', prompt: 'x' } });
  await assert.rejects(call.result, (e: { code?: string; rpcCode?: number }) => e.rpcCode === -32601 || e.code === 'method_not_found');
  assert.ok(!h.seen.some((m) => m.method === 'media.create'));
  await h.end();
  await fake.close();
});
