import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { DEFAULT_ANTHROPIC_MODELS, DEFAULT_MODEL_BASE_URLS, type GrantAskEvent, type GrantChoice, type ModelsListResponse, type ShellBoot } from '@openartifactsai/protocol';
import { createLibraryApi, parseLibraryEvent, type FetchLike } from '../src/lib/api.ts';
import { translate, type MessageKey } from '../src/lib/i18n.ts';
import {
  draftOfView,
  draftProblem,
  emptyDraft,
  modelOptions,
  newSourceKey,
  providerConfigOf,
  redactKey,
  saveRequestOf,
  saveSource,
  savedKeyText,
  sourceKeyOf,
  testRequestOf,
  withKind,
  type SourceDraft,
} from '../src/lib/model-sources.ts';
import {
  ADD_SOURCE,
  ALLOW_SCOPES,
  SCOPE_LABELS,
  answerOf,
  bodyKey,
  canAllow,
  choiceRows,
  choicesOfModels,
  isRequestAsk,
  requestAskOf,
  requestRecordOf,
  requestStateOf,
  coveredAsks,
  initialChoice,
  keptChoice,
  shownAsk,
  withAsk,
  withoutAsks,
  withPending,
} from '../src/shell/grant.ts';
import { useShell } from '../src/shell/store.ts';

const say = (key: MessageKey, vars?: Record<string, string | number>): string => translate('en', key, vars);

const harness = (patch: Partial<GrantChoice> = {}): GrantChoice => ({ provider: 'harness:claude-code', kind: 'harness', label: 'Claude Code', available: true, note: 'Uses your Claude Code plan', ...patch });
const keySource = (patch: Partial<GrantChoice> = {}): GrantChoice => ({ provider: 'work-openai', kind: 'openai', label: 'OpenAI', host: 'api.openai.com', available: true, ...patch });

const askOf = (patch: Partial<GrantAskEvent> = {}): GrantAskEvent => ({
  type: 'grant/ask',
  ask: 'k1',
  artifactId: 'art_1',
  cap: 'sample',
  images: false,
  title: 'Weekly summary',
  choices: [harness(), keySource()],
  ...patch,
});

/** A fake fetch that records requests and answers from a table. */
function fakeFetch(answers: Record<string, { status?: number; body: unknown }>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const answer = answers[url.split('?')[0]!] ?? { status: 404, body: { code: 'not_found', message: 'none' } };
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  };
  return { fetch, calls };
}

describe('consent asks in the store', () => {
  beforeEach(() => {
    useShell.setState({ grantAsks: [], sampleUsed: {} });
    useShell.getState().setBoot({ id: 'art_1', title: 'Weekly summary', type: 'page', typeTitle: 'Page' } as ShellBoot);
  });

  it('opens on an ask for this artifact and ignores another artifact’s', () => {
    useShell.getState().addGrantAsk(askOf({ artifactId: 'art_2' }));
    assert.equal(shownAsk(useShell.getState().grantAsks), null);
    useShell.getState().addGrantAsk(askOf());
    assert.equal(shownAsk(useShell.getState().grantAsks)?.ask, 'k1');
  });

  it('keeps a second ask behind the first instead of stacking it, and ignores a repeat', () => {
    const store = useShell.getState();
    store.addGrantAsk(askOf());
    store.addGrantAsk(askOf());
    store.addGrantAsk(askOf({ ask: 'k2' }));
    assert.deepEqual(useShell.getState().grantAsks.map((a) => a.ask), ['k1', 'k2']);
    assert.equal(shownAsk(useShell.getState().grantAsks)?.ask, 'k1');
  });

  it('closes when the ask is answered elsewhere, leaving the state as it was for an unknown one', () => {
    const store = useShell.getState();
    store.addGrantAsk(askOf());
    const before = useShell.getState().grantAsks;
    store.removeGrantAsks(['other']);
    assert.equal(useShell.getState().grantAsks, before);
    store.removeGrantAsks(['k1']);
    assert.equal(shownAsk(useShell.getState().grantAsks), null);
  });

  it('opens for a question grants.list says is open (a late Shell), once, and only this artifact’s', () => {
    const asks = useShell.getState().grantAsks;
    assert.equal(withPending(asks, undefined, 'art_1'), asks);
    const pending = [askOf({ artifactId: 'art_2', ask: 'k0' }), askOf(), askOf()];
    const next = withPending(asks, pending, 'art_1');
    assert.deepEqual(next.map((a) => a.ask), ['k1']);
    assert.equal(withPending(next, pending, 'art_1'), next, 'already shown: the same list');
  });

  it('keeps the latest sample/used of each artifact', () => {
    const used = (running: number, artifactId = 'art_1') => ({
      type: 'sample/used' as const, artifactId, phase: 'end' as const, provider: 'harness:claude-code', source: 'Claude Code', running,
      today: { calls: running, input: 1, output: 2, estimated: 0, unreported: 0 },
    });
    useShell.getState().setSampleUsed(used(1));
    useShell.getState().setSampleUsed(used(2));
    useShell.getState().setSampleUsed(used(5, 'art_2'));
    assert.equal(useShell.getState().sampleUsed.art_1?.running, 2);
    assert.equal(useShell.getState().sampleUsed.art_2?.running, 5);
  });
});

