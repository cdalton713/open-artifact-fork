import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DshModelCatalog, DshSessionController } from '../src/server/dsh.ts';
import { modelId, selectionOf, sessionModelsOf, startSession, startsSessions, workspaceFor } from '../src/server/sessions.ts';

const CATALOG: DshModelCatalog = {
  default: { provider: 'deepseek-account', model: 'deepseek-reasoner', reasoningEffort: 'high' },
  groups: [
    {
      id: 'deepseek-account',
      name: 'DeepSeek',
      models: [
        { id: 'deepseek-chat', name: 'DeepSeek Chat' },
        {
          id: 'deepseek-reasoner',
          name: 'DeepSeek Reasoner',
          reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }, { id: 'max' }], defaultEffort: 'low' },
        },
      ],
    },
    // A provider whose model names have a slash, and a default effort the model does not offer.
    { id: 'openrouter', models: [{ id: 'vendor/model-x', reasoning: { efforts: [{ id: 'on', name: 'On' }], defaultEffort: 'gone' } }] },
    { id: 'empty', name: 'Empty' },
  ],
};

describe('the models a new DSH session can run on', () => {
  it('lists every model under its provider, with its efforts and the app default', () => {
    assert.deepEqual(sessionModelsOf(CATALOG), {
      models: [
        { id: 'deepseek-account/deepseek-chat', label: 'DeepSeek Chat', group: 'DeepSeek' },
        {
          id: 'deepseek-account/deepseek-reasoner',
          label: 'DeepSeek Reasoner',
          group: 'DeepSeek',
          efforts: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }, { id: 'max', label: 'max' }],
          defaultEffort: 'low',
        },
        { id: 'openrouter/vendor/model-x', label: 'vendor/model-x', group: 'openrouter', efforts: [{ id: 'on', label: 'On' }] },
      ],
      default: { model: 'deepseek-account/deepseek-reasoner', effort: 'high' },
    });
  });

  it('says no default it does not list, and nothing for no catalog', () => {
    assert.deepEqual(sessionModelsOf({ ...CATALOG, default: { provider: 'gone', model: 'x' } }).default, undefined);
    // The default model is listed but not with that effort: the model alone.
    assert.deepEqual(sessionModelsOf({ ...CATALOG, default: { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'high' } }).default, {
      model: 'deepseek-account/deepseek-chat',
    });
    assert.deepEqual(sessionModelsOf(null), { models: [] });
    assert.deepEqual(sessionModelsOf({}), { models: [] });
  });

  it('finds the model an id names in the catalog, also when its name has a slash', () => {
    assert.deepEqual(selectionOf(CATALOG, 'deepseek-account/deepseek-reasoner', 'max'), { provider: 'deepseek-account', model: 'deepseek-reasoner', reasoningEffort: 'max' });
    assert.deepEqual(selectionOf(CATALOG, 'openrouter/vendor/model-x'), { provider: 'openrouter', model: 'vendor/model-x' });
    // An effort the model does not offer is left out; an id that is not listed names nothing.
    assert.deepEqual(selectionOf(CATALOG, 'deepseek-account/deepseek-chat', 'high'), { provider: 'deepseek-account', model: 'deepseek-chat' });
    assert.equal(selectionOf(CATALOG, 'deepseek-account/gone'), undefined);
    assert.equal(selectionOf(null, 'deepseek-account/deepseek-chat'), undefined);
    assert.equal(modelId({ provider: 'p', model: 'm' }), 'p/m');
  });
});

describe('the workspace a new DSH session joins', () => {
  const workspaces = [
    { id: 'w1', path: '/Users/me/Documents/deepseek-harness/default-workspace' },
    { id: 'w2', path: '/Users/me/code/app' },
    { id: 'w3', path: '/Users/me/code/app/packages/site' },
  ];

  it('is the innermost one whose folder holds the artifact, else the first listed', () => {
    assert.equal(workspaceFor(workspaces, '/Users/me/code/app/artifacts/deck')?.id, 'w2');
    assert.equal(workspaceFor(workspaces, '/Users/me/code/app/packages/site/artifacts/deck')?.id, 'w3');
    assert.equal(workspaceFor(workspaces, '/Users/me/code/app')?.id, 'w2');
    // A sibling folder with the same prefix is not inside.
    assert.equal(workspaceFor(workspaces, '/Users/me/code/app-two/artifacts/deck')?.id, 'w1');
    assert.equal(workspaceFor(workspaces, '/Users/me/OpenArtifacts/Inbox/deck')?.id, 'w1');
    assert.equal(workspaceFor(workspaces, '')?.id, 'w1');
    assert.equal(workspaceFor([], '/Users/me/code/app'), undefined);
  });
});

