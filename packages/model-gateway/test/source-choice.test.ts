/**
 * The person's choice of a source's model and effort: a source's `effort` answers when the page says none (the page's
 * wins), and the cache keeps answers of another model or effort apart; `models.json`'s `harness` section and a key
 * source's `effort`, as read and as `models.set` changes them.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelsFile, SampleWireOptions } from '@openartifactsai/protocol';
import {
  applyModelsSet,
  keySource,
  ModelGateway,
  modelsFileOf,
  providerView,
  type GatewayCall,
  type ModelProvider,
  type ResolvedSource,
  type RoundRequest,
} from '../src/index.ts';

/** A source that answers with the model and effort it was given, and remembers each request. */
function recording(): { provider: ModelProvider; requests: RoundRequest[] } {
  const requests: RoundRequest[] = [];
  return {
    requests,
    provider: {
      describe: () => ({ label: 'Rec', host: '', tiers: ['default'], images: false, tools: false, stream: false }),
      async round(request, onDelta) {
        requests.push(request);
        const text = `${request.model}/${request.effort ?? 'none'}`;
        onDelta(text);
        return { text, stop: 'end', model: request.model, usage: { input: 1, output: 1 } };
      },
    },
  };
}

function gatewayWith(source: () => ResolvedSource): ModelGateway {
  return new ModelGateway({ host: { authorize: async () => source(), preview: () => source() } });
}

function call(options: SampleWireOptions = {}): GatewayCall {
  return {
    context: { artifactId: 'art', typeId: 'page', imagesDeclared: false },
    input: 'Hi',
    modelTier: 'default',
    options,
    onDelta: () => undefined,
    signal: new AbortController().signal,
  };
}

test("a source's effort answers when the page names none; the page's own effort wins", async () => {
  const { provider, requests } = recording();
  const gateway = gatewayWith(() => ({ ref: 'harness:x', provider, models: { default: 'm1' }, effort: 'xhigh' }));
  assert.equal((await gateway.sample(call({ cache: false }))).text, 'm1/xhigh');
  assert.equal((await gateway.sample(call({ cache: false, effort: 'low' }))).text, 'm1/low');
  assert.deepEqual(requests.map((r) => r.effort), ['xhigh', 'low']);
});

test('the cache keeps the answers of another model or effort apart', async () => {
  const { provider, requests } = recording();
  let source: ResolvedSource = { ref: 'harness:x', provider, models: { default: 'm1' } };
  const gateway = gatewayWith(() => source);
  assert.equal((await gateway.sample(call())).text, 'm1/none');
  assert.equal((await gateway.sample(call())).text, 'm1/none', 'the same call: from the cache');
  assert.equal(requests.length, 1);
  source = { ...source, models: { default: 'm2' } };
  assert.equal((await gateway.sample(call())).text, 'm2/none', 'the person chose another model: asked again');
  source = { ...source, effort: 'high' };
  assert.equal((await gateway.sample(call())).text, 'm2/high', 'and another effort');
  assert.equal(requests.length, 3);
});

test("models.json: a key source's effort, and the harness section, as read", () => {
  const read = modelsFileOf({
    providers: {
      a: { kind: 'openai', models: { default: 'gpt' }, effort: 'high' },
      b: { kind: 'openai', models: { default: 'gpt' }, effort: 'max' },
    },
    harness: {
      copilot: { models: { default: ' claude-sonnet-5.5 ', quick: '' }, effort: 'xhigh' },
      cursor: { models: { default: '--yolo' } },
      'bad name!': { effort: 'low' },
      codex: {},
    },
  });
  assert.equal(read.providers.a!.effort, 'high');
  assert.equal(read.providers.b, undefined, 'a key source takes low, medium or high only');
  assert.deepEqual(read.harness, { copilot: { models: { default: 'claude-sonnet-5.5' }, effort: 'xhigh' } }, 'an unusable or empty choice is left out');
  assert.equal(providerView('a', read.providers.a!).effort, 'high');
  assert.equal(keySource('a', read.providers.a!).effort, 'high');
});

test('models.set: a harness choice is set, checked by the host, and forgotten; a key source keeps its effort', () => {
  const start: ModelsFile = { providers: {} };
  const checked: string[] = [];
  const check = (name: string, choice: { effort?: string }): string | null => {
    checked.push(name);
    return choice.effort === 'max' ? 'effort: Copilot takes low, medium, high.' : null;
  };
  const set = applyModelsSet(start, { harness: { name: 'copilot', choice: { models: { default: 'claude-sonnet-5.5' }, effort: 'high' } } }, check);
  assert.deepEqual(set.models.harness, { copilot: { models: { default: 'claude-sonnet-5.5' }, effort: 'high' } });
  assert.match(set.said[0]!, /copilot/);
  assert.deepEqual(checked, ['copilot']);
  assert.throws(() => applyModelsSet(set.models, { harness: { name: 'copilot', choice: { effort: 'max' } } }, check), /Copilot takes low, medium, high/);
  assert.throws(() => applyModelsSet(set.models, { harness: { name: 'copilot', choice: { models: { default: '-x' } } } }, check), /models\.default/);
  assert.throws(() => applyModelsSet(set.models, { harness: { name: 'copilot', choice: { effort: 'ultra' as 'max' } } }, check), /effort/);
  assert.throws(() => applyModelsSet(start, { harness: { name: 'copilot', choice: { effort: 'low' } } }), /no agent apps here/, 'a host without agent apps refuses');
  const forgot = applyModelsSet(set.models, { harness: { name: 'copilot', choice: {} } }, check);
  assert.equal(forgot.models.harness, undefined);
  const key = applyModelsSet(start, { name: 'k', provider: { kind: 'anthropic', models: { default: 'claude' }, effort: 'low' } });
  assert.equal(key.models.providers.k!.effort, 'low');
  assert.throws(() => applyModelsSet(start, { name: 'k', provider: { kind: 'anthropic', models: { default: 'claude' }, effort: 'xhigh' as 'low' } }), /effort/);
});