describe('the consent dialog’s rows', () => {
  it('names a key source with its host and says it is the person’s key; a Harness says its note', () => {
    const rows = choiceRows(askOf(), [], say);
    assert.deepEqual(rows.map((r) => [r.label, r.detail]), [
      ['Claude Code', 'through the app · Uses your Claude Code plan'],
      ['OpenAI · api.openai.com', 'Your API key'],
    ]);
  });

  it('a Harness row says how the app answers: over MCP, or its command line', () => {
    const rows = choiceRows(askOf({ choices: [harness({ way: 'mcp' }), harness({ provider: 'harness:codex', label: 'Codex', note: undefined, way: 'cli' })] }), [], say);
    assert.deepEqual(rows.map((r) => r.detail), ['through the app (MCP) · Uses your Claude Code plan', 'through its command line']);
  });

  it('disables an unavailable choice with its reason, or a plain one', () => {
    const rows = choiceRows(askOf({ choices: [harness({ available: false, reason: 'Claude Code is not connected' }), keySource({ available: false })] }), [], say);
    assert.deepEqual(rows.map((r) => [r.disabled, r.reason]), [[true, 'Claude Code is not connected'], [true, 'Not available now']]);
  });

  it('adds the sources added here after the ask’s, once', () => {
    const added = [{ provider: 'mine', kind: 'anthropic' as const, label: 'Mine', host: 'api.anthropic.com', keyText: '••••abcd' }];
    const rows = choiceRows(askOf(), added, say);
    assert.deepEqual(rows.at(-1), { provider: 'mine', label: 'Mine · api.anthropic.com', detail: 'Your API key ••••abcd', disabled: false, reason: '' });
    assert.equal(choiceRows(askOf({ choices: [keySource({ provider: 'mine' })] }), added, say).length, 1);
  });

  it('preselects the ask’s preselect when it can be picked, else the first that can', () => {
    const ask = askOf({ choices: [harness({ available: false }), keySource(), keySource({ provider: 'b' })], preselect: 'b' });
    assert.equal(initialChoice(choiceRows(ask, [], say), 'b'), 'b');
    assert.equal(initialChoice(choiceRows(ask, [], say), 'harness:claude-code'), 'work-openai');
    assert.equal(initialChoice(choiceRows(askOf({ choices: [harness({ available: false })] }), [], say), undefined), null);
  });

  it('keeps a selection that can still be picked, and the add-a-source row', () => {
    const rows = choiceRows(askOf(), [], say);
    assert.equal(keptChoice(rows, 'work-openai', 'harness:claude-code'), 'work-openai');
    assert.equal(keptChoice(rows, ADD_SOURCE, undefined), ADD_SOURCE);
    assert.equal(keptChoice(rows, 'gone', 'harness:claude-code'), 'harness:claude-code');
  });

  it('allows (and Enter answers) only with a source that can be picked', () => {
    const rows = choiceRows(askOf({ choices: [harness({ available: false }), keySource()] }), [], say);
    assert.equal(canAllow(rows, 'work-openai'), true);
    assert.equal(canAllow(rows, 'harness:claude-code'), false);
    assert.equal(canAllow(rows, ADD_SOURCE), false);
    assert.equal(canAllow(rows, null), false);
  });

  it('says text, or text and images', () => {
    assert.equal(say(bodyKey({ images: false })).includes('images'), false);
    assert.equal(say(bodyKey({ images: true })).includes('text and images'), true);
  });

  it('says when the model may search the web', () => {
    for (const images of [false, true]) {
      const said = say(bodyKey({ images, webSearch: true }));
      assert.ok(said.startsWith(say(bodyKey({ images }))));
      assert.match(said, /search the web.*outside search service.*charge your key/);
      assert.doesNotMatch(say(bodyKey({ images })), /search/);
    }
  });
});

