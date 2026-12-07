/**
 * `open-artifacts harness --stdio` and a page's model rounds: a host that declares `caps.sample` gets `sample.create`
 * and `sample.cancel`, its `sample.delta` notifications reach the daemon, its answer and its refusals go back; a host
 * that declares no `sample` gets none of it.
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

test('a stdio host that declares caps.sample answers rounds: deltas, answer, cancel, refusals', async () => {
  const home = tempDir('open-artifacts-fake-home-');
  const fake = await startFakeDaemon({ home, version: '999.0.0' });
  const h = bridge('stdiohost', home);
  const hello = await h.call('hello', { caps: { sample: { stream: true } } });
  assert.ok(hello.result.features.includes('sample.create'), 'the daemon lists sample.create');
  assert.deepEqual(fake.hellos[0]?.caps?.sample, { stream: true }, 'caps.sample reaches the daemon');

  // A round: the host streams two deltas, then answers.
  const round = fake.sample({ turns: [{ role: 'user', content: 'Say hi' }] });
  const asked = await h.find((m) => m.method === 'sample.create');
  assert.equal(asked.params.id, round.id);
  assert.equal(asked.params.turns[0].content, 'Say hi');
  h.send({ method: 'sample.delta', params: { id: round.id, text: 'Hel' } });
  h.send({ method: 'sample.delta', params: { id: round.id, text: 'lo' } });
  await until(() => round.deltas.length === 2 || undefined, 10_000);
  h.send({ id: asked.id, result: { text: 'Hello', stop: 'end', model: 'host-model', usage: { input: 3, output: 1 } } });
  assert.deepEqual(await round.result, { text: 'Hello', stop: 'end', model: 'host-model', usage: { input: 3, output: 1 } });
  assert.deepEqual(round.deltas, ['Hel', 'lo']);

  // A cancel reaches the host; the bridge then answers nothing for the round, whatever the host does.
  const second = fake.sample();
  const asked2 = await h.find((m) => m.method === 'sample.create' && m.params.id === second.id);
  second.cancel();
  await assert.rejects(second.result, (e: { code?: string }) => e.code === 'cancelled');
  const cancel = await h.find((m) => m.method === 'sample.cancel');
  assert.deepEqual(cancel.params, { id: second.id });
  h.send({ id: asked2.id, result: { text: 'late', stop: 'end' } });
  await new Promise((done) => setTimeout(done, 200));
  assert.equal(second.answers, 0, 'no answer goes on for a cancelled round');

  // Refusals keep their code.
  for (const code of ['session_expired', 'prompt_too_large', 'rate_limited']) {
    const refused = fake.sample();
    const asked3 = await h.find((m) => m.method === 'sample.create' && m.params.id === refused.id);
    h.send({ id: asked3.id, error: { code: -32000, message: `no: ${code}`, data: { code, message: `no: ${code}` } } });
    await assert.rejects(refused.result, (e: { code?: string }) => e.code === code);
  }

  await h.end();
  await fake.close();
});

test('a stdio host without caps.sample is sent no round', async () => {
  const home = tempDir('open-artifacts-fake-home-');
  const fake = await startFakeDaemon({ home, version: '999.0.0' });
  const h = bridge('plainhost', home);
  await h.call('hello', { caps: {} });
  assert.equal(fake.hellos[0]?.caps?.sample, undefined);
  const round = fake.sample();
  await assert.rejects(round.result, (e: { code?: string; rpcCode?: number }) => e.rpcCode === -32601 || e.code === 'method_not_found');
  assert.ok(!h.seen.some((m) => m.method === 'sample.create'));
  await h.end();
  await fake.close();
});
