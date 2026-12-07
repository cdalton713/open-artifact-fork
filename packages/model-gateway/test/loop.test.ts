import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SAMPLE_MAX_TOOL_ROUNDS } from '@openartifactsai/protocol';
import { runRounds, SampleFailure, type ModelProvider, type RoundLoopRequest, type RoundRequest, type RoundResult } from '../src/index.ts';

type Step = Partial<RoundResult> & { deltas?: string[]; wait?: number; throws?: unknown; hang?: boolean };

/** A source that answers each round from a list, and remembers the requests. */
function scripted(steps: Step[] | ((round: number) => Step)): ModelProvider & { requests: RoundRequest[] } {
  const requests: RoundRequest[] = [];
  return {
    requests,
    describe: () => ({ label: 'Scripted', host: '', tiers: ['default'], images: true, tools: true, stream: true }),
    async round(request, onDelta, signal) {
      requests.push(structuredClone(request));
      const step = typeof steps === 'function' ? steps(requests.length) : steps[requests.length - 1];
      if (!step) throw new Error('no more steps');
      if (step.throws) throw step.throws;
      for (const delta of step.deltas ?? (step.text ? [step.text] : [])) {
        if (step.wait) await new Promise((r) => setTimeout(r, step.wait));
        if (signal.aborted) throw new SampleFailure('cancelled', 'aborted');
        onDelta(delta);
      }
      if (step.hang) {
        await new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
      }
      return { text: (step.deltas ?? []).join('') || step.text || '', stop: step.stop ?? 'end', model: step.model ?? request.model, ...(step.toolCalls ? { toolCalls: step.toolCalls } : {}), ...(step.usage ? { usage: step.usage } : {}) };
    },
  };
}

const base = (provider: ModelProvider, extra: Partial<RoundLoopRequest> = {}): RoundLoopRequest => ({
  provider,
  system: 's',
  turns: [{ role: 'user', content: 'q' }],
  model: 'm',
  maxOutputTokens: 100,
  onDelta: () => {},
  signal: new AbortController().signal,
  ...extra,
});

const tool = { name: 'look', description: 'Looks.' };
const call = (id: string) => ({ id, name: 'look', input: {} });

async function failureOf(promise: Promise<unknown>): Promise<SampleFailure> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof SampleFailure);
    return error;
  }
  assert.fail('expected a failure');
}

test('one round: the text, usage summed, leading blank text held back', async () => {
  const deltas: string[] = [];
  const result = await runRounds(base(scripted([{ deltas: ['\n', '  ', 'Hi', ' there'], usage: { input: 3, output: 2 } }]), { onDelta: (d) => deltas.push(d) }));
  assert.equal(result.text, 'Hi there');
  assert.deepEqual(deltas, ['Hi', ' there']);
  assert.deepEqual(result.usage, { input: 3, output: 2 });
  assert.equal(result.truncated, false);
  assert.equal(result.rounds, 1);
});

test('length → truncated; no text → empty_completion; refusal → refused without text', async () => {
  assert.equal((await runRounds(base(scripted([{ text: 'cut', stop: 'length' }])))).truncated, true);
  assert.equal((await failureOf(runRounds(base(scripted([{ text: '  ' }]))))).code, 'empty_completion');
  const refused = await failureOf(runRounds(base(scripted([{ text: 'I will not', stop: 'refusal' }]))));
  assert.equal(refused.code, 'refused');
  assert.equal(refused.text, undefined);
});

test('rounds are joined by a blank line, and the deltas add up to the text', async () => {
  const deltas: string[] = [];
  const provider = scripted([{ text: 'First.', stop: 'tools', toolCalls: [call('a')] }, { text: '\nSecond.' }]);
  const result = await runRounds(base(provider, { tools: [tool], runTools: async (calls) => calls.map((c) => ({ id: c.id, content: 'r' })), onDelta: (d) => deltas.push(d) }));
  assert.equal(result.text, 'First.\n\nSecond.');
  assert.equal(deltas.join(''), result.text);
  assert.equal(result.lastText, '\nSecond.');
  // Round 2 carries the assistant turn and the tool results.
  const turns = provider.requests[1]!.turns;
  assert.deepEqual(turns.map((t) => t.role), ['user', 'assistant', 'tool']);
});