describe('the consent dialog’s answers', () => {
  it('maps the split button to the three tiers', () => {
    assert.deepEqual(ALLOW_SCOPES, ['artifact', 'type', 'all']);
    assert.equal(say(SCOPE_LABELS.artifact), 'Allow this page');
    assert.equal(say(SCOPE_LABELS.type, { type: 'Sheets' }), 'Allow all Sheets artifacts');
    assert.equal(say(SCOPE_LABELS.all), 'Always allow, don’t ask again');
    assert.deepEqual(answerOf(askOf(), { allow: true, provider: 'work-openai', scope: 'type' }), { ask: 'k1', allow: true, provider: 'work-openai', scope: 'type' });
    assert.deepEqual(answerOf(askOf(), { allow: false }), { ask: 'k1', allow: false });
  });

  it('says a dialog closed without an answer is dismissed, and "Don\u2019t allow" is not', () => {
    assert.deepEqual(answerOf(askOf(), { allow: false, dismissed: true }), { ask: 'k1', allow: false, dismissed: true });
    assert.equal('dismissed' in answerOf(askOf(), { allow: false }), false);
    assert.equal('dismissed' in answerOf(askOf(), { allow: false, dismissed: false }), false);
  });

  it('answers the asks waiting behind with the same answer when it covers them', () => {
    const shown = askOf();
    const asks = [shown, askOf({ ask: 'k2' }), askOf({ ask: 'k3', images: true }), askOf({ ask: 'k4', choices: [harness()] }), askOf({ ask: 'k5', artifactId: 'art_2' })];
    const allow = answerOf(shown, { allow: true, provider: 'work-openai', scope: 'artifact' });
    assert.deepEqual(coveredAsks(asks, shown, allow).map((a) => a.ask), ['k2']);
    assert.deepEqual(coveredAsks(asks, shown, answerOf(shown, { allow: false })).map((a) => a.ask), ['k2', 'k3', 'k4']);
    assert.deepEqual(coveredAsks(asks, shown, answerOf(shown, { allow: false, dismissed: true })).map((a) => a.ask), ['k2', 'k3', 'k4']);
    assert.deepEqual(withoutAsks(asks, ['k1', 'k2']).map((a) => a.ask), ['k3', 'k4', 'k5']);
    assert.equal(withAsk(asks, askOf({ cap: 'mcp' as 'sample', ask: 'k9' }), 'art_1'), asks);
    // Nor does a yes to a page without web search answer one that declares it.
    const searching = askOf({ ask: 'k6', webSearch: true });
    assert.deepEqual(coveredAsks([shown, searching], shown, allow), []);
    assert.deepEqual(coveredAsks([shown, searching], searching, allow).map((a) => a.ask), ['k1']);
  });
});

