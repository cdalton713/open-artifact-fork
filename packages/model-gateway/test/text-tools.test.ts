import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { SampleToolCall, SampleUsageRecord, SampleWireOptions } from '@openartifactsai/protocol';
import {
  createKeyProvider,
  emulateTools,
  ModelGateway,
  parseToolReply,
  SampleFailure,
  toolReplyOpening,
  toolResultsText,
  type GatewayCall,
  type GatewayHost,
  type ModelProvider,
  type RoundRequest,
  type RoundResult,
} from '../src/index.ts';
import { startFakeModel, type FakeModelServer, type FakeRequest } from '../testing/fake-model.ts';

const fence = '```';
const block = (json: string): string => `${fence}tool_calls\n${json}\n${fence}`;

// ---- the parser ---------------------------------------------------------------------------------------------------

test('parser: a well-formed block, with surrounding whitespace', () => {
  const parsed = parseToolReply(`\n  ${block('[{"name": "count", "input": {"status": "open"}}, {"name": "list", "input": {}}]')}\n\n`);
  assert.deepEqual(parsed, {
    calls: [
      { name: 'count', input: { status: 'open' } },
      { name: 'list', input: {} },
    ],
    prose: '',
  });
});

test('parser: tolerated slips', () => {
  // A prose line before the block.
  assert.deepEqual(parseToolReply(`Let me check that:\n${block('[{"name": "count", "input": {}}]')}`), { calls: [{ name: 'count', input: {} }], prose: 'Let me check that:' });
  // No closing fence.
  assert.deepEqual(parseToolReply(`${fence}tool_calls\n[{"name": "count", "input": {}}]`)?.calls, [{ name: 'count', input: {} }]);
  // One object instead of an array, and no input at all.
  assert.deepEqual(parseToolReply(block('{"name": "count"}'))?.calls, [{ name: 'count', input: {} }]);
  // Trailing commas (a comma inside a string stays).
  assert.deepEqual(parseToolReply(block('[{"name": "find", "input": {"q": "a,]",},},]'))?.calls, [{ name: 'find', input: { q: 'a,]' } }]);
  // All on one line, a longer fence, another case, `arguments` as a JSON string.
  assert.deepEqual(parseToolReply('````TOOL-CALLS [{"name": "find", "arguments": "{\\"q\\": 1}"}]````')?.calls, [{ name: 'find', input: { q: 1 } }]);
  // Text after the closing fence is kept as prose.
  assert.equal(parseToolReply(`${block('[{"name": "count"}]')}\nThen I will answer.`)?.prose, 'Then I will answer.');
});

test('parser: look-alikes are not tool blocks', () => {
  for (const reply of [
    `${fence}json\n[{"name": "count", "input": {}}]\n${fence}`,
    'Here is the data:\n```json\n{"name": "count"}\n```',
    '[{"name": "count", "input": {}}]',
    `${fence}tool_callsx\n[{"name": "count"}]\n${fence}`,
    `${fence}tool_calls\n[{"name": "count", "input": {}\n${fence}`, // invalid JSON
    block('[]'),
    block('[{"input": {}}]'), // no name
    block('"count"'),
    `First line.\nSecond line.\n${block('[{"name": "count"}]')}`, // more than one line before it
    `${'x'.repeat(200)}\n${block('[{"name": "count"}]')}`, // a long line before it
    'Plain answer.',
  ]) {
    assert.equal(parseToolReply(reply), null, reply);
  }
});

test('parser: an unknown name or a non-object input still parses (the wrapper answers it)', () => {
  assert.deepEqual(parseToolReply(block('[{"name": "nope", "input": {}}, {"name": "count", "input": [1]}]'))?.calls, [
    { name: 'nope', input: {} },
    { name: 'count', input: [1] },
  ]);
});

test('opening: decided by the first characters in the common case', () => {
  assert.equal(toolReplyOpening(''), 'maybe');
  assert.equal(toolReplyOpening('  \n'), 'maybe');
  assert.equal(toolReplyOpening('`'), 'maybe');
  assert.equal(toolReplyOpening('```tool_'), 'maybe');
  assert.equal(toolReplyOpening('```tool_calls\n'), 'yes');
  assert.equal(toolReplyOpening('```json'), 'no');
  assert.equal(toolReplyOpening('```\ncode'), 'no');
  assert.equal(toolReplyOpening('# Title\nBody'), 'no');
  assert.equal(toolReplyOpening('Short lead'), 'maybe');
  assert.equal(toolReplyOpening('Short lead:\n```tool_calls '), 'yes');
  assert.equal(toolReplyOpening('x'.repeat(161)), 'no');
});