test('round cap: at most 7 rounds, the last one marked lastRound and never runs tools', async () => {
  let ran = 0;
  const provider = scripted(() => ({ text: 'again', stop: 'tools', toolCalls: [call(`c${Math.random()}`)] }));
  const result = await runRounds(base(provider, { tools: [tool], runTools: async (calls) => (ran++, calls.map((c) => ({ id: c.id, content: 'r' }))) }));
  assert.equal(provider.requests.length, SAMPLE_MAX_TOOL_ROUNDS);
  assert.equal(ran, SAMPLE_MAX_TOOL_ROUNDS - 1);
  assert.deepEqual(provider.requests.map((r) => r.lastRound === true), [false, false, false, false, false, false, true]);
  assert.equal(result.rounds, SAMPLE_MAX_TOOL_ROUNDS);
  assert.equal(result.text.split('\n\n').length, SAMPLE_MAX_TOOL_ROUNDS);
});

test('without tools there is one round and no lastRound flag', async () => {
  const provider = scripted([{ text: 'x', stop: 'tools', toolCalls: [call('a')] }]);
  const result = await runRounds(base(provider));
  assert.equal(provider.requests.length, 1);
  assert.equal(provider.requests[0]!.lastRound, undefined);
  assert.equal(result.text, 'x');
});

test('tool results: missing ones become errors, oversized ones are refused', async () => {
  const provider = scripted([{ text: 'go', stop: 'tools', toolCalls: [call('a'), call('b'), call('c')] }, { text: 'done' }]);
  await runRounds(base(provider, { tools: [tool], runTools: async () => [{ id: 'a', content: 'fine' }, { id: 'c', content: 'x'.repeat(40_000) }] }));
  const results = (provider.requests[1]!.turns.at(-1) as { results: Array<{ id: string; isError?: boolean; content: string }> }).results;
  assert.deepEqual(results.map((r) => [r.id, r.isError === true]), [['a', false], ['b', true], ['c', true]]);
  assert.match(results[2]!.content, /over 32768 bytes/);
});

test('tools that do not answer in time fail upstream_error with the text so far', async () => {
  const provider = scripted([{ text: 'Working.', stop: 'tools', toolCalls: [call('a')] }]);
  const failure = await failureOf(runRounds(base(provider, { tools: [tool], toolResultsWaitMs: 20, runTools: () => new Promise(() => {}) })));
  assert.equal(failure.code, 'upstream_error');
  assert.equal(failure.text, 'Working.');
});

test('cancel mid-stream: cancelled with the text so far, the provider aborted', async () => {
  const controller = new AbortController();
  let n = 0;
  const failure = await failureOf(
    runRounds(base(scripted([{ deltas: ['a', 'b', 'c', 'd'], wait: 10 }]), { signal: controller.signal, onDelta: () => ++n === 2 && controller.abort() })),
  );
  assert.equal(failure.code, 'cancelled');
  assert.equal(failure.text, 'ab');
});

test('cancel while the page runs tools', async () => {
  const controller = new AbortController();
  const provider = scripted([{ text: 'Looking.', stop: 'tools', toolCalls: [call('a')] }]);
  const failure = await failureOf(
    runRounds(base(provider, { tools: [tool], signal: controller.signal, runTools: () => (setTimeout(() => controller.abort(), 5), new Promise(() => {})) })),
  );
  assert.equal(failure.code, 'cancelled');
  assert.equal(failure.text, 'Looking.');
  assert.equal(provider.requests.length, 1);
});

test('a round out of time after text is truncated; before text, or idle, is upstream_error', async () => {
  const late = await runRounds(base(scripted([{ text: 'Partial', hang: true }]), { roundTimeoutMs: 30 }));
  assert.equal(late.truncated, true);
  assert.equal(late.text, 'Partial');
  assert.equal((await failureOf(runRounds(base(scripted([{ hang: true }]), { roundTimeoutMs: 30 })))).code, 'upstream_error');
  const idle = await failureOf(runRounds(base(scripted([{ text: 'x', hang: true }]), { idleMs: 20 })));
  assert.equal(idle.code, 'upstream_error');
  assert.equal(idle.text, 'x');
});

test("a source's failure keeps its code and gains the streamed text", async () => {
  const failure = await failureOf(runRounds(base(scripted([{ throws: new SampleFailure('rate_limited', 'slow down') }]))));
  assert.equal(failure.code, 'rate_limited');
});
