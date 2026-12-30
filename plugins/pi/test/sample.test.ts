/**
 * Pages asking Pi's model for text (`src/sample.ts`): the extension against a fake Pi whose `ctx.modelRegistry`
 * streams scripted events, and the kit's fake daemon sending `sample.create`. No real model is called.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { startFakeDaemon, type FakeCallError, type FakeDaemon } from '@openartifactsai/harness-kit/testing';
import { openArtifacts } from '../src/extension.ts';
import type { PiAssistantMessage, PiContext, PiExtensionAPI, PiLlmContext, PiModel, PiStreamEvent, PiStreamOptions } from '../src/pi.ts';

const SONNET: PiModel = { id: 'claude-sonnet', provider: 'anthropic', api: 'anthropic-messages', input: ['text', 'image'], reasoning: true, maxTokens: 64_000 };
const MINI: PiModel = { id: 'mini', provider: 'openai', api: 'openai-responses', input: ['text'], reasoning: false };

/** The final message of a scripted answer. */
const answer = (over: Partial<PiAssistantMessage> = {}): PiAssistantMessage => ({
  role: 'assistant',
  content: [{ type: 'text', text: 'Hello there.' }],
  provider: 'anthropic',
  model: 'claude-sonnet',
  usage: { input: 10, output: 4, cacheRead: 2, cacheWrite: 1, totalTokens: 17 },
  stopReason: 'stop',
  timestamp: 0,
  ...over,
});

type Script = { events?: PiStreamEvent[]; final?: PiAssistantMessage; throws?: Error; hang?: boolean };

/** A fake `ctx.modelRegistry`: records each call and plays the next script. */
function fakeRegistry(available: PiModel[]) {
  const calls: Array<{ model: PiModel; context: PiLlmContext; options: PiStreamOptions | undefined }> = [];
  const scripts: Script[] = [];
  const registry = {
    getAvailable: () => available,
    find: (provider: string, id: string) => available.find((m) => m.provider === provider && m.id === id),
    streamSimple(model: PiModel, context: PiLlmContext, options?: PiStreamOptions) {
      calls.push({ model, context, options });
      const script = scripts.shift() ?? {};
      if (script.throws) throw script.throws;
      const final = script.final ?? answer();
      const events: PiStreamEvent[] = script.events ?? [
        { type: 'text_delta', delta: 'Hello ' },
        { type: 'text_delta', delta: 'there.' },
        { type: 'done', reason: final.stopReason, message: final },
      ];
      return {
        async *[Symbol.asyncIterator]() {
          for (const event of events) yield event;
          if (script.hang) {
            await new Promise<void>((done) => options?.signal?.addEventListener('abort', () => done(), { once: true }));
            yield { type: 'error', reason: 'aborted', error: answer({ stopReason: 'aborted', content: [] }) } as PiStreamEvent;
          }
        },
        result: async () => final,
      };
    },
  };
  return { registry, calls, scripts };
}

/** A fake Pi with the extension loaded; `model` and `registry` are what `ctx` carries. */
function fakePi(cwd: string, model: PiModel | undefined, registry: unknown) {
  const handlers = new Map<string, Array<(event: unknown, ctx: PiContext) => unknown>>();
  const sent: unknown[] = [];
  const ctx = {
    cwd,
    mode: 'print',
    hasUI: false,
    sessionManager: { getSessionId: () => 'pi-session-1' },
    isIdle: () => true,
    ui: { notify: () => undefined },
    model,
    ...(registry ? { modelRegistry: registry } : {}),
  } as PiContext;
  const api = {
    registerTool: () => undefined,
    registerCommand: () => undefined,
    sendMessage: (message: unknown) => sent.push(message),
    sendUserMessage: (text: unknown) => sent.push(text),
    on: (event: string, handler: (event: unknown, ctx: PiContext) => unknown) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
  } as unknown as PiExtensionAPI;
  const emit = async (event: string, payload: unknown = {}) => {
    for (const handler of handlers.get(event) ?? []) await handler(payload, ctx);
  };
  return { api, ctx, sent, emit };
}

let cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.reverse()) await step();
  cleanup = [];
});