/** A session controller that records what it was asked. */
function fakeController(over: Partial<DshSessionController> = {}) {
  const calls: Array<[string, unknown]> = [];
  const controller: DshSessionController = {
    create: async (request) => {
      calls.push(['create', request]);
      return { sessionId: 's-new' };
    },
    selectModel: async (request) => void calls.push(['selectModel', request]),
    modelCatalog: async () => CATALOG,
    prompt: async (request, signal) => {
      assert.equal(signal.aborted, false);
      calls.push(['prompt', { ...request, requestId: typeof request.requestId === 'string' && request.requestId.length > 0 }]);
    },
    ...over,
  };
  return { controller, calls };
}

describe('starting a DSH session for an artifact', () => {
  const root = '/Users/me/code/app/artifacts/deck';
  const workspaces = [{ id: 'w1', path: '/Users/me/default' }, { id: 'w2', path: '/Users/me/code/app' }];
  const prompt = (text: string) => ['prompt', { requestId: true, sessionId: 's-new', mode: 'queue', content: [{ type: 'text', text }] }];

  it('creates the session in the artifact\'s workspace, picks the model and effort, then sends the message', async () => {
    const { controller, calls } = fakeController();
    assert.ok(startsSessions(controller));
    const session = await startSession({ controller, workspaces }, { text: 'Make a deck', root, model: 'deepseek-account/deepseek-chat' });
    assert.equal(session, 's-new');
    assert.deepEqual(calls, [
      ['create', { workspaceId: 'w2' }],
      ['selectModel', { sessionId: 's-new', provider: 'deepseek-account', model: 'deepseek-chat' }],
      prompt('Make a deck'),
    ]);

    const again = fakeController();
    await startSession({ controller: again.controller as never, workspaces }, { text: 'Go', root, model: 'deepseek-account/deepseek-reasoner', effort: 'max' });
    assert.deepEqual(again.calls[1], ['selectModel', { sessionId: 's-new', provider: 'deepseek-account', model: 'deepseek-reasoner', reasoningEffort: 'max' }]);
  });

  it('selects nothing for no model, and nothing for what DSH already starts a session on', async () => {
    const plain = fakeController();
    await startSession({ controller: plain.controller as never, workspaces: [], cwd: '/work' }, { text: 'Go', root });
    assert.deepEqual(plain.calls, [['create', { cwd: '/work' }], prompt('Go')]);

    const usual = fakeController();
    await startSession({ controller: usual.controller as never, workspaces: [] }, { text: 'Go', root, model: 'deepseek-account/deepseek-reasoner', effort: 'high' });
    assert.deepEqual(usual.calls, [['create', {}], prompt('Go')]);
  });

  it('starts nothing for a model or an effort DSH does not list now', async () => {
    const { controller, calls } = fakeController();
    await assert.rejects(startSession({ controller: controller as never, workspaces }, { text: 'Go', root, model: 'deepseek-account/gone' }), /does not list the model/);
    await assert.rejects(startSession({ controller: controller as never, workspaces }, { text: 'Go', root, model: 'deepseek-account/deepseek-chat', effort: 'high' }), /does not offer the reasoning effort/);
    assert.deepEqual(calls, []);

    // A DSH with no catalog cannot pick a model, and one that cannot start a session is not asked to.
    const old = fakeController({ modelCatalog: undefined });
    await assert.rejects(startSession({ controller: old.controller as never, workspaces }, { text: 'Go', root, model: 'deepseek-account/deepseek-chat' }), /cannot pick/);
    assert.deepEqual(old.calls, []);
    assert.equal(startsSessions({ resolveAgent: () => undefined }), false);
    assert.equal(startsSessions(undefined), false);
  });

  it('fails when DSH refuses the model or the message', async () => {
    const refused = fakeController({ selectModel: async () => Promise.reject(new Error('session/model-unavailable')) });
    await assert.rejects(startSession({ controller: refused.controller as never, workspaces }, { text: 'Go', root, model: 'deepseek-account/deepseek-chat' }), /model-unavailable/);
    assert.deepEqual(refused.calls.map(([name]) => name), ['create']);
  });
});
