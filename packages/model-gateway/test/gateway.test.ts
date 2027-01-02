import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { SampleUsageRecord, SampleWireOptions } from '@openartifactsai/protocol';
import { compactUsage, createKeyProvider, ModelGateway, SampleFailure, startOfDay, UsageBook, type GatewayCall, type GatewayHost, type ModelProvider, type ResolvedSource } from '../src/index.ts';
import { startFakeModel, type FakeModelServer } from '../testing/fake-model.ts';

let fake: FakeModelServer;
before(async () => {
  fake = await startFakeModel();
});
after(async () => {
  await fake.close();
});

const models = { default: 'fake-default', quick: 'fake-quick' };
let records: SampleUsageRecord[] = [];
let consent: 'allow' | 'deny' = 'allow';
let asked = 0;

function sourceOf(): ResolvedSource {
  return { ref: 'fake', provider: createKeyProvider('openai', { baseUrl: fake.baseUrls.openai, apiKey: 'k', models }), models, allowModels: ['named-model'] };
}

const host: GatewayHost = {
  async authorize(_context, _call, onWait) {
    asked++;
    onWait();
    if (consent === 'deny') throw new SampleFailure('not_granted', 'The person declined.');
    return sourceOf();
  },
  preview: () => sourceOf(),
  record: (record) => records.push(record),
};

let gateway: ModelGateway;
beforeEach(() => {
  gateway = new ModelGateway({ host });
  records = [];
  consent = 'allow';
  asked = 0;
  fake.handle(null);
});

function call(input: GatewayCall['input'], options: SampleWireOptions = {}, extra: Partial<GatewayCall> = {}): GatewayCall & { deltas: string[]; waits: string[] } {
  const deltas: string[] = [];
  const waits: string[] = [];
  return {
    context: { artifactId: 'art', typeId: 'page', imagesDeclared: false },
    input,
    modelTier: 'default',
    options,
    onDelta: (d) => deltas.push(d),
    onWait: (why) => waits.push(why),
    signal: new AbortController().signal,
    deltas,
    waits,
    ...extra,
  };
}

async function failureOf(promise: Promise<unknown>): Promise<SampleFailure> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof SampleFailure);
    return error;
  }
  assert.fail('expected a failure');
}

test('a call: consent, the answer, a usage record', async () => {
  fake.script({ text: ['Hi', '!'], usage: { input: 7, output: 2 } });
  const c = call('Say hi');
  const result = await gateway.sample(c);
  assert.deepEqual(result, { text: 'Hi!', truncated: false, modelTierApplied: 'default' });
  assert.deepEqual(c.deltas, ['Hi', '!']);
  assert.deepEqual(c.waits, ['consent']);
  assert.equal(records.length, 1);
  assert.equal(records[0]!.code, 'ok');
  assert.equal(records[0]!.tokens, 'exact');
  assert.equal(records[0]!.input, 7);
  assert.equal(records[0]!.rounds, 1);
  // Only the framing is the system prompt.
  assert.match(fake.requests.at(-1)!.body.messages[0].content, /web page/);
});

test('checks fail before anyone is asked or anything is sent', async () => {
  const sent = fake.requests.length;
  assert.equal((await failureOf(gateway.sample(call('')))).code, 'invalid_request');
  assert.equal((await failureOf(gateway.sample(call('x'.repeat(262_145))))).code, 'prompt_too_large');
  assert.equal((await failureOf(gateway.sample(call('x', { images: [{ mediaType: 'image/png' as const, data: 'AA==' }] })))).code, 'images_unavailable');
  assert.equal((await failureOf(gateway.sample(call('x', { tools: [{ name: 't', description: 'd' }] })))).code, 'tools_unavailable');
  assert.equal((await failureOf(gateway.sample(call('x', { cache: { gcTime: -1 } })))).code, 'invalid_request');
  assert.equal((await failureOf(gateway.sample({ ...call('x'), modelTier: 'huge' as 'default' }))).code, 'invalid_request');
  assert.equal(asked, 0);
  assert.equal(fake.requests.length, sent);
  assert.equal(records.length, 0);
});

test('a declined call is not_granted and sends nothing', async () => {
  consent = 'deny';
  const sent = fake.requests.length;
  assert.equal((await failureOf(gateway.sample(call('x')))).code, 'not_granted');
  assert.equal(fake.requests.length, sent);
});

test('the cache replays an answer; refresh skips it once; cache:false never stores', async () => {
  fake.script({ text: 'one' }, { text: 'two' }, { text: 'three' }, { text: 'four' });
  assert.equal((await gateway.sample(call('q'))).text, 'one');
  const replay = call('q');
  assert.equal((await gateway.sample(replay)).text, 'one');
  assert.deepEqual(replay.deltas, ['one']);
  assert.equal(records.at(-1)!.cached, true);
  assert.equal((await gateway.sample(call('q', { cache: { gcTime: 60_000, refresh: true } }))).text, 'two');
  assert.equal((await gateway.sample(call('q'))).text, 'two');
  assert.equal((await gateway.sample(call('q', { cache: false }))).text, 'three');
  assert.equal((await gateway.sample(call('q'))).text, 'two');
  assert.equal((await gateway.sample(call('other'))).text, 'four');
});