test('tool results: compact blocks, error flag, fences longer than the content', () => {
  const calls: SampleToolCall[] = [
    { id: 'a', name: 'count', input: { status: 'open' } },
    { id: 'b', name: 'show', input: {} },
  ];
  const text = toolResultsText(calls, [
    { id: 'a', content: '3' },
    { id: 'b', content: 'Error: has ``` inside', isError: true },
  ]);
  assert.match(text, /^Results of your tool calls/);
  assert.match(text, /```tool_result count \{"status":"open"\}\n3\n```/);
  assert.match(text, /````tool_result show \{\} error\nError: has ``` inside\n````/);
});

// ---- the hold-back ------------------------------------------------------------------------------------------------

/** A source without tools that streams each round's deltas from a list. */
function plainSource(rounds: string[][]): ModelProvider & { requests: RoundRequest[] } {
  const requests: RoundRequest[] = [];
  return {
    requests,
    describe: () => ({ label: 'Plain', host: '', tiers: ['default'], images: false, tools: false, stream: true }),
    async round(request, onDelta): Promise<RoundResult> {
      requests.push(structuredClone(request));
      const deltas = rounds[requests.length - 1] ?? ['ok'];
      for (const delta of deltas) onDelta(delta);
      return { text: deltas.join(''), stop: 'end', model: request.model, native: { raw: deltas.join('') } };
    },
  };
}

const tools = [{ name: 'count', description: 'Counts the items.', inputSchema: { type: 'object' as const, properties: { status: { type: 'string' } } } }];
const request = (extra: Partial<RoundRequest> = {}): RoundRequest => ({ system: 'S', turns: [{ role: 'user', content: 'q' }], model: 'm', maxOutputTokens: 100, tools, ...extra });

async function roundOf(deltas: string[], extra: Partial<RoundRequest> = {}): Promise<{ result: RoundResult; seen: string[]; inner: RoundRequest }> {
  const source = plainSource([deltas]);
  const seen: string[] = [];
  const result = await emulateTools(source).round(request(extra), (d) => d && seen.push(d), new AbortController().signal);
  return { result, seen, inner: source.requests[0]! };
}

test('hold-back: a plain answer streams, and the deltas add up', async () => {
  const { result, seen, inner } = await roundOf(['Th', 'ere are', ' 3.\nMore', ' text.']);
  assert.equal(result.stop, 'end');
  assert.equal(result.text, 'There are 3.\nMore text.');
  assert.equal(seen.join(''), result.text);
  // Released once the first line could no longer lead into a block.
  assert.deepEqual(seen, ['There are 3.\nMore', ' text.']);
  // No native tools went down; the protocol is in the system prompt.
  assert.equal(inner.tools, undefined);
  assert.equal(inner.lastRound, undefined);
  assert.match(inner.system, /^S\n\n/);
  assert.match(inner.system, /```tool_calls/);
  assert.match(inner.system, /count: Counts the items\./);
});

test('hold-back: an answer that opens with a fence of another kind flows at once', async () => {
  const { seen } = await roundOf(['```js', '\nx()\n```']);
  assert.deepEqual(seen, ['```js', '\nx()\n```']);
});

test('hold-back: a tool block streams nothing', async () => {
  const { result, seen } = await roundOf(['``', '`tool', '_calls\n[{"name": "count", ', '"input": {"status": "open"}}]\n', '```']);
  assert.deepEqual(seen, []);
  assert.equal(result.stop, 'tools');
  assert.equal(result.text, '');
  assert.equal(result.toolCalls?.length, 1);
  assert.deepEqual(result.toolCalls![0]!.input, { status: 'open' });
  assert.match(result.toolCalls![0]!.id, /^text_/);
});

test('hold-back: a reply that starts like a block but is not one is flushed intact', async () => {
  const reply = ['```tool_calls\n', 'I cannot decide which tool', ' to use.\n```'];
  const { result, seen } = await roundOf(reply);
  assert.equal(result.stop, 'end');
  assert.equal(result.text, reply.join(''));
  assert.equal(seen.join(''), reply.join(''));
});

test('hold-back: held text keeps the idle deadline alive with empty deltas', async () => {
  const source = plainSource([['```tool_calls\n', '[{"name": "count"}]', '\n```']]);
  const all: string[] = [];
  await emulateTools(source).round(request(), (d) => all.push(d), new AbortController().signal);
  assert.deepEqual(all, ['', '', '']);
});

test('the last round: no calls invited, and a block anyway is dropped like a native one', async () => {
  const { result, inner } = await roundOf([block('[{"name": "count"}]')], { lastRound: true });
  assert.match(inner.system, /no longer available/);
  assert.doesNotMatch(inner.system, /reply with ONLY this block/);
  assert.equal(result.stop, 'tools');
  assert.equal(result.text, '');
});

