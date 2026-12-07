/**
 * `createHarness({ sample })`: the adapter side of `sample.create`, against the kit's fake daemon.
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { RPC_ERRORS, type AdapterSampleCaps } from '@openartifactsai/protocol';
import { createHarness, type Harness, type HarnessOptions, type SampleOptions, type SampleRound, type SampleRunContext } from '../src/index.ts';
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
  const made = await createHarness({ harness: 'sample-app', home: daemon.home, autoStart: false, reconnect: { minMs: 20, maxMs: 100 }, ...options });
  open.unshift(made);
  return made;
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

async function until<T>(check: () => T, timeoutMs = 3000): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await sleep(10);
  }
}

/** A `run` that waits until `release(id)` (or its signal aborts), streaming what it is told to. */
function controlled(caps: AdapterSampleCaps = { stream: true }) {
  const runs = new Map<string, { round: SampleRound; context: SampleRunContext; finish: (text: string) => void }>();
  const sample: SampleOptions = {
    caps,
    run: (round, context) =>
      new Promise((resolve, reject) => {
        runs.set(round.id, { round, context, finish: (text) => resolve({ text, stop: 'end' }) });
        context.signal.addEventListener('abort', () => reject(context.signal.reason), { once: true });
      }),
  };
  return { sample, runs };
}

test('caps.sample is declared only with the sample option, and the method is refused without it', async () => {
  const daemon = await fake();
  const plain = await harness(daemon, { caps: { sample: { stream: true } } });
  assert.equal(daemon.hellos.at(-1)!.caps!.sample, undefined, 'caps.sample without a run is not claimed');
  await assert.rejects(daemon.sample().result, (error: FakeCallError) => error.rpcCode === RPC_ERRORS.methodNotFound);
  plain.close();

  const daemon2 = await fake();
  await harness(daemon2, { sample: { caps: { tiers: ['default'], stream: true }, run: async () => ({ text: 'hi', stop: 'end' }) } });
  assert.deepEqual(daemon2.hellos.at(-1)!.caps!.sample, { tiers: ['default'], stream: true });
  assert.deepEqual(daemon2.hellos.at(-1)!.profile?.caps?.sample, { tiers: ['default'], stream: true });
});

test('a round is answered with what run resolved, and run gets the round', async () => {
  const daemon = await fake();
  let seen: SampleRound | undefined;
  await harness(daemon, {
    sample: {
      caps: {},
      run: async (round) => {
        seen = round;
        return { text: 'Paris.', stop: 'end', model: 'm-1', usage: { input: 12, output: 2 }, extra: 'dropped' } as never;
      },
    },
  });
  const round = daemon.sample({ id: 'r-1', session: 's1', workspace: '/w', artifactId: 'a9', artifact: 'Quiz', system: 'Be brief.', turns: [{ role: 'user', content: 'Capital of France?' }], tier: 'quick', effort: 'low', maxOutputTokens: 100, lastRound: true });
  assert.deepEqual(await round.result, { text: 'Paris.', stop: 'end', model: 'm-1', usage: { input: 12, output: 2 } });
  assert.equal(seen?.id, 'r-1');
  assert.equal(seen?.session, 's1');
  assert.equal(seen?.artifact, 'Quiz');
  assert.equal(seen?.tier, 'quick');
  assert.equal(seen?.lastRound, true);
  assert.deepEqual(seen?.turns, [{ role: 'user', content: 'Capital of France?' }]);
  assert.deepEqual(round.deltas, [], 'no stream cap: no deltas');
});

test('tool calls go back as the round answer', async () => {
  const daemon = await fake();
  await harness(daemon, { sample: { caps: { tools: true }, run: async () => ({ text: '', stop: 'tools', toolCalls: [{ id: 't1', name: 'lookup', input: { q: 'x' } }] }) } });
  const result = await daemon.sample({ tools: [{ name: 'lookup', description: 'Looks up.' }] }).result;
  assert.deepEqual(result, { text: '', stop: 'tools', toolCalls: [{ id: 't1', name: 'lookup', input: { q: 'x' } }] });
});

test('deltas are forwarded in order with the round id, before the answer', async () => {
  const daemon = await fake();
  await harness(daemon, {
    sample: {
      caps: { stream: true },
      run: async (_round, { onText }) => {
        for (const part of ['Hel', '', 'lo', ' there']) onText(part);
        return { text: 'Hello there', stop: 'end' };
      },
    },
  });
  const round = daemon.sample({ id: 'r-s' });
  assert.equal((await round.result).text, 'Hello there');
  assert.deepEqual(round.deltas, ['Hel', 'lo', ' there'], 'empty deltas are dropped');
  assert.deepEqual(daemon.sampleDeltas, [{ id: 'r-s', text: 'Hel' }, { id: 'r-s', text: 'lo' }, { id: 'r-s', text: ' there' }]);
  const order = daemon.calls.filter((c) => c.method === 'sample.delta').length;
  assert.equal(order, 3);
});

test('no deltas without caps.stream', async () => {
  const daemon = await fake();
  await harness(daemon, {
    sample: {
      caps: { stream: false },
      run: async (_round, { onText }) => {
        onText('a');
        onText('b');
        return { text: 'ab', stop: 'end' };
      },
    },
  });
  const round = daemon.sample();
  assert.equal((await round.result).text, 'ab');
  await sleep(30);
  assert.deepEqual(daemon.sampleDeltas, []);
});