async function started(model: PiModel | null = SONNET, withRegistry = true): Promise<{ daemon: FakeDaemon; pi: ReturnType<typeof fakePi>; fake: ReturnType<typeof fakeRegistry> }> {
  const daemon = await startFakeDaemon();
  cleanup.push(() => daemon.close());
  const cwd = mkdtempSync(join(tmpdir(), 'oa-pi-sample-'));
  cleanup.push(() => rmSync(cwd, { recursive: true, force: true }));
  const fake = fakeRegistry([SONNET, MINI]);
  const pi = fakePi(cwd, model ?? undefined, withRegistry ? fake.registry : undefined);
  openArtifacts({ home: daemon.home, runtime: null, loading: 'always' })(pi.api);
  cleanup.push(() => pi.emit('session_shutdown', { reason: 'quit' }));
  await pi.emit('session_start', { reason: 'startup' });
  await daemon.waitFor('session.attach');
  return { daemon, pi, fake };
}

describe('pages asking Pi’s model', () => {
  it('declares caps.sample from the session’s model, and none without a model registry', async () => {
    const { daemon } = await started(SONNET);
    assert.deepEqual(daemon.hellos.at(-1)!.caps!.sample, { tiers: ['default'], inherit: true, stream: true, tools: true, images: true });

    const textOnly = await started(MINI);
    assert.deepEqual(textOnly.daemon.hellos.at(-1)!.caps!.sample, { tiers: ['default'], inherit: true, stream: true, tools: true });

    const old = await started(SONNET, false);
    assert.equal(old.daemon.hellos.at(-1)!.caps!.sample, undefined);
  });

  it('answers a round on the session’s model, streaming, outside the session', async () => {
    const { daemon, pi, fake } = await started();
    const round = daemon.sample({ system: 'Be brief.', turns: [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello.' }, { role: 'user', content: 'Again' }], effort: 'high', maxOutputTokens: 1000 });
    assert.deepEqual(await round.result, { text: 'Hello there.', stop: 'end', model: 'claude-sonnet', usage: { input: 13, output: 4 } });
    assert.deepEqual(round.deltas, ['Hello ', 'there.']);

    const call = fake.calls[0]!;
    assert.equal(call.model, SONNET);
    assert.equal(call.context.systemPrompt, 'Be brief.');
    assert.equal(call.context.tools, undefined);
    assert.deepEqual(
      call.context.messages.map((m) => [m.role, m.role === 'toolResult' ? m.content : m.content]),
      [
        ['user', 'Hi'],
        ['assistant', [{ type: 'text', text: 'Hello.' }]],
        ['user', 'Again'],
      ],
    );
    assert.equal(call.options?.maxTokens, 1000);
    assert.equal(call.options?.reasoning, 'high');
    assert.equal(call.options?.disableContinuation, true);
    assert.ok(call.options?.signal instanceof AbortSignal);
    assert.equal('sessionId' in (call.options ?? {}), false, 'no session id: the round is not the session’s');
    assert.deepEqual(pi.sent, [], 'nothing enters the session');
  });

  it('caps the output at the model’s own limit and leaves effort out on a model that does not think', async () => {
    const { daemon, fake } = await started(MINI);
    await daemon.sample({ effort: 'low', maxOutputTokens: 500 }).result;
    assert.equal(fake.calls[0]!.options?.reasoning, undefined);
    const capped = await started({ ...SONNET, maxTokens: 300 });
    await capped.daemon.sample({ maxOutputTokens: 500 }).result;
    assert.equal(capped.fake.calls[0]!.options?.maxTokens, 300);
  });

  it('hands page tools to the model and their calls back to the daemon, never running them', async () => {
    const { daemon, fake } = await started();
    const call = { type: 'toolCall' as const, id: 'tc-1', name: 'lookup', arguments: { q: 'x' } };
    fake.scripts.push({ events: [{ type: 'toolcall_end', toolCall: call }], final: answer({ content: [call], stopReason: 'toolUse' }) });
    const tools = [{ name: 'lookup', description: 'Looks it up.', inputSchema: { type: 'object' as const, properties: { q: { type: 'string' } } } }, { name: 'now', description: 'The time.' }];
    const round = daemon.sample({ tools });
    assert.deepEqual(await round.result, { text: '', stop: 'tools', toolCalls: [{ id: 'tc-1', name: 'lookup', input: { q: 'x' } }], model: 'claude-sonnet', usage: { input: 13, output: 4 } });
    assert.deepEqual(fake.calls[0]!.context.tools, [
      { name: 'lookup', description: 'Looks it up.', parameters: tools[0]!.inputSchema },
      { name: 'now', description: 'The time.', parameters: { type: 'object', properties: {} } },
    ]);
    assert.equal(fake.calls[0]!.options?.toolChoice, undefined);

    // The next round carries the call and its result; the result names its tool.
    await daemon.sample({
      tools,
      turns: [
        { role: 'user', content: 'Find x' },
        { role: 'assistant', content: '', toolCalls: [{ id: 'tc-1', name: 'lookup', input: { q: 'x' } }] },
        { role: 'tool', results: [{ id: 'tc-1', content: 'found', isError: false }] },
      ],
      lastRound: true,
    }).result;
    const [, assistant, result] = fake.calls[1]!.context.messages;
    assert.deepEqual(assistant!.content, [{ type: 'toolCall', id: 'tc-1', name: 'lookup', arguments: { q: 'x' } }]);
    assert.deepEqual({ ...result, timestamp: 0 }, { role: 'toolResult', toolCallId: 'tc-1', toolName: 'lookup', content: [{ type: 'text', text: 'found' }], isError: false, timestamp: 0 });
    // The last round keeps the tools the history names, and the model may not call them.
    assert.equal(fake.calls[1]!.context.tools?.length, 2);
    assert.equal(fake.calls[1]!.options?.toolChoice, 'none');

    // A last round with no tool history drops them.
    await daemon.sample({ tools, lastRound: true }).result;
    assert.equal(fake.calls[2]!.context.tools, undefined);
  });

  it('passes images to a model that reads them, and refuses them on one that does not', async () => {
    const { daemon, fake } = await started();
    const image = { mediaType: 'image/png' as const, data: 'iVBORw0K' };
    await daemon.sample({ turns: [{ role: 'user', content: 'What is this?', images: [image] }] }).result;
    assert.deepEqual(fake.calls[0]!.context.messages[0]!.content, [
      { type: 'text', text: 'What is this?' },
      { type: 'image', data: 'iVBORw0K', mimeType: 'image/png' },
    ]);
    const textOnly = await started(MINI);
    await assert.rejects(textOnly.daemon.sample({ turns: [{ role: 'user', content: 'What is this?', images: [image] }] }).result, (error: FakeCallError) => error.code === 'unavailable');
    assert.equal(textOnly.fake.calls.length, 0);
  });

  it('answers with a model the round names when Pi has it, else the session’s', async () => {
    const { daemon, fake } = await started();
    await daemon.sample({ model: 'openai/mini' }).result;
    await daemon.sample({ model: 'mini' }).result;
    await daemon.sample({ model: 'unknown' }).result;
    assert.deepEqual(fake.calls.map((c) => c.model.id), ['mini', 'mini', 'claude-sonnet']);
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

  it('maps failures: rate limits, a missing or rejected key, a context overflow, refusals and the rest', async () => {
    const { daemon, fake } = await started();
    fake.scripts.push({ events: [], final: answer({ stopReason: 'error', content: [], errorMessage: '429 Too Many Requests' }) });
    await assert.rejects(daemon.sample().result, (error: FakeCallError) => error.code === 'rate_limited');
    fake.scripts.push({ throws: new Error('No API key found for anthropic') });
    await assert.rejects(daemon.sample().result, (error: FakeCallError) => error.code === 'session_expired');
    fake.scripts.push({ events: [], final: answer({ stopReason: 'error', content: [], errorMessage: '401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}' }) });
    await assert.rejects(daemon.sample().result, (error: FakeCallError) => error.code === 'session_expired');
    fake.scripts.push({ events: [], final: answer({ stopReason: 'error', content: [], errorMessage: 'prompt is too long: 213462 tokens > 200000 maximum' }) });
    await assert.rejects(daemon.sample().result, (error: FakeCallError) => error.code === 'prompt_too_large');
    fake.scripts.push({ events: [], final: answer({ stopReason: 'error', content: [], errorMessage: '500 Internal Server Error' }) });
    await assert.rejects(daemon.sample().result, (error: FakeCallError) => error.code === 'error' && /500/.test(error.message));
    fake.scripts.push({ events: [], final: answer({ rawStopReason: 'refusal', content: [{ type: 'text', text: 'I cannot' }] }) });
    assert.equal((await daemon.sample().result).stop, 'refusal');
    fake.scripts.push({ events: [], final: answer({ stopReason: 'length' }) });
    const cut = await daemon.sample({ id: 'cut' }).result;
    assert.equal(cut.stop, 'length');
    assert.equal(cut.text, 'Hello there.', 'a provider that sends the answer whole still answers it');

    const none = await started(null);
    await assert.rejects(none.daemon.sample().result, (error: FakeCallError) => error.code === 'unavailable' && /\/model/.test(error.message));
  });
});
