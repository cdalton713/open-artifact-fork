/**
 * Pages asking DSH's model for text (`src/server/sample.ts`): the server half against a fake DSH context whose `llm`
 * service streams scripted chunks, and the kit's fake daemon sending `sample.create`. No real model is called.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { startFakeDaemon, type FakeCallError, type FakeDaemon } from '@openartifactsai/harness-kit/testing';
import type { DshAgent, DshContext, DshGenerateOptions, DshLlmCallConfig, DshLlmChunk, DshLlmModelInfo, DshModelSelection } from '../src/server/dsh.ts';
import { setup } from '../src/server/index.ts';
import { SAMPLE_PURPOSE } from '../src/server/sample.ts';

const DEFAULT: DshModelSelection = { provider: 'deepseek', model: 'deepseek-v4', reasoningEffort: 'medium' };
const SESSION_MODEL: DshModelSelection = { provider: 'anthropic', model: 'claude-sonnet' };
const MODELS: Record<string, DshLlmModelInfo> = {
  'deepseek/deepseek-v4': { id: 'deepseek-v4', reasoning: { efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }] } },
  'anthropic/claude-sonnet': { id: 'claude-sonnet' },
  'openai/gpt': { id: 'gpt' },
};

const failure = (code: string, message: string) => Object.assign(new Error(message), { name: 'LlmError', code, failure: { code, message } });

type Script = { chunks?: DshLlmChunk[]; hang?: boolean; prepareThrows?: Error };

/** A fake `llm` service: records each prepared call and request, and plays the next script. */
function fakeLlm() {
  const prepared: DshLlmCallConfig[] = [];
  const requests: DshGenerateOptions[] = [];
  const scripts: Script[] = [];
  const llm = {
    async prepareCall(config: DshLlmCallConfig, signal?: AbortSignal, configure?: (controls: Omit<DshLlmCallConfig, 'provider' | 'model'>, model: DshLlmModelInfo) => Omit<DshLlmCallConfig, 'provider' | 'model'>) {
      signal?.throwIfAborted();
      const info = MODELS[`${config.provider}/${config.model}`];
      if (!info) throw failure('UNKNOWN_MODEL', `unknown model ${config.model}`);
      const script = scripts[0];
      if (script?.prepareThrows) {
        scripts.shift();
        throw script.prepareThrows;
      }
      const { provider, model, ...controls } = config;
      const resolved = { provider, model, ...(configure ? configure(controls, info) : controls) };
      prepared.push(resolved);
      return {
        config: resolved,
        stream(options: DshGenerateOptions): AsyncIterable<DshLlmChunk> {
          requests.push(options);
          const played = scripts.shift() ?? {};
          const chunks: DshLlmChunk[] = played.chunks ?? [
            { type: 'block-start', index: 0, blockType: 'text' },
            { type: 'text-delta', index: 0, text: 'Hello ' },
            { type: 'text-delta', index: 0, text: 'there.' },
            { type: 'block-end', index: 0, block: { type: 'text', text: 'Hello there.' } },
            { type: 'usage', usage: { inputTokens: 10, outputTokens: 4, cacheReadTokens: 5 } },
            { type: 'finish', reason: { kind: 'stop' } },
          ];
          return {
            async *[Symbol.asyncIterator]() {
              for (const chunk of chunks) yield chunk;
              if (played.hang) {
                await new Promise<void>((done) => options.signal?.addEventListener('abort', () => done(), { once: true }));
                yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'aborted' } } };
              }
            },
          };
        },
      };
    },
  };
  return { llm, prepared, requests, scripts };
}

/** A DSH context with the model services (and the few others the plugin reads). */
function fakeContext(services: Record<string, unknown>): DshContext {
  return {
    tools: { register: () => undefined },
    get: (name) => services[name],
    on: () => () => {},
    inject: () => undefined,
    effect: () => undefined,
    logger: { warn: () => {}, info: () => {} },
  };
}

let cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.reverse()) await step();
  cleanup = [];
});

