/**
 * The consent dialog's model and effort: which selected source offers them, what they start with, and the
 * `models.set` that keeps a change on the source (none when nothing changed).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HarnessCliChoiceView, ModelProviderView, ModelsListResponse } from '@openartifactsai/protocol';
import { choiceEfforts, choiceRequest, choiceSourceName, choiceStart, choosesModel, keySourceModels, sourceChoiceOf } from '../src/lib/source-choice.ts';

const cli = (over: Partial<HarnessCliChoiceView> = {}): HarnessCliChoiceView => ({
  model: true,
  efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  lists: true,
  known: [],
  defaults: { default: 'fake-small' },
  choice: { models: { quick: 'fake-next' }, effort: 'high' },
  applies: true,
  ...over,
});

const key: ModelProviderView = {
  name: 'my-openai',
  kind: 'openai',
  label: 'My OpenAI',
  baseUrl: 'https://api.example.test/v1',
  host: 'api.example.test',
  hasKey: true,
  keyHint: 'abcd',
  models: { default: 'gpt-6', quick: 'gpt-6-mini' },
  allowModels: ['gpt-6', 'gpt-6-pro'],
};

const list = (harness: HarnessCliChoiceView | undefined): Pick<ModelsListResponse, 'providers' | 'harnesses'> =>
  ({
    providers: [key],
    harnesses: [{ provider: 'harness:fake', title: 'Fake CLI', available: true, ...(harness ? { cli: harness } : {}) }],
  }) as Pick<ModelsListResponse, 'providers' | 'harnesses'>;

test('only a source whose model or effort can be chosen offers them', () => {
  assert.equal(sourceChoiceOf(null, list(cli())), null);
  assert.equal(sourceChoiceOf('harness:fake', null), null);
  assert.equal(sourceChoiceOf('harness:fake', list(undefined)), null, 'no command line');
  assert.equal(sourceChoiceOf('harness:fake', list(cli({ applies: false }))), null, 'its adapter or MCP client answers');
  assert.equal(sourceChoiceOf('harness:fake', list(cli({ model: false, efforts: [] }))), null, 'takes neither');
  assert.equal(sourceChoiceOf('harness:other', list(cli())), null);
  assert.equal(sourceChoiceOf('missing', list(cli())), null);
  const app = sourceChoiceOf('harness:fake', list(cli()));
  assert.equal(app?.kind, 'harness');
  assert.equal(app?.kind === 'harness' && app.name, 'fake');
  assert.equal(sourceChoiceOf('my-openai', list(cli()))?.kind, 'key');
  assert.equal(app && choiceSourceName(app), 'Fake CLI');
  const named = sourceChoiceOf('my-openai', list(cli()));
  assert.equal(named && choiceSourceName(named), 'My OpenAI');

  const effortOnly = sourceChoiceOf('harness:fake', list(cli({ model: false })));
  assert.ok(effortOnly);
  assert.equal(choosesModel(effortOnly), false);
  assert.deepEqual(choiceEfforts(effortOnly), ['low', 'medium', 'high', 'xhigh', 'max']);
  const keyed = sourceChoiceOf('my-openai', list(cli()));
  assert.ok(keyed);
  assert.equal(choosesModel(keyed), true);
  assert.deepEqual(choiceEfforts(keyed), ['low', 'medium', 'high']);
});

test('it starts with what the source has', () => {
  const app = sourceChoiceOf('harness:fake', list(cli()));
  assert.ok(app);
  assert.deepEqual(choiceStart(app), { model: '', effort: 'high' });
  const keyed = sourceChoiceOf('my-openai', list(cli()));
  assert.ok(keyed);
  assert.deepEqual(choiceStart(keyed), { model: 'gpt-6', effort: '' });
  assert.deepEqual(keySourceModels(key), [{ id: 'gpt-6' }, { id: 'gpt-6-mini' }, { id: 'gpt-6-pro' }]);
});

test("a change to an app's choice keeps its other tiers", () => {
  const app = sourceChoiceOf('harness:fake', list(cli()));
  assert.ok(app);
  assert.equal(choiceRequest(app, { model: '', effort: 'high' }), null, 'nothing changed');
  assert.deepEqual(choiceRequest(app, { model: 'fake-large', effort: 'xhigh' }), {
    harness: { name: 'fake', choice: { models: { default: 'fake-large', quick: 'fake-next' }, effort: 'xhigh' } },
  });
  assert.deepEqual(choiceRequest(app, { model: '', effort: '' }), { harness: { name: 'fake', choice: { models: { quick: 'fake-next' } } } });
});

test("a change to a key source's model and effort keeps its key", () => {
  const keyed = sourceChoiceOf('my-openai', list(cli()));
  assert.ok(keyed);
  assert.equal(choiceRequest(keyed, { model: 'gpt-6', effort: '' }), null, 'nothing changed');
  assert.equal(choiceRequest(keyed, { model: ' ', effort: '' }), null, 'a key source names a model');
  const request = choiceRequest(keyed, { model: 'gpt-6-pro', effort: 'low' });
  assert.ok(request && 'provider' in request);
  assert.equal(request.name, 'my-openai');
  const provider = request.provider as unknown as { models: Record<string, string>; effort?: string; apiKey?: string };
  assert.equal(provider.models.default, 'gpt-6-pro');
  assert.equal(provider.models.quick, 'gpt-6-mini');
  assert.equal(provider.effort, 'low');
  assert.equal(provider.apiKey, undefined, 'the saved key is kept, never sent back');
});