describe('the add-a-model-source form', () => {
  it('starts with the official endpoint, and Anthropic’s three tier models for Anthropic only', () => {
    assert.equal(emptyDraft('openai').baseUrl, DEFAULT_MODEL_BASE_URLS.openai);
    assert.deepEqual(emptyDraft('openai').models, { default: '', quick: '', complex: '' });
    assert.deepEqual(emptyDraft('anthropic').models, { default: DEFAULT_ANTHROPIC_MODELS.default, quick: DEFAULT_ANTHROPIC_MODELS.quick, complex: DEFAULT_ANTHROPIC_MODELS.complex });
    assert.deepEqual(emptyDraft('gemini').models, { default: '', quick: '', complex: '' });
  });

  it('prefills the endpoint when the type changes, keeping an address of the person’s own', () => {
    const anthropic = withKind(emptyDraft('openai'), 'anthropic');
    assert.equal(anthropic.baseUrl, DEFAULT_MODEL_BASE_URLS.anthropic);
    assert.equal(anthropic.models.default, DEFAULT_ANTHROPIC_MODELS.default);
    const gemini = withKind(anthropic, 'gemini');
    assert.equal(gemini.baseUrl, DEFAULT_MODEL_BASE_URLS.gemini);
    assert.deepEqual(gemini.models, { default: '', quick: '', complex: '' });
    const proxy = withKind({ ...emptyDraft('openai'), baseUrl: 'http://localhost:11434/v1', models: { default: 'llama3', quick: '', complex: '' } }, 'anthropic');
    assert.equal(proxy.baseUrl, 'http://localhost:11434/v1');
    assert.deepEqual(proxy.models, { default: 'llama3', quick: DEFAULT_ANTHROPIC_MODELS.quick, complex: DEFAULT_ANTHROPIC_MODELS.complex });
    assert.equal(withKind({ ...emptyDraft('openai'), baseUrl: '' }, 'gemini').baseUrl, DEFAULT_MODEL_BASE_URLS.gemini);
  });

  it('checks the name, the endpoint and the default model', () => {
    const good: SourceDraft = { ...emptyDraft('openai'), name: 'Work OpenAI', models: { default: 'gpt-5', quick: '', complex: '' } };
    assert.equal(draftProblem(good, []), null);
    assert.equal(draftProblem({ ...good, name: '  ' }, []), 'sourceNameMissing');
    assert.equal(draftProblem({ ...good, name: 'harness:x' }, []), 'sourceNameReserved');
    assert.equal(draftProblem(good, ['work-openai']), 'sourceNameTaken');
    assert.equal(draftProblem({ ...good, baseUrl: 'api.openai.com' }, []), 'sourceEndpointBad');
    assert.equal(draftProblem({ ...good, baseUrl: 'ftp://x/' }, []), 'sourceEndpointBad');
    assert.equal(draftProblem({ ...good, models: { default: ' ', quick: 'a', complex: '' } }, []), 'sourceModelMissing');
  });

  it('makes a models.json key of the name', () => {
    assert.equal(sourceKeyOf('Work OpenAI', 'openai'), 'work-openai');
    assert.equal(sourceKeyOf('  --Local / LLaMA--  ', 'openai'), 'local-llama');
    assert.equal(sourceKeyOf('工作', 'gemini'), 'gemini');
    assert.equal(newSourceKey({ name: '工作', kind: 'gemini' }, ['gemini', 'gemini-2']), 'gemini-3');
  });

  it('sends the key only in the models.set and models.test bodies, trimmed, with empty tiers left out', () => {
    const draft: SourceDraft = { kind: 'openai', name: ' Work ', baseUrl: 'https://proxy.example/v1/', apiKey: ' sk-secret-1234 ', models: { default: 'gpt-5', quick: ' ', complex: 'gpt-5-pro' } };
    assert.deepEqual(providerConfigOf(draft), { kind: 'openai', label: 'Work', baseUrl: 'https://proxy.example/v1', apiKey: 'sk-secret-1234', models: { default: 'gpt-5', complex: 'gpt-5-pro' } });
    assert.deepEqual(saveRequestOf(draft, []), { name: 'work', provider: providerConfigOf(draft) });
    assert.deepEqual(testRequestOf(draft), { provider: providerConfigOf(draft) });
    assert.equal('apiKey' in providerConfigOf({ ...draft, apiKey: '' }), false);
  });

  it('shows a key by its last four characters at most', () => {
    assert.equal(redactKey('sk-ant-api03-abcdefgh9876'), '••••9876');
    assert.equal(redactKey('short'), '••••');
    assert.equal(redactKey('${ANTHROPIC_API_KEY}'), '${ANTHROPIC_API_KEY}');
    assert.equal(redactKey(''), '');
    assert.equal(savedKeyText({ hasKey: true, keyHint: '9876' }), '••••9876');
    assert.equal(savedKeyText({ hasKey: true, keyHint: 'leaked-whole-key-9876' }), '••••9876');
    assert.equal(savedKeyText({ hasKey: true, keyEnv: { name: 'OPENAI_API_KEY', set: true } }), '${OPENAI_API_KEY}');
    assert.equal(savedKeyText({ hasKey: false }), '');
  });

  it('turns the fetched models into picker options, keeping what the field holds', () => {
    assert.deepEqual(modelOptions(['b', 'a', 'b', ''], ''), ['a', 'b']);
    assert.deepEqual(modelOptions(['b', 'a'], 'custom'), ['custom', 'a', 'b']);
    assert.deepEqual(modelOptions(['b', 'a'], 'a'), ['a', 'b']);
  });

  it('saves with models.set, then reads back only what models.list shows', async () => {
    const view = { name: 'work', kind: 'openai', label: 'Work', baseUrl: 'https://api.openai.com/v1', host: 'api.openai.com', hasKey: true, keyHint: '1234', models: { default: 'gpt-5' }, allowModels: [] };
    const list: ModelsListResponse = { default: null, providers: [view as ModelsListResponse['providers'][number]], harnesses: [], limits: { perArtifactPerHour: 60, maxOutputTokens: 16000, perSourcePerDay: 500 } };
    const { fetch, calls } = fakeFetch({ '/api/open-artifacts.models.set': { body: {} }, '/api/open-artifacts.models.list': { body: list } });
    const api = createLibraryApi({ fetch });
    const draft: SourceDraft = { ...emptyDraft('openai'), name: 'Work', apiKey: 'sk-abcdefgh1234', models: { default: 'gpt-5', quick: '', complex: '' } };
    const saved = await saveSource(api, draft, []);
    assert.equal(saved.key, 'work');
    assert.equal(savedKeyText(saved.view!), '••••1234');
    assert.equal(calls[0]!.url, '/api/open-artifacts.models.set');
    assert.equal(calls[0]!.init?.method, 'POST');
    assert.equal(JSON.parse(String(calls[0]!.init?.body)).provider.apiKey, 'sk-abcdefgh1234');
    assert.equal(calls[1]!.url, '/api/open-artifacts.models.list');
    assert.equal(String(calls[1]!.init?.body ?? '').includes('sk-'), false);
  });

  it('changes a saved source: starts from what models.list shows, keeps its key and the models a page may name', async () => {
    const view = { name: 'work', kind: 'openai' as const, label: 'Work', baseUrl: 'https://api.openai.com/v1', host: 'api.openai.com', hasKey: true, keyHint: '1234', models: { default: 'gpt-5', quick: 'gpt-5-mini' }, allowModels: ['gpt-5-pro'] };
    const draft = draftOfView(view);
    assert.deepEqual(draft, { kind: 'openai', name: 'Work', baseUrl: 'https://api.openai.com/v1', apiKey: '', models: { default: 'gpt-5', quick: 'gpt-5-mini', complex: '' } });
    // Its own key is taken, by itself: no problem; a new name keeps the key `work`.
    assert.equal(draftProblem(draft, ['work']), 'sourceNameTaken', 'as a new source it would clash');
    assert.equal(draftProblem(draft, ['work'], view), null);
    assert.equal(draftProblem({ ...draft, name: 'harness:x' }, ['work'], view), 'sourceNameReserved');
    const renamed = { ...draft, name: 'Team OpenAI', models: { ...draft.models, default: 'gpt-5.1' } };
    const request = saveRequestOf(renamed, ['work'], view);
    assert.equal(request.name, 'work');
    assert.equal('apiKey' in request.provider!, false, 'an empty key field keeps the saved key');
    assert.deepEqual(request.provider!.allowModels, ['gpt-5-pro']);
    assert.equal(request.provider!.label, 'Team OpenAI');
    assert.deepEqual(testRequestOf(renamed, view), { name: 'work', provider: providerConfigOf(renamed, view) }, 'a test of the change uses the saved key');
    assert.equal(saveRequestOf({ ...renamed, apiKey: ' sk-new-5678 ' }, ['work'], view).provider!.apiKey, 'sk-new-5678', 'a new key replaces it');
    assert.equal(draftOfView({ ...view, label: '', baseUrl: '' }).name, 'work');
    assert.equal(draftOfView({ ...view, label: '', baseUrl: '' }).baseUrl, DEFAULT_MODEL_BASE_URLS.openai);

    const list: ModelsListResponse = { default: null, providers: [{ ...view, label: 'Team OpenAI' }], harnesses: [], limits: { perArtifactPerHour: 60, maxOutputTokens: 16000, perSourcePerDay: 500 } };
    const { fetch, calls } = fakeFetch({ '/api/open-artifacts.models.set': { body: {} }, '/api/open-artifacts.models.list': { body: list } });
    const saved = await saveSource(createLibraryApi({ fetch }), renamed, ['work'], view);
    assert.equal(saved.key, 'work');
    assert.equal(saved.view?.label, 'Team OpenAI');
    assert.equal(JSON.parse(String(calls[0]!.init?.body)).name, 'work');
  });
});