test('history: assistant replies replay as written (with their native), results come back as user text', async () => {
  const source = plainSource([[block('[{"name": "count", "input": {}}, {"name": "nope"}]')], ['Done.']]);
  const wrapped = emulateTools(source);
  const first = await wrapped.round(request(), () => {}, new AbortController().signal);
  const [a, b] = first.toolCalls!;
  const turns: RoundRequest['turns'] = [
    { role: 'user', content: 'q' },
    { role: 'assistant', content: first.text, toolCalls: first.toolCalls!, native: first.native },
    // The page's results (for the rejected call too, when the screen was bypassed).
    { role: 'tool', results: [{ id: a!.id, content: '3' }, { id: b!.id, content: 'page said something' }] },
  ];
  await wrapped.round(request({ turns }), () => {}, new AbortController().signal);
  const sent = source.requests[1]!.turns;
  assert.deepEqual(sent.map((t) => t.role), ['user', 'assistant', 'user']);
  assert.equal(sent[1]!.role === 'assistant' && sent[1]!.content, block('[{"name": "count", "input": {}}, {"name": "nope"}]'));
  assert.deepEqual(sent[1]!.role === 'assistant' && sent[1]!.native, { raw: block('[{"name": "count", "input": {}}, {"name": "nope"}]') });
  assert.ok(sent.every((t) => t.role !== 'assistant' || !t.toolCalls));
  const results = sent[2]!.role === 'user' ? sent[2]!.content : '';
  assert.match(results, /```tool_result count \{\}\n3\n```/);
  assert.match(results, /```tool_result nope \{\} error\nError: no tool named "nope"; this call offers: count\./);
});

// ---- through the gateway, against the fake server ---------------------------------------------------------------

let fake: FakeModelServer;
before(async () => {
  fake = await startFakeModel();
});
after(async () => {
  await fake.close();
});

const models = { default: 'fake-default' };
let records: SampleUsageRecord[] = [];
const plainKeySource = () => createKeyProvider('openai', { baseUrl: fake.baseUrls.openai, apiKey: 'k', models, tools: false });
const host: GatewayHost = {
  authorize: async () => ({ ref: 'plain', provider: plainKeySource(), models }),
  preview: () => ({ ref: 'plain', provider: plainKeySource(), models }),
  record: (record) => records.push(record),
};
let gateway: ModelGateway;
beforeEach(() => {
  gateway = new ModelGateway({ host });
  records = [];
  fake.handle(null);
});

const pageTools = [
  { name: 'count', description: 'Counts the items with a status.', inputSchema: { type: 'object' as const, properties: { status: { type: 'string' } } } },
  { name: 'total', description: 'Adds the prices.' },
];

function call(input: string, options: SampleWireOptions, extra: Partial<GatewayCall> = {}): GatewayCall & { deltas: string[]; ran: SampleToolCall[][] } {
  const deltas: string[] = [];
  const ran: SampleToolCall[][] = [];
  return {
    context: { artifactId: 'art', typeId: 'page', imagesDeclared: false },
    input,
    modelTier: 'default',
    options: { tools: pageTools, ...options },
    onDelta: (d) => deltas.push(d),
    runTools: async (calls) => {
      ran.push(calls);
      return calls.map((c) => ({ id: c.id, content: c.name === 'count' ? '3' : '12.50' }));
    },
    signal: new AbortController().signal,
    deltas,
    ran,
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

const systemOf = (request: FakeRequest): string => request.body.messages[0].content;
const lastUserOf = (request: FakeRequest): string => request.body.messages.filter((m: { role: string }) => m.role === 'user').at(-1).content;

test('gateway: limits offer tools for a source without native ones', async () => {
  const limits = await gateway.limits({ artifactId: 'art', typeId: 'page', imagesDeclared: false });
  assert.deepEqual(limits.tools, { maxCount: 16 });
});

test('gateway: one tool round, then the answer; marked emulatedTools', async () => {
  fake.script({ text: ['```tool', '_calls\n[{"name": "count", "input": {"status": "open"}}]\n```'] }, { text: ['There are ', '3 open.'] });
  const sent = fake.requests.length;
  const c = call('How many are open?', {});
  const result = await gateway.sample(c);
  assert.equal(result.text, 'There are 3 open.');
  // One short line could still lead into a block until the reply ends, so it arrives whole.
  assert.deepEqual(c.deltas, ['There are 3 open.']);
  assert.deepEqual(c.ran.map((calls) => calls.map((x) => [x.name, x.input])), [[['count', { status: 'open' }]]]);
  const [first, second] = fake.requests.slice(sent);
  assert.equal(first!.body.tools, undefined);
  assert.match(systemOf(first!), /```tool_calls/);
  assert.deepEqual(second!.body.messages.map((m: { role: string }) => m.role), ['system', 'user', 'assistant', 'user']);
  assert.match(second!.body.messages[2].content, /^```tool_calls/);
  assert.match(lastUserOf(second!), /```tool_result count \{"status":"open"\}\n3\n```/);
  assert.equal(records.at(-1)!.code, 'ok');
  assert.equal(records.at(-1)!.rounds, 2);
  assert.equal(records.at(-1)!.emulatedTools, true);
});

test('gateway: two calls in one block run together', async () => {
  fake.script({ text: block('[{"name": "count", "input": {"status": "open"}}, {"name": "total", "input": {}}]') }, { text: '3 open, 12.50 in all.' });
  const c = call('Summary?', {});
  assert.equal((await gateway.sample(c)).text, '3 open, 12.50 in all.');
  assert.deepEqual(c.ran.map((calls) => calls.map((x) => x.name)), [['count', 'total']]);
  const results = lastUserOf(fake.requests.at(-1)!);
  assert.ok(results.indexOf('tool_result count') < results.indexOf('tool_result total'));
});

test('gateway: an unknown tool gets an error result, never reaches the page, and the model recovers', async () => {
  fake.script({ text: block('[{"name": "lookup", "input": {}}]') }, { text: block('[{"name": "count", "input": "open"}, {"name": "count", "input": {"status": "open"}}]') }, { text: 'Recovered: 3.' });
  const c = call('How many?', {});
  assert.equal((await gateway.sample(c)).text, 'Recovered: 3.');
  // The page saw only the good call.
  assert.deepEqual(c.ran.map((calls) => calls.map((x) => x.input)), [[{ status: 'open' }]]);
  const second = lastUserOf(fake.requests.at(-2)!);
  assert.match(second, /tool_result lookup \{\} error\nError: no tool named "lookup"; this call offers: count, total\./);
  const third = lastUserOf(fake.requests.at(-1)!);
  assert.match(third, /tool_result count \{\} error\nError: the input must be a JSON object/);
  assert.match(third, /tool_result count \{"status":"open"\}\n3/);
  assert.equal(records.at(-1)!.rounds, 3);
});

test('gateway: the last round says tools are gone; an answer there ends the call', async () => {
  const sent = fake.requests.length;
  fake.handle((request) => (/no longer available/.test(systemOf(request)) ? { text: 'Best guess: 3.' } : { text: block('[{"name": "count", "input": {}}]') }));
  const result = await gateway.sample(call('Count forever', {}));
  assert.equal(result.text, 'Best guess: 3.');
  const requests = fake.requests.slice(sent);
  assert.equal(requests.length, 7);
  assert.deepEqual(requests.map((r) => /no longer available/.test(systemOf(r))), [false, false, false, false, false, false, true]);
});

test('gateway: a tool block on the last round is dropped as a native call would be (empty_completion)', async () => {
  fake.handle(() => ({ text: block('[{"name": "count", "input": {}}]') }));
  const c = call('Count forever', {});
  assert.equal((await failureOf(gateway.sample(c))).code, 'empty_completion');
  assert.deepEqual(c.deltas, []);
  assert.equal(c.ran.length, 6);
  assert.equal(records.at(-1)!.emulatedTools, true);
});

test('gateway: json with tools reads the final answer', async () => {
  fake.script({ text: block('[{"name": "count", "input": {"status": "open"}}]') }, { text: '{"open": 3}' });
  const result = await gateway.sample(call('json please', { format: 'json' }));
  assert.equal(result.text, '{"open": 3}');
});

test('gateway: cancel while the page runs the tools', async () => {
  fake.script({ text: block('[{"name": "count", "input": {}}]') });
  const controller = new AbortController();
  const c = call('slow tools', {}, {
    signal: controller.signal,
    runTools: () => {
      setTimeout(() => controller.abort(), 5);
      return new Promise(() => {});
    },
  });
  const failure = await failureOf(gateway.sample(c));
  assert.equal(failure.code, 'cancelled');
  assert.deepEqual(c.deltas, []);
  assert.equal(records.at(-1)!.code, 'cancelled');
  assert.equal(records.at(-1)!.emulatedTools, true);
});

test('gateway: a call without tools on such a source is not emulated', async () => {
  fake.script({ text: 'Plain.' });
  const c = call('hi', { tools: undefined, cache: false });
  assert.equal((await gateway.sample(c)).text, 'Plain.');
  assert.doesNotMatch(systemOf(fake.requests.at(-1)!), /tool_calls/);
  assert.equal(records.at(-1)!.emulatedTools, undefined);
});