test('identical calls at once share one request', async () => {
  fake.script({ text: ['sha', 'red'], chunkDelayMs: 30 });
  const sent = fake.requests.length;
  const a = call('same');
  const b = call('same');
  const [ra, rb] = await Promise.all([gateway.sample(a), gateway.sample(b)]);
  assert.equal(ra.text, 'shared');
  assert.equal(rb.text, 'shared');
  assert.equal(b.deltas.join(''), 'shared');
  assert.equal(fake.requests.length, sent + 1);
});

test('a call made right after an identical one was cancelled gets its own answer, not the cancel', async () => {
  // A source that takes a moment to stop once aborted, like a command line waiting for its process to exit.
  let rounds = 0;
  const slowToStop: ModelProvider = {
    describe: () => ({ label: 'Slow to stop', host: '', tiers: ['default'], images: false, tools: true, stream: false }),
    round: (_request, onDelta, signal) =>
      new Promise((resolve, reject) => {
        const n = ++rounds;
        const answer = setTimeout(() => {
          onDelta(`answer ${n}`);
          resolve({ text: `answer ${n}`, stop: 'end', model: 'slow' });
        }, 100);
        signal.addEventListener('abort', () => {
          clearTimeout(answer);
          setTimeout(() => reject(new SampleFailure('cancelled', 'Stopped.')), 50);
        }, { once: true });
      }),
  };
  const source: ResolvedSource = { ref: 'slow', provider: slowToStop, models: { default: 'slow' } };
  const slow = new ModelGateway({ host: { authorize: async () => source, preview: () => source, record: () => {} } });
  const controller = new AbortController();
  const first = slow.sample(call('same', {}, { signal: controller.signal }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  // The page stops the call and asks the same thing at once (a React effect running again, Stop then Ask).
  controller.abort();
  const second = slow.sample(call('same'));
  assert.equal((await failureOf(first)).code, 'cancelled');
  assert.deepEqual(await second, { text: 'answer 2', truncated: false, modelTierApplied: 'default' });
});

test('json: an unreadable reply is invalid_json with the raw text, and is not cached', async () => {
  fake.script({ text: 'not json at all' }, { text: '```json\n{"a":1}\n```' });
  const failure = await failureOf(gateway.sample(call('give json', { format: 'json' })));
  assert.equal(failure.code, 'invalid_json');
  assert.equal(failure.text, 'not json at all');
  assert.match(fake.requests.at(-1)!.body.messages[0].content, /one JSON value only/);
  const ok = await gateway.sample(call('give json', { format: 'json' }));
  assert.equal(ok.text, '```json\n{"a":1}\n```');
});

test('json: a truncated reply is invalid_json', async () => {
  fake.script({ text: '{"a":', stop: 'length' });
  assert.equal((await failureOf(gateway.sample(call('json please', { format: 'json', cache: false })))).code, 'invalid_json');
});

test('a named model answers only when allowed, and falls back to its tier when missing', async () => {
  fake.script({ text: 'named' });
  const named = await gateway.sample(call('a', { model: 'named-model', cache: false }));
  assert.deepEqual(named, { text: 'named', truncated: false, modelTierApplied: 'default', modelApplied: 'named-model' });
  assert.equal(fake.requests.at(-1)!.model, 'named-model');
  fake.script({ status: 404 }, { text: 'fallback' });
  const fallback = await gateway.sample(call('b', { model: 'named-model', cache: false }));
  assert.deepEqual(fallback, { text: 'fallback', truncated: false, modelTierApplied: 'default' });
  assert.equal(fake.requests.at(-1)!.model, 'fake-default');
  fake.script({ text: 'tier' });
  await gateway.sample({ ...call('c', { model: 'not-allowed', cache: false }), modelTier: 'quick' });
  assert.equal(fake.requests.at(-1)!.model, 'fake-quick');
});

test('tools run through the page and the answer is never cached', async () => {
  fake.script({ toolCalls: [{ id: 't1', name: 'count', input: {} }] }, { text: 'There are 3.' }, { toolCalls: [{ id: 't2', name: 'count', input: {} }] }, { text: 'Still 3.' });
  const tools = [{ name: 'count', description: 'Counts the items.' }];
  const runTools: GatewayCall['runTools'] = async (calls) => calls.map((c) => ({ id: c.id, content: '3' }));
  assert.equal((await gateway.sample(call('how many?', { tools }, { runTools }))).text, 'There are 3.');
  assert.equal((await gateway.sample(call('how many?', { tools }, { runTools }))).text, 'Still 3.');
  assert.equal(records.at(-1)!.rounds, 2);
});

test('cancel: the request is aborted, the record says cancelled', async () => {
  fake.script({ text: ['a', 'b', 'c', 'd'], chunkDelayMs: 50 });
  const controller = new AbortController();
  const c = call('slow', { cache: false }, { signal: controller.signal });
  c.onDelta = () => controller.abort();
  const failure = await failureOf(gateway.sample(c));
  assert.equal(failure.code, 'cancelled');
  assert.equal(records.at(-1)!.code, 'cancelled');
});

test('the third call at once waits its turn', async () => {
  fake.handle(() => ({ text: 'x', chunkDelayMs: 40 }));
  const calls = [call('1', { cache: false }), call('2', { cache: false }), call('3', { cache: false })];
  await Promise.all(calls.map((c) => gateway.sample(c)));
  assert.deepEqual(calls.map((c) => c.waits), [['consent'], ['consent'], ['consent', 'turn']]);
});

test('limits come from the source the host would use', async () => {
  const limits = await gateway.limits({ artifactId: 'art', typeId: 'page', imagesDeclared: true });
  assert.deepEqual(limits.modelTiers, ['quick', 'default']);
  assert.equal(limits.images?.maxCount, 4);
  assert.deepEqual(limits.tools, { maxCount: 16 });
  const none = new ModelGateway({ host: { ...host, preview: () => null } });
  assert.deepEqual(await none.limits({ artifactId: 'art', typeId: 'page', imagesDeclared: true }), { maxPromptBytes: 262_144 });
});

test("a source with the person's key has a daily limit over every artifact; a call refused by it sends nothing", async () => {
  let keyed = true;
  gateway = new ModelGateway({ host: { ...host, authorize: async () => ({ ...sourceOf(), keyed }) }, perSourcePerDay: () => 2 });
  const from = (artifactId: string, input: string) => gateway.sample(call(input, { cache: false }, { context: { artifactId, typeId: 'page', imagesDeclared: false } }));
  await from('art-1', 'one');
  await from('art-2', 'two');
  const before = fake.requests.length;
  const failure = await failureOf(from('art-3', 'three'));
  assert.equal(failure.code, 'rate_limited');
  assert.match(failure.message, /2 model calls for today.*Settings/);
  assert.equal(fake.requests.length, before);
  assert.deepEqual(records.map((r) => r.sent), [true, true, false]);
  keyed = false;
  await from('art-3', 'an agent app of the person has no such limit');
});

test('a source whose key has still to be read is asked for it once the person allowed the call; one that has none sends nothing', async () => {
  let prepared = 0;
  const source = { ...sourceOf(), prepare: async () => (prepared++, sourceOf()) };
  gateway = new ModelGateway({ host: { ...host, authorize: async (...asked) => (await host.authorize(...asked), source) } });
  consent = 'deny';
  assert.equal((await failureOf(gateway.sample(call('Hi')))).code, 'not_granted');
  assert.equal(prepared, 0);
  consent = 'allow';
  await gateway.sample(call('Hi'));
  assert.equal(prepared, 1);
  const before = fake.requests.length;
  gateway = new ModelGateway({ host: { ...host, authorize: async () => ({ ...source, prepare: async () => ({ ...sourceOf(), problem: new SampleFailure('session_expired', 'Enter the key again.') }) }) } });
  assert.equal((await failureOf(gateway.sample(call('Hi')))).message, 'Enter the key again.');
  assert.equal(fake.requests.length, before);
});

test("today's calls are counted from the usage records, also once older ones were summed up; yesterday's are not", () => {
  const noon = new Date(2026, 10, 28, 12).getTime();
  const at = (ms: number, extra: Partial<SampleUsageRecord> = {}): SampleUsageRecord => ({ at: new Date(ms).toISOString(), artifactId: `art_${ms % 7}`, provider: 'a', model: 'm', tokens: 'exact', ms: 1, code: 'ok', rounds: 1, sent: true, ...extra });
  const kept = [
    ...Array.from({ length: 5 }, (_, i) => at(noon - 24 * 3_600_000 + i)),
    ...Array.from({ length: 40 }, (_, i) => at(noon + i)),
    at(noon + 50, { provider: 'b' }),
    at(noon + 51, { sent: false, code: 'rate_limited' }),
    at(noon + 52, { kind: 'image' }),
    at(noon + 53, { sent: true, code: 'upstream_error' }),
  ];
  const book = (records: SampleUsageRecord[]) =>
    new (class extends UsageBook {
      protected override load(): SampleUsageRecord[] {
        return records;
      }
    })({ now: () => noon + 1000 });
  const day = startOfDay(noon);
  for (const records of [kept, compactUsage(kept, noon + 1000, { maxRecords: 10 })]) {
    const usage = book(records);
    assert.equal(usage.sourceCounter().count('a', day), 41);
    assert.equal(usage.sourceCounter().count('b', day), 1);
    assert.equal(usage.sourceCounter('image').count('a', day), 1);
  }
});