async function started(options: { llm?: boolean; defaultModel?: DshModelSelection | null } = {}) {
  const daemon: FakeDaemon = await startFakeDaemon();
  cleanup.push(() => daemon.close());
  const fake = fakeLlm();
  const got: unknown[] = [];
  const agent = { status: 'idle', followup: (m: unknown) => got.push(m), inject: (m: unknown) => got.push(m), model: { current: () => SESSION_MODEL } } as unknown as DshAgent;
  const ctx = fakeContext({
    ...(options.llm === false ? {} : { llm: fake.llm }),
    agentDefaultModel: { currentSelection: () => (options.defaultModel === null ? undefined : (options.defaultModel ?? DEFAULT)) },
    agents: { get: (id: string) => (id === 's1' ? agent : undefined) },
    workingDirectory: { ensure: async () => '/work' },
  });
  const plugin = setup(ctx, {}, { harness: { home: daemon.home, autoStart: false, reconnect: { minMs: 20, maxMs: 50 } } });
  await plugin.harness();
  return { daemon, fake, got };
}

describe('pages asking DSH’s model', () => {
  it('declares caps.sample when DSH has a model runtime, and none without', async () => {
    const { daemon } = await started();
    assert.deepEqual(daemon.hellos.at(-1)!.caps!.sample, { tiers: ['default'], inherit: true, stream: true, tools: true });
    const none = await started({ llm: false });
    assert.equal(none.daemon.hellos.at(-1)!.caps!.sample, undefined);
  });

  it('answers on DSH’s default model as an auxiliary request outside every session, streaming', async () => {
    const { daemon, fake, got } = await started();
    const round = daemon.sample({ session: 's1', system: 'Be brief.', turns: [{ role: 'user', content: 'Hi' }], maxOutputTokens: 700, effort: 'high' });
    assert.deepEqual(await round.result, { text: 'Hello there.', stop: 'end', model: 'deepseek-v4', usage: { input: 15, output: 4 } });
    assert.deepEqual(round.deltas, ['Hello ', 'there.']);
    assert.deepEqual(fake.prepared[0], { provider: 'deepseek', model: 'deepseek-v4', maxTokens: 700, reasoningEffort: 'high' });
    const request = fake.requests[0]!;
    assert.equal(request.purpose, SAMPLE_PURPOSE);
    assert.equal('sessionId' in request, false, 'no session id: no session reads or records the request');
    assert.equal(request.system, 'Be brief.');
    assert.deepEqual(request.messages, [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }]);
    assert.equal(request.tools, undefined);
    assert.ok(request.signal instanceof AbortSignal);
    assert.deepEqual(got, [], 'nothing reaches the session’s agent');
  });

  it('keeps the person’s effort when the round asks one the model does not offer', async () => {
    const { daemon, fake } = await started();
    await daemon.sample({ effort: 'low' }).result;
    await daemon.sample({ effort: 'high', model: 'anthropic/claude-sonnet' }).result;
    assert.equal(fake.prepared[0]!.reasoningEffort, 'low');
    assert.equal(fake.prepared[1]!.reasoningEffort, undefined);
  });

  it('answers inherit with the session’s model, and a named model DSH has', async () => {
    const { daemon, fake } = await started();
    await daemon.sample({ session: 's1', tier: 'inherit' }).result;
    await daemon.sample({ tier: 'inherit' }).result;
    await daemon.sample({ model: 'openai/gpt' }).result;
    await daemon.sample({ model: 'openai/missing' }).result;
    await daemon.sample({ model: 'gpt' }).result;
    assert.deepEqual(fake.prepared.map((c) => `${c.provider}/${c.model}`), ['anthropic/claude-sonnet', 'deepseek/deepseek-v4', 'openai/gpt', 'deepseek/deepseek-v4', 'deepseek/deepseek-v4']);
  });

  it('hands page tools to the model and their calls back to the daemon, never running them', async () => {
    const { daemon, fake } = await started();
    fake.scripts.push({
      chunks: [
        { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'tc-1', name: 'lookup', arguments: '{"q":"x"}' } },
        { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'tc-2', name: 'now', arguments: '' } },
        { type: 'finish', reason: { kind: 'tool-calls' } },
      ],
    });
    const tools = [{ name: 'lookup', description: 'Looks it up.', inputSchema: { type: 'object' as const, properties: { q: { type: 'string' } } } }, { name: 'now', description: 'The time.' }];
    assert.deepEqual(await daemon.sample({ tools }).result, {
      text: '',
      stop: 'tools',
      toolCalls: [
        { id: 'tc-1', name: 'lookup', input: { q: 'x' } },
        { id: 'tc-2', name: 'now', input: {} },
      ],
      model: 'deepseek-v4',
    });
    assert.deepEqual(fake.requests[0]!.tools, [
      { name: 'lookup', description: 'Looks it up.', parameters: tools[0]!.inputSchema },
      { name: 'now', description: 'The time.', parameters: { type: 'object', properties: {} } },
    ]);

    await daemon.sample({
      tools,
      lastRound: true,
      turns: [
        { role: 'user', content: 'Find x' },
        { role: 'assistant', content: '', toolCalls: [{ id: 'tc-1', name: 'lookup', input: { q: 'x' } }] },
        { role: 'tool', results: [{ id: 'tc-1', content: 'found' }] },
      ],
    }).result;
    const [, assistant, result] = fake.requests[1]!.messages;
    assert.deepEqual({ ...assistant, id: 'x' }, { role: 'assistant', id: 'x', content: [{ type: 'tool-call', id: 'tc-1', name: 'lookup', arguments: '{"q":"x"}' }], source: { kind: 'model', provider: 'deepseek', model: 'deepseek-v4' } });
    assert.deepEqual({ ...result, id: 'x' }, { role: 'tool', id: 'x', content: [{ type: 'text', text: 'found' }], source: { kind: 'tool', callId: 'tc-1' }, toolCallId: 'tc-1', isError: false });
    assert.equal(fake.requests[1]!.tools?.length, 2, 'the last round keeps the tools its history names');
    await daemon.sample({ tools, lastRound: true }).result;
    assert.equal(fake.requests[2]!.tools, undefined, 'a last round with no tool history drops them');
  });

  it('aborts the request on sample.cancel and answers nothing', async () => {
    const { daemon, fake } = await started();
    fake.scripts.push({ chunks: [{ type: 'text-delta', index: 0, text: 'Partial' }], hang: true });
    const round = daemon.sample();
    while (!round.deltas.length) await new Promise((done) => setTimeout(done, 10));
    round.cancel();
    await assert.rejects(round.result, (error: FakeCallError) => error.code === 'cancelled');
    while (!fake.requests[0]!.signal?.aborted) await new Promise((done) => setTimeout(done, 10));
    await new Promise((done) => setTimeout(done, 50));
    assert.equal(round.answers, 0);
  });

  it('maps DSH’s failures: rate limits, credentials and sign-in, a context overflow, refusals, the rest, images, no model', async () => {
    const { daemon, fake } = await started();
    fake.scripts.push({ chunks: [{ type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT', message: 'Slow down', status: 429 } } }] });
    await assert.rejects(daemon.sample().result, (error: FakeCallError) => error.code === 'rate_limited');
    fake.scripts.push({ prepareThrows: failure('MISSING_CREDENTIAL', 'No API key for deepseek') });
    await assert.rejects(daemon.sample().result, (error: FakeCallError) => error.code === 'session_expired' && /No API key/.test(error.message));
    fake.scripts.push({ chunks: [{ type: 'finish', reason: { kind: 'error', failure: { code: 'ACCOUNT_SIGN_IN_REQUIRED', message: 'Sign in again' } } }] });
    await assert.rejects(daemon.sample().result, (error: FakeCallError) => error.code === 'session_expired');
    fake.scripts.push({ chunks: [{ type: 'finish', reason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'Too long for the model', status: 400 } } }] });
    await assert.rejects(daemon.sample().result, (error: FakeCallError) => error.code === 'prompt_too_large');
    fake.scripts.push({ chunks: [{ type: 'finish', reason: { kind: 'error', failure: { code: 'CONTENT_REFUSED', message: 'Refused' } } }] });
    assert.deepEqual(await daemon.sample().result, { text: '', stop: 'refusal', model: 'deepseek-v4' });
    fake.scripts.push({ chunks: [{ type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'Bad gateway', status: 502 } } }] });
    await assert.rejects(daemon.sample().result, (error: FakeCallError) => error.code === 'error' && /Bad gateway/.test(error.message));
    fake.scripts.push({ chunks: [{ type: 'text-delta', index: 0, text: 'Cut' }, { type: 'finish', reason: { kind: 'max-tokens' } }] });
    assert.equal((await daemon.sample().result).stop, 'length');
    await assert.rejects(daemon.sample({ turns: [{ role: 'user', content: 'What?', images: [{ mediaType: 'image/png', data: 'iVBORw0K' }] }] }).result, (error: FakeCallError) => error.code === 'unavailable');

    const none = await started({ defaultModel: null });
    await assert.rejects(none.daemon.sample().result, (error: FakeCallError) => error.code === 'unavailable' && /default model/.test(error.message));
  });
});