test('sample.cancel aborts the signal, and no answer follows', async () => {
  const daemon = await fake();
  const { sample, runs } = controlled();
  await harness(daemon, { sample });
  const round = daemon.sample({ id: 'r-c' });
  const run = await until(() => runs.get('r-c'));
  run.context.onText('part');
  await until(() => round.deltas.length === 1);
  round.cancel();
  await assert.rejects(round.result, (error: FakeCallError) => error.code === 'cancelled');
  await until(() => run.context.signal.aborted);
  // A run that ignores the abort and finishes anyway: its answer and its text are not sent.
  run.context.onText('late');
  run.finish('too late');
  await sleep(50);
  assert.equal(round.answers, 0, 'nothing answers a cancelled round');
  assert.deepEqual(round.deltas, ['part']);
});

test('a run that resolves after its cancel is not answered either', async () => {
  const daemon = await fake();
  let release: (() => void) | undefined;
  let aborted = false;
  await harness(daemon, {
    sample: {
      caps: {},
      run: (_round, { signal }) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => (aborted = true));
          release = () => resolve({ text: 'done', stop: 'end' });
        }),
    },
  });
  const round = daemon.sample();
  await until(() => release);
  round.cancel();
  await until(() => aborted);
  release!();
  await sleep(50);
  assert.equal(round.answers, 0);
});

test('a dropped connection aborts every running round', async () => {
  const daemon = await fake();
  const { sample, runs } = controlled();
  const h = await harness(daemon, { sample });
  daemon.sample({ id: 'r-d1' });
  daemon.sample({ id: 'r-d2' });
  await until(() => runs.size === 2);
  daemon.drop();
  await until(() => runs.get('r-d1')!.context.signal.aborted && runs.get('r-d2')!.context.signal.aborted);
  await until(() => h.connected);
  // A round with the same id on the new connection runs anew.
  runs.clear();
  const again = daemon.sample({ id: 'r-d1' });
  (await until(() => runs.get('r-d1'))).finish('fresh');
  assert.equal((await again.result).text, 'fresh');
});

test('close aborts running rounds', async () => {
  const daemon = await fake();
  const { sample, runs } = controlled();
  const h = await harness(daemon, { sample });
  daemon.sample({ id: 'r-x' });
  const run = await until(() => runs.get('r-x'));
  h.close();
  await until(() => run.context.signal.aborted);
});

test('a thrown code maps to data.code: rate_limited, unavailable, not_granted, session_expired, prompt_too_large; anything else is error', async () => {
  const daemon = await fake();
  await harness(daemon, {
    sample: {
      caps: {},
      run: async (round) => {
        const said = round.turns[0]!.role === 'user' ? round.turns[0]!.content : '';
        if (said === 'plain') throw new Error('socket hang up');
        if (said === 'bad') return { text: 42, stop: 'end' } as never;
        throw Object.assign(new Error(`refused: ${said}`), { code: said });
      },
    },
  });
  for (const code of ['rate_limited', 'unavailable', 'not_granted', 'session_expired', 'prompt_too_large']) {
    await assert.rejects(daemon.sample({ turns: [{ role: 'user', content: code }] }).result, (error: FakeCallError) => {
      assert.equal(error.code, code);
      assert.equal(error.rpcCode, RPC_ERRORS.server);
      assert.equal(error.message, `refused: ${code}`);
      return true;
    });
  }
  for (const said of ['plain', 'over_quota', 'bad']) {
    await assert.rejects(daemon.sample({ turns: [{ role: 'user', content: said }] }).result, (error: FakeCallError) => error.code === 'error');
  }
});

test('a malformed or duplicate round is invalid_argument', async () => {
  const daemon = await fake();
  const { sample, runs } = controlled();
  await harness(daemon, { sample });
  await assert.rejects(daemon.sample({ turns: 'hi' as never }).result, (error: FakeCallError) => error.code === 'invalid_argument');
  daemon.sample({ id: 'dup' });
  await until(() => runs.get('dup'));
  await assert.rejects(daemon.sample({ id: 'dup' }).result, (error: FakeCallError) => error.code === 'invalid_argument');
});

test('two rounds run at once: their deltas interleave under their own ids and each gets its own answer', async () => {
  const daemon = await fake();
  const { sample, runs } = controlled();
  await harness(daemon, { sample });
  const one = daemon.sample({ id: 'r-1' });
  const two = daemon.sample({ id: 'r-2' });
  const a = await until(() => runs.get('r-1'));
  const b = await until(() => runs.get('r-2'));
  a.context.onText('a1');
  b.context.onText('b1');
  a.context.onText('a2');
  b.context.onText('b2');
  await until(() => daemon.sampleDeltas.length === 4);
  assert.deepEqual(daemon.sampleDeltas.map((d) => `${d.id}:${d.text}`), ['r-1:a1', 'r-2:b1', 'r-1:a2', 'r-2:b2']);
  // The second finishes first; cancelling one leaves the other alone.
  b.finish('B');
  assert.equal((await two.result).text, 'B');
  one.cancel();
  await until(() => a.context.signal.aborted);
  assert.equal(b.context.signal.aborted, false);
  assert.deepEqual(one.deltas, ['a1', 'a2']);
  assert.deepEqual(two.deltas, ['b1', 'b2']);
});
