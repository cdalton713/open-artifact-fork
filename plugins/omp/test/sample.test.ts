/**
 * Pages asking OMP's model for text (`src/sample.ts`): the extension against a fake OMP (its `ctx.models`,
 * `ctx.modelRegistry`) and a fake `@oh-my-pi/pi-ai` whose `streamSimple` plays scripted events, with the kit's fake
 * daemon sending `sample.create`. No real model is called.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { startFakeDaemon, type FakeCallError, type FakeDaemon } from '@openartifactsai/harness-kit/testing';
import { openArtifacts } from '../src/extension.ts';
import type { OmpAi, OmpAssistantMessage, OmpContext, OmpExtensionAPI, OmpLlmContext, OmpModel, OmpStreamEvent, OmpStreamOptions } from '../src/omp.ts';

const SONNET: OmpModel = { id: 'claude-sonnet', provider: 'anthropic', api: 'anthropic-messages', input: ['text', 'image'], reasoning: true, maxTokens: 64_000 };
const HAIKU: OmpModel = { id: 'claude-haiku', provider: 'anthropic', api: 'anthropic-messages', input: ['text'], reasoning: false };
const OPUS: OmpModel = { id: 'claude-opus', provider: 'anthropic', api: 'anthropic-messages', input: ['text', 'image'], reasoning: true };
const LOCKED: OmpModel = { id: 'locked', provider: 'nokey', input: ['text'] };

const answer = (over: Partial<OmpAssistantMessage> = {}): OmpAssistantMessage => ({
  role: 'assistant',
  content: [{ type: 'text', text: 'Hello there.' }],
  provider: 'anthropic',
  model: 'claude-sonnet',
  usage: { input: 10, output: 4, cacheRead: 2, cacheWrite: 1, totalTokens: 17 },
  stopReason: 'stop',
  timestamp: 0,
  ...over,
});

type Script = { events?: OmpStreamEvent[]; final?: OmpAssistantMessage; hang?: boolean };

/** A fake `@oh-my-pi/pi-ai`: records each call and plays the next script. */
function fakeAi() {
  const calls: Array<{ model: OmpModel; context: OmpLlmContext; options: OmpStreamOptions | undefined }> = [];
  const scripts: Script[] = [];
  const ai: OmpAi = {
    streamSimple(model, context, options) {
      calls.push({ model, context, options });
      const script = scripts.shift() ?? {};
      const final = script.final ?? answer({ model: model.id });
      const events: OmpStreamEvent[] = script.events ?? [
        { type: 'text_delta', delta: 'Hello ' },
        { type: 'text_delta', delta: 'there.' },
        { type: 'done', reason: final.stopReason, message: final },
      ];
      return {
        async *[Symbol.asyncIterator]() {
          for (const event of events) yield event;
          if (script.hang) {
            await new Promise<void>((done) => options?.signal?.addEventListener('abort', () => done(), { once: true }));
            yield { type: 'error', reason: 'aborted', error: answer({ stopReason: 'aborted', content: [] }) } as OmpStreamEvent;
          }
        },
        result: async () => final,
      };
    },
  };
  return { ai, calls, scripts };
}

interface Setup {
  model?: OmpModel | null;
  roles?: Record<string, OmpModel>;
  withModels?: boolean;
}

/** A fake OMP with the extension loaded. */
function fakeOmp(cwd: string, setup: Setup) {
  const handlers = new Map<string, Array<(event: unknown, ctx: OmpContext) => unknown>>();
  const sent: unknown[] = [];
  const model = setup.model === null ? undefined : (setup.model ?? SONNET);
  const available = [SONNET, HAIKU, OPUS, LOCKED];
  const roles = setup.roles ?? { '@smol': HAIKU, '@slow': OPUS };
  const auth: string[] = [];
  const ctx = {
    cwd,
    mode: 'print',
    hasUI: false,
    sessionManager: { getSessionId: () => 'omp-session-1' },
    isIdle: () => true,
    model,
    modelRegistry: {
      getApiKeyAndHeaders: async (m: OmpModel) => {
        auth.push(m.id);
        return m.provider === 'nokey' ? { ok: false as const, error: 'No API key found for "nokey"' } : { ok: true as const, apiKey: `key-${m.provider}`, headers: { 'x-test': '1' } };
      },
    },
    ...(setup.withModels === false
      ? {}
      : {
          models: {
            list: () => available,
            current: () => model,
            resolve: (spec: string) => roles[spec] ?? available.find((m) => `${m.provider}/${m.id}` === spec || m.id === spec),
          },
        }),
  } as OmpContext;
  const api = {
    registerTool: () => undefined,
    registerCommand: () => undefined,
    sendMessage: (message: unknown) => sent.push(message),
    sendUserMessage: async (text: unknown) => void sent.push(text),
    on: (event: string, handler: (event: unknown, ctx: OmpContext) => unknown) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
  } as unknown as OmpExtensionAPI;
  const emit = async (event: string, payload: unknown = {}) => {
    for (const handler of handlers.get(event) ?? []) await handler(payload, ctx);
  };
  return { api, ctx, sent, auth, emit };
}

let cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.reverse()) await step();
  cleanup = [];
});

async function started(setup: Setup = {}): Promise<{ daemon: FakeDaemon; omp: ReturnType<typeof fakeOmp>; fake: ReturnType<typeof fakeAi> }> {
  const daemon = await startFakeDaemon();
  cleanup.push(() => daemon.close());
  const cwd = mkdtempSync(join(tmpdir(), 'oa-omp-sample-'));
  cleanup.push(() => rmSync(cwd, { recursive: true, force: true }));
  const fake = fakeAi();
  const omp = fakeOmp(cwd, setup);
  openArtifacts({ home: daemon.home, runtime: null, skillsDir: null, refusalWindowMs: 50, loading: 'always', ai: async () => fake.ai })(omp.api);
  cleanup.push(() => omp.emit('session_shutdown', { reason: 'quit' }));
  await omp.emit('session_start', { reason: 'startup' });
  await daemon.waitFor('session.attach');
  return { daemon, omp, fake };
}

describe('pages asking OMP’s model', () => {
  it('declares the tiers OMP’s roles name, inherit, and images when the session’s model reads them', async () => {
    const { daemon } = await started();
    assert.deepEqual(daemon.hellos.at(-1)!.caps!.sample, { tiers: ['quick', 'default', 'complex'], inherit: true, stream: true, tools: true, images: true });
    const plain = await started({ model: HAIKU, roles: {} });
    assert.deepEqual(plain.daemon.hellos.at(-1)!.caps!.sample, { tiers: ['default'], inherit: true, stream: true, tools: true });
    const old = await started({ withModels: false });
    assert.equal(old.daemon.hellos.at(-1)!.caps!.sample, undefined);
  });

  it('answers each tier with its role’s model and the model’s own key, outside the session', async () => {
    const { daemon, omp, fake } = await started();
    const round = daemon.sample({ tier: 'quick', system: 'Be brief.', maxOutputTokens: 900 });
    assert.deepEqual(await round.result, { text: 'Hello there.', stop: 'end', model: 'claude-haiku', usage: { input: 13, output: 4 } });
    assert.deepEqual(round.deltas, ['Hello ', 'there.']);
    await daemon.sample({ tier: 'complex', effort: 'high' }).result;
    await daemon.sample({ tier: 'default' }).result;
    await daemon.sample({ tier: 'inherit' }).result;
    assert.deepEqual(fake.calls.map((c) => c.model.id), ['claude-haiku', 'claude-opus', 'claude-sonnet', 'claude-sonnet']);

    const [quick, complex] = fake.calls;
    assert.deepEqual(quick!.context.systemPrompt, ['Be brief.']);
    assert.deepEqual(quick!.context.messages.map((m) => [m.role, m.content]), [['user', 'Hello']]);
    assert.equal(quick!.options?.apiKey, 'key-anthropic');
    assert.deepEqual(quick!.options?.headers, { 'x-test': '1' });
    assert.equal(quick!.options?.maxTokens, 900);
    assert.equal(quick!.options?.statefulResponses, false, 'no server-side chaining');
    assert.equal(quick!.options?.reasoning, undefined, 'a model that does not think gets no effort');
    assert.equal('sessionId' in (quick!.options ?? {}), false, 'no session id: the round is not the session’s');
    assert.equal(complex!.options?.reasoning, 'high');
    assert.deepEqual(omp.sent, [], 'nothing enters the session');
  });

  it('answers with a model the round names when OMP has it with auth', async () => {
    const { daemon, fake } = await started();
    await daemon.sample({ model: 'anthropic/claude-opus' }).result;
    await daemon.sample({ model: 'nobody' }).result;
    assert.deepEqual(fake.calls.map((c) => c.model.id), ['claude-opus', 'claude-sonnet']);
  });

  it('hands page tools to the model and their calls back to the daemon', async () => {
    const { daemon, fake } = await started();
    const call = { type: 'toolCall' as const, id: 'tc-1', name: 'lookup', arguments: { q: 'x' } };
    fake.scripts.push({ events: [], final: answer({ content: [call], stopReason: 'toolUse' }) });
    const tools = [{ name: 'lookup', description: 'Looks it up.', inputSchema: { type: 'object' as const, properties: { q: { type: 'string' } } } }];
    const result = await daemon.sample({ tools }).result;
    assert.equal(result.stop, 'tools');
    assert.deepEqual(result.toolCalls, [{ id: 'tc-1', name: 'lookup', input: { q: 'x' } }]);
    assert.deepEqual(fake.calls[0]!.context.tools, [{ name: 'lookup', description: 'Looks it up.', parameters: tools[0]!.inputSchema }]);

    await daemon.sample({
      tools,
      lastRound: true,
      turns: [
        { role: 'user', content: 'Find x' },
        { role: 'assistant', content: 'Looking.', toolCalls: [{ id: 'tc-1', name: 'lookup', input: { q: 'x' } }] },
        { role: 'tool', results: [{ id: 'tc-1', content: 'Error: none', isError: true }] },
      ],
    }).result;
    const [, assistant, toolResult] = fake.calls[1]!.context.messages;
    assert.deepEqual(assistant!.content, [{ type: 'text', text: 'Looking.' }, call]);
    assert.equal(toolResult!.role, 'toolResult');
    assert.deepEqual(toolResult, { ...toolResult, toolCallId: 'tc-1', toolName: 'lookup', isError: true });
    assert.equal(fake.calls[1]!.options?.toolChoice, 'none');
    await daemon.sample({ tools, lastRound: true }).result;
    assert.equal(fake.calls[2]!.context.tools, undefined);
  });

  it('aborts the model call on sample.cancel and answers nothing', async () => {
    const { daemon, fake } = await started();
    fake.scripts.push({ events: [{ type: 'text_delta', delta: 'Partial' }], hang: true });
    const round = daemon.sample();
    while (!round.deltas.length) await new Promise((done) => setTimeout(done, 10));
    round.cancel();
    await assert.rejects(round.result, (error: FakeCallError) => error.code === 'cancelled');
    while (!fake.calls[0]!.options?.signal?.aborted) await new Promise((done) => setTimeout(done, 10));
    await new Promise((done) => setTimeout(done, 50));
    assert.equal(round.answers, 0);
  });

  it('maps failures: no key or a rejected one, rate limits, a context overflow, refusals, images on a text model, no model', async () => {
    const { daemon, fake } = await started();
    await assert.rejects(daemon.sample({ model: 'locked' }).result, (error: FakeCallError) => error.code === 'session_expired' && /No API key/.test(error.message));
    fake.scripts.push({ events: [], final: answer({ stopReason: 'error', content: [], errorStatus: 429, errorMessage: 'Slow down' }) });
    await assert.rejects(daemon.sample().result, (error: FakeCallError) => error.code === 'rate_limited');
    fake.scripts.push({ events: [], final: answer({ stopReason: 'error', content: [], errorStatus: 401, errorMessage: 'Bad key' }) });
    await assert.rejects(daemon.sample().result, (error: FakeCallError) => error.code === 'session_expired');
    fake.scripts.push({ events: [], final: answer({ stopReason: 'error', content: [], errorStatus: 400, errorMessage: "This model's maximum context length is 128000 tokens" }) });
    await assert.rejects(daemon.sample().result, (error: FakeCallError) => error.code === 'prompt_too_large');
    fake.scripts.push({ events: [], final: answer({ stopReason: 'error', content: [], errorStatus: 413, errorMessage: 'Request too large' }) });
    await assert.rejects(daemon.sample().result, (error: FakeCallError) => error.code === 'prompt_too_large');
    fake.scripts.push({ events: [], final: answer({ stopReason: 'error', content: [], errorStatus: 500, errorMessage: 'Server error' }) });
    await assert.rejects(daemon.sample().result, (error: FakeCallError) => error.code === 'error');
    fake.scripts.push({ events: [], final: answer({ stopDetails: { type: 'refusal' } }) });
    assert.deepEqual(await daemon.sample().result, { text: '', stop: 'refusal', model: 'claude-sonnet', usage: { input: 13, output: 4 } });
    const image = { mediaType: 'image/png' as const, data: 'iVBORw0K' };
    await assert.rejects(daemon.sample({ tier: 'quick', turns: [{ role: 'user', content: 'What?', images: [image] }] }).result, (error: FakeCallError) => error.code === 'unavailable');
    await daemon.sample({ turns: [{ role: 'user', content: 'What?', images: [image] }] }).result;
    assert.deepEqual(fake.calls.at(-1)!.context.messages[0]!.content, [{ type: 'text', text: 'What?' }, { type: 'image', data: 'iVBORw0K', mimeType: 'image/png' }]);

    const none = await started({ model: null, roles: {} });
    await assert.rejects(none.daemon.sample().result, (error: FakeCallError) => error.code === 'unavailable' && /\/model/.test(error.message));
  });
});