describe('permissions.request("sample"): the dialog without a call', () => {
  const models: ModelsListResponse = {
    default: 'work',
    providers: [
      { name: 'work', kind: 'openai', label: 'Work', baseUrl: 'https://api.openai.com/v1', host: 'api.openai.com', hasKey: true, models: { default: 'gpt-5' }, allowModels: [] },
      { name: 'env', kind: 'openai', label: '', baseUrl: 'https://x.example/v1', host: 'x.example', hasKey: true, keyEnv: { name: 'X_KEY', set: false }, models: { default: 'm' }, allowModels: [] },
    ],
    harnesses: [{ provider: 'harness:codex', title: 'Codex', available: false, reason: 'Codex is not connected' }],
    limits: { perArtifactPerHour: 60, maxOutputTokens: 16000, perSourcePerDay: 500 },
  };

  it('offers what a call would: apps first, then key sources; an unset variable cannot be picked', () => {
    const { choices, preselect } = choicesOfModels(models);
    assert.deepEqual(choices.map((c) => [c.provider, c.available, c.reason ?? '']), [
      ['harness:codex', false, 'Codex is not connected'],
      ['work', true, ''],
      ['env', false, 'X_KEY is not set'],
    ]);
    assert.equal(preselect, 'work', 'no app can answer: the default key source');
    const withApp = choicesOfModels({ ...models, harnesses: [{ provider: 'harness:pi', title: 'pi', available: true }] });
    assert.equal(withApp.preselect, 'harness:pi', 'an app that can answer comes first');
    assert.deepEqual(choicesOfModels({ default: null, providers: [], harnesses: undefined as never }), { choices: [] });
  });

  it('is an ask of its own, recorded as a tier with the source when allowed', () => {
    const ask = requestAskOf('a1.2', { id: 'art_1', title: 'Notes' }, models, true);
    assert.equal(isRequestAsk(ask), true);
    assert.equal(isRequestAsk({ ask: 'k1' }), false);
    assert.equal(ask.images, true);
    assert.equal(ask.preselect, 'work');
    assert.equal(ask.artifactId, 'art_1');
    const target = { artifactId: 'art_1', typeId: 'page' };
    assert.deepEqual(requestRecordOf({ allow: true, provider: 'work', scope: 'artifact' }, target), { scope: 'artifact', artifactId: 'art_1', provider: 'work' });
    assert.deepEqual(requestRecordOf({ allow: true, provider: 'work', scope: 'artifact' }, target, true), { scope: 'artifact', artifactId: 'art_1', provider: 'work', images: true }, 'the images the dialog named are recorded');
    // The page is named at every tier: an explicit answer never brings the notice that it started unasked.
    assert.deepEqual(requestRecordOf({ allow: true, provider: 'work', scope: 'type' }, target, true), { scope: 'type', typeId: 'page', artifactId: 'art_1', provider: 'work' });
    assert.deepEqual(requestRecordOf({ allow: true, provider: 'work', scope: 'all' }, target), { scope: 'all', artifactId: 'art_1', provider: 'work' });
    assert.equal(requestRecordOf({ allow: false }, target), null, 'nothing is recorded for a no');
    assert.equal('webSearch' in ask, false);
    assert.equal(requestAskOf('a1.3', { id: 'art_1', title: 'Notes' }, models, false, true).webSearch, true);
    for (const scope of ['artifact', 'type', 'all'] as const) {
      assert.equal(requestRecordOf({ allow: true, provider: 'work', scope }, target, false, true)?.webSearch, true, scope);
    }
    assert.equal(requestStateOf({ allow: true, provider: 'work', scope: 'artifact' }), 'granted');
    assert.equal(requestStateOf({ allow: false }), 'denied');
    assert.equal(requestStateOf({ allow: false, dismissed: true }), 'prompt');
  });
});

