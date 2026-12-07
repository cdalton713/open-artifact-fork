/**
 * Sheets over the editor runtime's `sample`: the page's permissions read the person's grants (`sample.state()`), so a
 * background ask never opens a consent dialog by itself, and the agent sampler asks the model through `sample.json`,
 * with the data behind a tool, mends a reply that is nearly JSON, and turns a refusal into "not to be had". Where the
 * host serves no `sample` (an older one, or a guest) the features that ask a model are not available.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSampleFunction, type SampleCapability, type SampleEndEvent, type SampleTransport } from '@openartifactsai/runtime';
import { samplePermissions } from '../src/host/sample-permissions.ts';
import { createAgentSampler, READ_DATA_TOOL_NAME } from '../src/agent/sampling.ts';

type Stub = Pick<SampleCapability, 'state'>;
const stub = (state: 'granted' | 'denied' | 'none' | Error): Stub => ({ state: () => (state instanceof Error ? Promise.reject(state) : Promise.resolve(state)) });

test('permissions: granted only once the grants cover it, prompt before, denied when declined or not served', async () => {
  assert.equal(await samplePermissions(stub('granted')).state('sample'), 'granted');
  assert.equal(await samplePermissions(stub('none')).state('sample'), 'prompt');
  assert.equal(await samplePermissions(stub('denied')).state('sample'), 'denied');
  assert.equal(await samplePermissions(stub(new Error('down'))).state('sample'), 'prompt');
  assert.equal(await samplePermissions(null).state('sample'), 'denied');
  assert.equal(await samplePermissions(stub('granted')).state('camera'), 'denied');
  assert.deepEqual(await samplePermissions(stub('none')).request(['sample', 'camera']), { sample: 'prompt', camera: 'denied' });
});

test('permissions.request asks the person through sample.request; state never does', async () => {
  let asks = 0;
  const askable = { state: async () => 'none' as const, request: async () => (asks++, 'granted' as const) };
  assert.equal(await samplePermissions(askable).state('sample'), 'prompt');
  assert.equal(asks, 0, 'reading the state asks nothing');
  assert.deepEqual(await samplePermissions(askable).request(['sample', 'sample']), { sample: 'granted' });
  assert.equal(asks, 1, 'one ask');
  const closed = { state: async () => 'none' as const, request: async () => 'none' as const };
  assert.deepEqual(await samplePermissions(closed).request(['sample']), { sample: 'prompt' }, 'closed without an answer');
  const broken = { state: async () => 'granted' as const, request: () => Promise.reject(new Error('gone')) };
  assert.deepEqual(await samplePermissions(broken).request(['sample']), { sample: 'prompt' });
});

/** A sample function over a transport that answers each call with what `reply` says, running its tools first. */
function fakeSample(reply: (input: string, tools: { name: string }[]) => Promise<SampleEndEvent> | SampleEndEvent, state: 'granted' | 'none' = 'granted') {
  const asked: { input: string; modelTier: string; options: Parameters<SampleTransport['start']>[3] }[] = [];
  let listener: ((m: { call: string; event: { t: 'tool'; round: number; calls: { id: string; name: string; input: unknown }[] } }) => void) | null = null;
  const results: unknown[] = [];
  let resume: (() => void) | null = null;
  const transport: SampleTransport = {
    start: async (call, input, modelTier, options) => {
      asked.push({ input: String(input), modelTier, options });
      const tools = (options.tools as { name: string }[] | undefined) ?? [];
      if (tools.length) {
        const read = new Promise<void>((r) => (resume = r));
        listener?.({ call, event: { t: 'tool', round: 1, calls: tools.map((t, i) => ({ id: `c${i}`, name: t.name, input: {} })) } });
        await read;
      }
      return reply(String(input), tools);
    },
    toolResults: async (_call, r) => (results.push(r), resume?.(), true),
    cancel: async () => {},
    readLimits: async () => ({ maxPromptBytes: 1e6 }),
    readState: async () => state,
    onEvent: (l) => ((listener = l as never), () => {}),
  };
  const sample = createSampleFunction(transport) as SampleCapability;
  sample.state = () => transport.readState();
  const page = { use: async (name: string) => (name === 'sample' ? sample : name === 'permissions' ? samplePermissions(sample) : null) };
  return { page, asked, results };
}

const done = (text: string): SampleEndEvent => ({ t: 'done', text, truncated: false, modelTierApplied: 'quick' });

test('the sampler asks the model through sample.json, the data behind its read tool', async () => {
  const { page, asked, results } = fakeSample(() => done('{"format":"0.0%"}'));
  const faults: unknown[] = [];
  const sampler = createAgentSampler(() => page, (f) => faults.push(f), { mendsReplies: true });
  assert.equal(await sampler.isAvailable(), true);
  const reply = await sampler.ask({ words: 'Show as percent', data: 'A1: 0.25' }, () => {});
  assert.deepEqual(reply, { kind: 'answered', answer: { format: '0.0%' } });
  assert.equal(asked[0]!.modelTier, 'quick');
  assert.equal(asked[0]!.options.format, 'json');
  assert.deepEqual((asked[0]!.options.tools as { name: string }[]).map((t) => t.name), [READ_DATA_TOOL_NAME]);
  assert.deepEqual(results, [[{ id: 'c0', content: 'A1: 0.25' }]]);
  assert.deepEqual(faults, []);
});

test('a reply that is not quite JSON is mended by the feature’s own mender', async () => {
  const { page } = fakeSample(() => done('Here you go: ["sort-ascending", "freeze-r'));
  const sampler = createAgentSampler(() => page, () => {}, { mendsReplies: (reply) => (reply.includes('"sort-ascending"') ? ['sort-ascending'] : undefined) });
  assert.deepEqual(await sampler.ask({ words: 'Sort and freeze', data: null }, () => {}), { kind: 'answered', answer: ['sort-ascending'], isMended: true });
});

test('a background ask waits for the grant: none yet means not asked, and the model never hears of it', async () => {
  const { page, asked } = fakeSample(() => done('{}'), 'none');
  const sampler = createAgentSampler(() => page, () => {}, { mendsReplies: true });
  assert.deepEqual(await sampler.askIfAllowed({ words: 'Summarize', data: null }), { kind: 'isYetToBeAllowed' });
  assert.equal(asked.length, 0);
});

test('declined in the dialog: not to be had; a host without sample: not available', async () => {
  const { page } = fakeSample(() => ({ t: 'error', code: 'not_granted', message: 'Declined.' }));
  const sampler = createAgentSampler(() => page, () => {}, { mendsReplies: true });
  assert.deepEqual(await sampler.ask({ words: 'x', data: null }, () => {}), { kind: 'notToBeHad' });
  assert.equal(await sampler.isAvailable(), true, 'a decline holds for that call: the person may allow it next time');

  const none = createAgentSampler(() => ({ use: async () => null }), () => {}, { mendsReplies: true });
  assert.equal(await none.isAvailable(), false);
  assert.deepEqual(await none.ask({ words: 'x', data: null }, () => {}), { kind: 'notToBeHad' });
});
