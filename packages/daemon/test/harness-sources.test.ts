/**
 * The agent apps as model sources (`models/harness-sources.ts`, `models/mcp-sampling.ts`), without a daemon: one entry
 * per app with its best way (adapter, then MCP, then command line), why one cannot answer, the order (the owner's app,
 * then the apps that opened a view, then the rest), an adapter's round (deltas, keepalives, refusal codes, a last
 * round that still calls tools), and MCP sampling's request and answer shapes.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type { HarnessProfile, HarnessSampleCreateParams, HarnessSampleCreateResult } from '@openartifactsai/protocol';
import { runRounds, SampleFailure, type RoundRequest } from '@openartifactsai/model-gateway';
import { cliSources } from '../src/models/cli/index.ts';
import { adapterProvider, HarnessSources, mcpProvider, modelPreferences, samplingParams, samplingResult, type AdapterSampler, type McpSampler } from '../src/models/harness-sources.ts';
import { McpSampling, samplingOf } from '../src/models/mcp-sampling.ts';

const FAKE = join(import.meta.dirname, 'fixtures', 'fake-cli.mjs');

const request = (extra: Partial<RoundRequest> = {}): RoundRequest => ({ system: 'Be brief.', turns: [{ role: 'user', content: 'Hello' }], model: 'default', maxOutputTokens: 100, ...extra });

function adapter(harness: string, answer: (params: HarnessSampleCreateParams, onDelta: (t: string) => void, signal: AbortSignal) => Promise<HarnessSampleCreateResult>, caps: AdapterSampler['caps'] = { stream: true }): AdapterSampler & { calls: HarnessSampleCreateParams[] } {
  const calls: HarnessSampleCreateParams[] = [];
  return {
    harness,
    agentName: `${harness} agent`,
    caps,
    calls,
    round: (params, onDelta, signal) => {
      calls.push(params);
      return answer(params, onDelta, signal);
    },
  };
}

function mcp(harness: string, answer: (params: Record<string, unknown>) => Promise<unknown>, extra: Partial<McpSampler> = {}): McpSampler {
  return { harness, clientName: `${harness} client`, connected: true, tools: false, request: (params) => answer(params), ...extra };
}

const profile = (name: string, title: string, command: string): HarnessProfile =>
  ({ name, title, agentName: 'Agent', generate: { command: [[command, FAKE]], args: [], input: 'stdin', output: 'text', isolation: 'read-only' } }) as unknown as HarnessProfile;

test('one entry per app, its best way: adapter, then MCP, then command line; and the reasons', async () => {
  let adapters: AdapterSampler[] = [adapter('both', async () => ({ text: 'a', stop: 'end' }))];
  const clients: McpSampler[] = [mcp('both', async () => ({})), mcp('onlymcp', async () => ({})), mcp('offline', async () => ({}), { connected: false })];
  const cli = await cliSources([profile('both', 'Both App', process.execPath), profile('cliapp', 'CLI App', process.execPath), profile('missing', 'Missing App', join(tempDir(), 'no-such-program'))]);
  const sources = new HarnessSources({ adapters: () => adapters, mcp: () => clients, cli: async () => cli, titleOf: () => '' });
  await sources.refresh(true);

  const byApp = Object.fromEntries(sources.all().map((s) => [s.harness, s]));
  assert.equal(byApp.both!.way, 'adapter', 'an adapter wins over MCP and the command line');
  assert.equal(byApp.both!.title, 'both agent', 'an app without a profile title is named by its adapter');
  assert.equal(byApp.onlymcp!.way, 'mcp');
  assert.equal(byApp.onlymcp!.stream, false, 'MCP sampling does not stream');
  assert.equal(byApp.cliapp!.way, 'cli');
  assert.equal(byApp.cliapp!.available, true);
  assert.match(byApp.cliapp!.note!, /read/i, 'a read-only command line carries its notice');
  assert.equal(byApp.cliapp!.noteCode, 'cli-read-only', 'and its code, for the Shell to say it in its own words');
  assert.equal(byApp.cliapp!.artifactOnly, true, 'a read-only command line is allowed one artifact at a time');
  assert.equal(byApp.both!.artifactOnly, undefined, 'an adapter is not');
  assert.equal(sources.get('cliapp')!.artifactOnly, true);
  assert.equal(byApp.missing!.available, false);
  assert.match(byApp.missing!.reason!, /not found/);
  assert.equal(byApp.offline, undefined, 'an MCP client without its stream is not a source');

  // The adapter goes away: the app answers by its next way.
  adapters = [];
  assert.equal(sources.get('both')!.way, 'mcp');
  clients.splice(0, 1);
  assert.equal(sources.get('both')!.way, 'cli');
  // An app seen with an adapter only, now gone: listed, not connected.
  adapters = [adapter('gone', async () => ({ text: '', stop: 'end' }))];
  sources.all();
  adapters = [];
  const gone = sources.get('gone')!;
  assert.equal(gone.available, false);
  assert.match(gone.reason!, /is not connected/);
  assert.equal(sources.resolve('gone', { artifactId: 'a1', title: 'T' }), null, 'an app that cannot answer resolves to no source');
});

test('the order: the owner\'s app, then the apps that opened a view, then the rest (those that answer first)', async () => {
  const adapters = ['alpha', 'beta', 'gamma', 'delta'].map((h) => adapter(h, async () => ({ text: '', stop: 'end' })));
  const cli = await cliSources([profile('broken', 'Aaa Broken', join(tempDir(), 'none'))]);
  const sources = new HarnessSources({ adapters: () => adapters, cli: async () => cli, titleOf: (h) => h[0]!.toUpperCase() + h.slice(1) });
  await sources.refresh(true);
  assert.deepEqual(sources.list().map((s) => s.harness), ['alpha', 'beta', 'delta', 'gamma', 'broken'], 'by name, those that cannot answer last');
  assert.deepEqual(sources.list({ owner: 'gamma', openers: ['delta', 'beta'] }).map((s) => s.harness), ['gamma', 'delta', 'beta', 'alpha', 'broken']);
  const choices = sources.choices({ owner: 'gamma' });
  assert.deepEqual(choices[0], { provider: 'harness:gamma', kind: 'harness', label: 'Gamma', available: true, note: 'Uses your Gamma plan.', noteCode: 'plan', way: 'adapter' });
  const view = sources.views().find((v) => v.provider === 'harness:alpha')!;
  assert.deepEqual({ way: view.way, stream: view.stream, tools: view.tools, images: view.images, tiers: view.tiers }, { way: 'adapter', stream: true, tools: false, images: false, tiers: ['quick', 'default', 'complex'] });
});

test('an adapter round: params, deltas, keepalives, the answer; the source names the app', async () => {
  const sampler = adapter(
    'kit',
    async (_params, onDelta) => {
      onDelta('Hel');
      await new Promise((done) => setTimeout(done, 60));
      onDelta('lo');
      return { text: 'Hello', stop: 'end', model: 'kit-model', usage: { input: 5, output: 2 } };
    },
    { stream: true, tiers: ['quick'] },
  );
  const sources = new HarnessSources({ adapters: () => [sampler], cli: async () => [], keepaliveMs: 20 });
  const resolved = sources.resolve('kit', { artifactId: 'a1', title: 'My page', session: 's1', workspace: '/w' })!;
  assert.equal(resolved.ref, 'harness:kit');
  assert.deepEqual(resolved.models, { default: 'default', quick: 'quick' });
  assert.equal(sources.lastWay.get('kit'), 'adapter');
  const deltas: string[] = [];
  const result = await resolved.provider.round(request({ model: 'quick', effort: 'low' }), (t) => deltas.push(t), new AbortController().signal);
  assert.deepEqual(result, { text: 'Hello', stop: 'end', model: 'kit-model', usage: { input: 5, output: 2 } });
  assert.deepEqual(deltas.filter(Boolean), ['Hel', 'lo']);
  assert.ok(deltas.includes(''), 'keepalives while the round runs');
  const params = sampler.calls[0]!;
  assert.equal(params.tier, 'quick');
  assert.equal(params.artifactId, 'a1');
  assert.equal(params.artifact, 'My page');
  assert.equal(params.session, 's1');
  assert.equal(params.effort, 'low');
  assert.equal(params.tools, undefined, 'no tools to an adapter without caps.tools');
  assert.equal(resolved.provider.describe().label, 'kit agent');
});

test('an adapter\'s refusal codes become the page\'s failures; an unknown code is upstream_error', async () => {
  const cases: Array<[string, string]> = [
    ['rate_limited', 'rate_limited'],
    ['not_granted', 'not_granted'],
    ['unavailable', 'upstream_error'],
    ['session_expired', 'session_expired'],
    ['prompt_too_large', 'prompt_too_large'],
    ['disconnected', 'upstream_error'],
    ['timeout', 'upstream_error'],
    ['something_new', 'upstream_error'],
  ];
  for (const [code, expected] of cases) {
    const provider = adapterProvider(adapter('x', async () => Promise.reject(Object.assign(new Error(`no (${code})`), { code }))), 'X App', { artifactId: 'a', title: 't' });
    await assert.rejects(provider.round(request(), () => undefined, new AbortController().signal), (error: SampleFailure) => {
      assert.equal(error.code, expected, code);
      if (code === 'session_expired') assert.match(error.message, /sign in to X App/);
      return true;
    });
  }
  const bad = adapterProvider(adapter('x', async () => ({ text: 1, stop: 'end' }) as never), 'X', { artifactId: 'a', title: 't' });
  await assert.rejects(bad.round(request(), () => undefined, new AbortController().signal), (error: SampleFailure) => error.code === 'upstream_error');
  // Cancelled by the call: `cancelled`, whatever the adapter said.
  const stop = new AbortController();
  const slow = adapterProvider(adapter('x', (_p, _d, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('x'), { code: 'cancelled' }))))), 'X', { artifactId: 'a', title: 't' });
  const running = slow.round(request(), () => undefined, stop.signal);
  stop.abort();
  await assert.rejects(running, (error: SampleFailure) => error.code === 'cancelled');
});

test('tool calls answered on the last round are not run: the text ends the call, and no other round runs', async () => {
  const sampler = adapter('tooly', async (params) => ({ text: params.lastRound ? 'Final answer' : 'Calling', stop: 'tools', toolCalls: [{ id: 'c1', name: 'lookup', input: {} }] }), { tools: true });
  const provider = adapterProvider(sampler, 'Tooly', { artifactId: 'a', title: 't' });
  let ran = 0;
  const result = await runRounds({
    provider,
    system: 's',
    turns: [{ role: 'user', content: 'go' }],
    model: 'default',
    maxOutputTokens: 100,
    tools: [{ name: 'lookup', description: 'Looks up' }],
    runTools: async (calls) => (ran++, calls.map((c) => ({ id: c.id, content: 'ok' }))),
    onDelta: () => undefined,
    signal: new AbortController().signal,
    maxRounds: 2,
  });
  assert.equal(sampler.calls.length, 2, 'two rounds, the second the last');
  assert.equal(sampler.calls[1]!.lastRound, true);
  assert.equal(ran, 1, 'the page tools ran once, for the first round only');
  assert.equal(result.rounds, 2);
  assert.match(result.text, /Final answer$/);
});

test('MCP sampling: the request a round becomes, and the answer read back', async () => {
  const params = samplingParams(
    request({
      model: 'complex',
      turns: [
        { role: 'user', content: 'Look', images: [{ mediaType: 'image/png', data: 'AAAA' }] },
        { role: 'assistant', content: 'Calling', toolCalls: [{ id: 't1', name: 'find', input: { q: 1 } }] },
        { role: 'tool', results: [{ id: 't1', content: 'found' }] },
      ],
      tools: [{ name: 'find', description: 'Finds' }],
    }),
    true,
  );
  assert.equal(params.systemPrompt, 'Be brief.');
  assert.equal(params.maxTokens, 100);
  assert.equal(params.includeContext, 'none');
  assert.deepEqual(params.modelPreferences, modelPreferences('complex'));
  const messages = params.messages as Array<{ role: string; content: any }>;
  assert.deepEqual(messages[0]!.content[1], { type: 'image', data: 'AAAA', mimeType: 'image/png' });
  assert.equal(messages[1]!.content[1].type, 'tool_use');
  assert.equal(messages[2]!.content[0].type, 'tool_result');
  assert.deepEqual(params.toolChoice, { mode: 'auto' });
  // Without native tools: text and images only, no tool fields.
  const plain = samplingParams(request({ turns: [{ role: 'user', content: 'Look', images: [{ mediaType: 'image/png', data: 'AAAA' }] }] }), false);
  assert.deepEqual(plain.messages, [
    { role: 'user', content: { type: 'text', text: 'Look' } },
    { role: 'user', content: { type: 'image', data: 'AAAA', mimeType: 'image/png' } },
  ]);
  assert.equal(plain.tools, undefined);

  assert.deepEqual(samplingResult({ role: 'assistant', content: { type: 'text', text: 'Hi' }, model: 'client-model', stopReason: 'endTurn' }, 'App'), { text: 'Hi', stop: 'end', model: 'client-model' });
  assert.equal(samplingResult({ content: { type: 'text', text: 'Hi' }, stopReason: 'maxTokens' }, 'App').stop, 'length');
  assert.deepEqual(samplingResult({ content: { type: 'text', text: 'x' }, usage: { inputTokens: 4, outputTokens: 1 } }, 'App').usage, { input: 4, output: 1 }, 'usage only when the client reports it');
  const called = samplingResult({ content: [{ type: 'tool_use', id: 'u1', name: 'find', input: {} }], stopReason: 'toolUse' }, 'App');
  assert.equal(called.stop, 'tools');
  assert.equal(called.toolCalls![0]!.name, 'find');
});

test('MCP sampling as a source: one delta, no usage unless reported, refusals and cancel', async () => {
  const deltas: string[] = [];
  const ok = mcpProvider(mcp('m', async () => ({ content: { type: 'text', text: 'Whole answer' }, model: 'm-1' })), 'M App');
  const result = await ok.round(request(), (t) => deltas.push(t), new AbortController().signal);
  assert.deepEqual(deltas, ['Whole answer']);
  assert.equal(result.usage, undefined);
  for (const [error, code] of [
    [Object.assign(new Error('User rejected sampling request'), { code: -1 }), 'not_granted'],
    [Object.assign(new Error('Method not found'), { code: -32601 }), 'upstream_error'],
    [Object.assign(new Error('The client disconnected.'), { code: 'disconnected' }), 'upstream_error'],
  ] as const) {
    const provider = mcpProvider(mcp('m', async () => Promise.reject(error)), 'M App');
    await assert.rejects(provider.round(request(), () => undefined, new AbortController().signal), (e: SampleFailure) => e.code === code);
  }
});

test('McpSampling: a session for a client that samples, its stream, answers routed, cancel and disconnect', async () => {
  assert.deepEqual(samplingOf({ sampling: {} }), { sampling: true, tools: false });
  assert.deepEqual(samplingOf({ sampling: { tools: {} } }), { sampling: true, tools: true });
  assert.deepEqual(samplingOf({}), { sampling: false, tools: false });
  const hub = new McpSampling();
  assert.equal(hub.initialize({ method: 'initialize', params: { capabilities: {} } }, 'plain'), null, 'no sampling, no session of its own');
  const id = hub.initialize({ method: 'initialize', params: { capabilities: { sampling: {} }, clientInfo: { name: 'Fake Client' } } as never }, 'fakeapp')!;
  assert.ok(hub.knows(id));
  assert.equal(hub.samplers()[0]!.connected, false, 'no stream yet');
  // A stream stand-in: what is written, and its close.
  const written: string[] = [];
  const listeners: Record<string, () => void> = {};
  const res = { writeHead: () => res, write: (s: string) => (written.push(s), true), end: () => undefined, writableEnded: false, on: (e: string, f: () => void) => ((listeners[e] = f), res) } as never;
  assert.ok(hub.open(id, res));
  assert.ok(hub.busy());
  const sampler = hub.samplers()[0]!;
  assert.equal(sampler.connected, true);
  assert.equal(sampler.clientName, 'Fake Client');
  const answered = sampler.request({ messages: [] }, new AbortController().signal);
  const sent = JSON.parse(written.at(-1)!.split('data: ')[1]!);
  assert.equal(sent.method, 'sampling/createMessage');
  assert.ok(hub.answer(id, { jsonrpc: '2.0', id: sent.id, result: { content: { type: 'text', text: 'ok' } } }));
  assert.deepEqual(await answered, { content: { type: 'text', text: 'ok' } });
  assert.equal(hub.answer(id, { jsonrpc: '2.0', id: 'nope', result: {} }), false);
  // Cancel: notifications/cancelled goes down the stream.
  const stop = new AbortController();
  const cancelled = sampler.request({ messages: [] }, stop.signal);
  const second = JSON.parse(written.at(-1)!.split('data: ')[1]!);
  stop.abort();
  await assert.rejects(cancelled, (e: { code?: unknown }) => e.code === 'cancelled');
  assert.deepEqual(JSON.parse(written.at(-1)!.split('data: ')[1]!), { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: second.id, reason: 'The page stopped the call.' } });
  // Disconnect: what was pending fails, and the client is no source until it opens its stream again.
  const pending = sampler.request({ messages: [] }, new AbortController().signal);
  listeners.close!();
  await assert.rejects(pending, (e: { code?: unknown }) => e.code === 'disconnected');
  assert.equal(hub.samplers()[0]!.connected, false);
  hub.forget(id);
  assert.equal(hub.knows(id), false);
});