describe('the sample routes and events', () => {
  it('reads and writes the eight routes', async () => {
    const routes = ['models.list', 'models.set', 'models.remove', 'models.test', 'grants.list', 'grants.answer', 'grants.revoke', 'usage.summary'];
    const { fetch, calls } = fakeFetch(Object.fromEntries(routes.map((r) => [`/api/open-artifacts.${r}`, { body: { ok: true, message: 'ok', providers: [], artifacts: [], grants: {} } }])));
    const api = createLibraryApi({ fetch });
    await api.modelsList();
    await api.modelsSet({ limits: { perArtifactPerHour: 10 } });
    await api.modelsRemove('work');
    await api.modelsTest({ name: 'work' });
    await api.grantsList('art_1');
    await api.grantsAnswer({ ask: 'k1', allow: true, provider: 'work', scope: 'artifact' });
    await api.grantsRevoke({ scope: 'type', typeId: 'sheets' });
    await api.usageSummary();
    assert.deepEqual(calls.map((c) => [c.url, c.init?.method ?? 'GET']), [
      ['/api/open-artifacts.models.list', 'GET'],
      ['/api/open-artifacts.models.set', 'POST'],
      ['/api/open-artifacts.models.remove', 'POST'],
      ['/api/open-artifacts.models.test', 'POST'],
      ['/api/open-artifacts.grants.list?id=art_1', 'GET'],
      ['/api/open-artifacts.grants.answer', 'POST'],
      ['/api/open-artifacts.grants.revoke', 'POST'],
      ['/api/open-artifacts.usage.summary', 'GET'],
    ]);
    assert.deepEqual(JSON.parse(String(calls[2]!.init?.body)), { name: 'work' });
  });

  it('passes grant/ask, grant/answered and sample/used through', () => {
    for (const type of ['grant/ask', 'grant/answered', 'sample/used']) assert.equal(parseLibraryEvent(JSON.stringify({ type }))?.type, type);
  });

  it('has every new word in Chinese too', () => {
    const keys: MessageKey[] = ['grantTitle', 'grantBody', 'grantBodyImages', 'grantBodySearch', 'grantBodyImagesSearch', 'grantChoices', 'grantYourKey', 'grantYourKeyEnding', 'grantUnavailable', 'grantAddSource', 'grantDeny', 'grantAllowPage', 'grantAllowType', 'grantAllowAll', 'grantMoreWays', 'grantCouldNotAnswer', 'sourceFormTitle', 'sourceKind', 'sourceKindOpenai', 'sourceKindAnthropic', 'sourceKindGemini', 'sourceName', 'sourceNamePlaceholder', 'sourceEndpointHint', 'sourceKeyHint', 'sourceModels', 'sourceModelDefault', 'sourceModelQuick', 'sourceModelComplex', 'sourceModelSameAsDefault', 'sourceModelsHint', 'sourceFetchModels', 'sourceFetching', 'sourceModelsFound', 'sourceNoModelList', 'sourceTest', 'sourceTesting', 'sourceTestOk', 'sourceSave', 'sourceSaving', 'sourceNameMissing', 'sourceNameReserved', 'sourceNameTaken', 'sourceEndpointBad', 'sourceModelMissing', 'sourceCouldNotSave', 'sourceCouldNotReach'];
    for (const key of keys) assert.notEqual(translate('zh-CN', key), translate('en', key), key);
    assert.equal(translate('en', 'sourceKeyHint', { example: '${OPENAI_API_KEY}' }).includes('${OPENAI_API_KEY}'), true);
  });
});
