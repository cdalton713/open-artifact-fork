/**
 * Settings → Models' media part: the routes it calls and the bodies it sends (setting a kind's source, taking a key the
 * environment has, saving and changing a source, its test), the kinds' rows, the add-a-source steps' draft and its
 * problems, that a site's page shows none of it, and the media line of Settings → Usage. The part is also drawn (React
 * on the server) from a fake `media.list` answer: the test runner does not load .tsx files, so esbuild compiles them
 * as they are loaded. No key in here is real.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MEDIA_LIBRARY_ROUTES, type ArtifactUsageSummary, type MediaKindState, type MediaListResponse, type MediaProviderInfo, type MediaSourceView } from '@openartifactsai/protocol';
import { transformSync } from 'esbuild';
import type { PageApi, SettingsApi, SettingsCall } from '../src/api.ts';
import { en, zh } from '../src/i18n.ts';
import { SETTINGS_ROUTES, settingsRouteOf } from '../src/library/index.ts';
import {
  joinCommandLine,
  mediaActions,
  mediaDraftOfView,
  mediaDraftProblem,
  mediaKeyHost,
  mediaKeyStays,
  mediaKeyWords,
  mediaKindRows,
  mediaLimitRows,
  mediaLimitsDraftOf,
  mediaLimitsRequestOf,
  mediaSaveRequest,
  mediaShown,
  mediaSourceOf,
  mediaTestRequestOf,
  mediaUsageText,
  newMediaDraft,
  sortUsageRows,
  splitCommandLine,
  usageCsv,
  usageJson,
  usageRows,
  withMediaCommand,
  withMediaProvider,
  type MediaDraft,
} from '../src/settings/logic/index.ts';

registerHooks({
  load(url, context, next) {
    if (!url.startsWith('file:') || !url.endsWith('.tsx')) return next(url, context);
    const path = fileURLToPath(url);
    const { code } = transformSync(readFileSync(path, 'utf8'), { loader: 'tsx', jsx: 'automatic', format: 'esm', target: 'es2022', sourcefile: path });
    return { format: 'module', source: code, shortCircuit: true };
  },
});

/** A provider of the package, as `media.list` lists it (names made up: no vendor's). */
const provider = (id: string, label: string, kinds: MediaProviderInfo['kinds'], more: Partial<MediaProviderInfo> = {}): MediaProviderInfo => ({
  provider: id,
  label,
  kinds,
  key: true,
  keyEnv: [`${id.toUpperCase().replace(/-/g, '_')}_API_KEY`],
  ...more,
});

const VOICES: MediaSourceView = {
  name: 'voices',
  label: 'Acme Voice',
  provider: 'acme-voice',
  kinds: ['speech'],
  hasKey: true,
  keyHint: 'wxyz',
  remote: true,
  speech: { model: 'v2', voice: 'calm', models: { draft: 'v1' } },
};
const LOCAL: MediaSourceView = {
  name: 'my-transcript',
  label: 'whisper-local',
  command: ['/opt/bin/whisper-local', '--model', 'small model'],
  kinds: ['transcript'],
  hasKey: false,
  remote: false,
};

const LIST: MediaListResponse = {
  sources: [VOICES, LOCAL],
  default: { speech: 'voices', transcript: 'my-transcript' },
  limits: { speech: 30, transcript: 30, image: 30, music: 10, sfx: 30, video: 4 },
  dailyLimits: { speech: 300, transcript: 300, image: 300, music: 100, sfx: 300, video: 40 },
  prefer: { speech: 'app', transcript: 'app', image: 'app', music: 'app', sfx: 'app', video: 'app' },
  kinds: [
    { kind: 'speech', source: 'voices', available: true, limit: 30 },
    { kind: 'transcript', source: 'my-transcript', available: true, limit: 30 },
    { kind: 'image', source: null, available: false, reason: 'No source is set up for image.', limit: 30 },
  ],
  providers: [
    provider('acme-voice', 'Acme Voice', ['speech', 'transcript'], { models: { speech: ['v2', 'v1'] }, baseUrl: 'https://api.acme-voice.test' }),
    provider('pixel-forge', 'Pixel Forge', ['image'], { models: { image: ['pf-1'] } }),
  ],
  suggestions: [{ kind: 'image', provider: 'pixel-forge', env: 'PIXEL_FORGE_API_KEY', label: 'Pixel Forge' }],
  package: { available: true, version: '0.1.0', from: 'development' },
};

/** The list with the types that use speech (`types` of a kind's state). */
const withSpeechTypes = (types: MediaKindState['types']): MediaListResponse => ({
  ...LIST,
  kinds: LIST.kinds.map((k): MediaKindState => (k.kind === 'speech' ? { ...k, types } : k)),
});

/** A settings API that answers every route with `{}` (or the answer given) and keeps what it was asked. */
function fakeApi(answers: Record<string, unknown> = {}, browserKeys?: SettingsApi['browserKeys']) {
  const calls: { route: string; init?: SettingsCall }[] = [];
  const api = {
    call: async (route: string, init?: SettingsCall) => {
      calls.push(init ? { route, init } : { route });
      return answers[route] ?? {};
    },
    ...(browserKeys ? { browserKeys } : {}),
  } as unknown as SettingsApi;
  return { api, calls };
}

describe('the media limits in Settings', () => {
  const list: MediaListResponse = { ...LIST, sources: [{ ...VOICES, day: { speech: { calls: 270, limit: 300 } } }, LOCAL] };

  it('has the kinds a source of the person’s makes, with today’s count of the ones with a key', () => {
    const rows = mediaLimitRows(list);
    assert.deepEqual(rows, [
      { kind: 'speech', hour: 30, day: 300, days: [{ name: 'voices', label: 'Acme Voice', calls: 270, limit: 300 }] },
      { kind: 'transcript', hour: 30, day: 300, days: [] },
    ]);
    assert.deepEqual(mediaLimitRows({ ...list, sources: [{ ...VOICES, harness: 'my-app' }] }), [], 'an agent app’s own are not limited here');
  });

  it('sends the ones that changed, and names the one that is wrong', () => {
    const rows = mediaLimitRows(list);
    const draft = mediaLimitsDraftOf(rows);
    assert.deepEqual(mediaLimitsRequestOf(draft, rows), { request: null });
    assert.deepEqual(mediaLimitsRequestOf({ ...draft, speech: { hour: '5', day: ' 0 ' } }, rows), { request: { limits: { speech: 5 }, dailyLimits: { speech: 0 } } });
    assert.deepEqual(mediaLimitsRequestOf({ ...draft, transcript: { hour: '30', day: '40' } }, rows), { request: { dailyLimits: { transcript: 40 } } });
    assert.deepEqual(mediaLimitsRequestOf({ ...draft, speech: { hour: '30', day: '1.5' } }, rows), { problem: { kind: 'speech', field: 'day' } });
  });
});

describe('the media routes', () => {
  it('are all in the settings table: the list a read, the rest writes', () => {
    for (const name of Object.values(MEDIA_LIBRARY_ROUTES)) assert.ok(settingsRouteOf(name), name);
    assert.equal(SETTINGS_ROUTES[MEDIA_LIBRARY_ROUTES.mediaList], 'GET');
    for (const name of Object.values(MEDIA_LIBRARY_ROUTES).filter((n) => n !== MEDIA_LIBRARY_ROUTES.mediaList)) assert.equal(SETTINGS_ROUTES[name], 'POST', name);
  });

  it('are called with the bodies the daemon takes', async () => {
    const { api, calls } = fakeApi();
    const media = mediaActions(api);
    await media.list();
    await media.setDefault('speech', 'voices');
    await media.setDefault('image', '');
    await media.remove('voices');
    await media.install();
    assert.deepEqual(calls, [
      { route: 'media.list' },
      { route: 'media.set', init: { body: { name: 'voices', makeDefault: ['speech'] } } },
      { route: 'media.set', init: { body: { unsetDefault: ['image'] } } },
      { route: 'media.remove', init: { body: { name: 'voices' } } },
      { route: 'media.install' },
    ]);
    calls.length = 0;
    await media.setPrefer('image', 'source');
    await media.setPrefer('image', 'app');
    assert.deepEqual(calls, [
      { route: 'media.set', init: { body: { prefer: { image: 'source' } } } },
      { route: 'media.set', init: { body: { prefer: { image: 'app' } } } },
    ]);
  });

  it("take a key the environment has only by its variable's name, as a source of the kind it was offered for", async () => {
    const { api, calls } = fakeApi();
    const suggestion = LIST.suggestions[0]!;
    await mediaActions(api).useSuggestion(suggestion, LIST.sources);
    assert.deepEqual(calls, [
      {
        route: 'media.set',
        init: { body: { name: 'pixel-forge', source: { provider: 'pixel-forge', kinds: ['image'], apiKey: '${PIXEL_FORGE_API_KEY}' }, makeDefault: ['image'] } },
      },
    ]);
    // A saved source of that name is not replaced: the new one gets a name of its own.
    calls.length = 0;
    await mediaActions(api).useSuggestion(suggestion, [...LIST.sources, { name: 'pixel-forge' }]);
    assert.equal((calls[0]?.init?.body as { name: string }).name, 'pixel-forge-image');
  });
});

describe("the kinds' rows", () => {
  it('are speech, transcription, image generation, music, sound effects and video, each with its source, its choices and the keys offered for it', () => {
    const rows = mediaKindRows(LIST);
    assert.deepEqual(
      rows.map((row) => [row.kind, row.source?.name ?? null, row.choices.map((c) => c.name), row.suggestions.map((s) => s.env), row.types]),
      [
        ['speech', 'voices', ['voices'], [], []],
        ['transcript', 'my-transcript', ['my-transcript'], [], []],
        ['image', null, [], ['PIXEL_FORGE_API_KEY'], []],
        ['music', null, [], [], []],
        ['sfx', null, [], [], []],
        ['video', null, [], [], []],
      ],
    );
    // With no source, the daemon's reason only says where to set one up: this is that place.
    assert.equal(rows[2]?.reason, undefined);
    const unset = mediaKindRows({ ...LIST, kinds: LIST.kinds.map((k) => (k.kind === 'speech' ? { ...k, available: false, reason: "voices's key comes from a variable that is not set." } : k)) });
    assert.equal(unset[0]?.available, false);
    assert.match(unset[0]?.reason ?? '', /not set/);
  });

  it("say why a kind no site makes is not made there, with or without a source (video on a site)", () => {
    const why = 'Video is not made on a site: a clip takes minutes.';
    const site = { ...LIST, kinds: [...LIST.kinds.filter((k) => k.kind !== 'video'), { kind: 'video' as const, source: null, available: false, reason: why, limit: 4, notOnSite: true as const }] };
    const video = mediaKindRows(site)[5]!;
    assert.equal(video.kind, 'video');
    assert.equal(video.source, null);
    assert.equal(video.reason, why);
    assert.equal(video.notOnSite, true);
  });

  it('name the types that use a kind, as the daemon names them, and none it does not', () => {
    const types = [
      { id: 'motion', name: 'Motion' },
      { id: 'slides', name: 'Slides' },
    ];
    assert.deepEqual(mediaKindRows(withSpeechTypes(types))[0]?.types, types);
    assert.deepEqual(mediaKindRows(withSpeechTypes([]))[0]?.types, []);
    assert.deepEqual(mediaKindRows(withSpeechTypes(undefined))[0]?.types, []);
    // A type without a name has nothing to show.
    assert.deepEqual(mediaKindRows(withSpeechTypes([{ id: 'x', name: '' }, ...types]))[0]?.types, types);
  });

  it('say a saved key by its variable or its last four characters, never more', () => {
    assert.deepEqual(mediaKeyWords(VOICES), { key: 'mediaKeyEnding', params: { last: 'wxyz' } });
    assert.deepEqual(mediaKeyWords({ hasKey: true, keyEnv: { name: 'ACME_VOICE_API_KEY', set: false } }), {
      key: 'mediaKeyFromEnvUnset',
      params: { name: 'ACME_VOICE_API_KEY' },
      warning: true,
    });
    assert.deepEqual(mediaKeyWords({ hasKey: true, keyEnv: { name: 'ACME_VOICE_API_KEY', set: true } }), { key: 'mediaKeyFromEnv', params: { name: 'ACME_VOICE_API_KEY' } });
    assert.deepEqual(mediaKeyWords(LOCAL), { key: 'modelsNoKey' });
  });

  it("are not shown on a site's page, whose keys are the browser's", () => {
    assert.equal(mediaShown({}), true);
    assert.equal(mediaShown({ browserKeys: {} }), false);
    assert.equal(mediaShown({ browserKeys: { endpoints: ['https://api.example.com'] } }), false);
  });

  it("are shown on a site's page whose pages make media, the key going where the source says", () => {
    assert.equal(mediaShown({ browserKeys: {}, browserMedia: {} }), true);
    assert.equal(mediaShown({ browserKeys: {}, browserMedia: { only: true } }), true);
    assert.equal(mediaKeyHost({ baseUrl: '' }, { baseUrl: 'https://api.openai.com/v1', label: 'OpenAI' }), 'api.openai.com');
    assert.equal(mediaKeyHost({ baseUrl: 'https://gateway.example.com/v1' }, { baseUrl: 'https://api.openai.com/v1', label: 'OpenAI' }), 'gateway.example.com');
    assert.equal(mediaKeyHost({ baseUrl: 'not yet' }, { label: 'Acme' }), 'Acme');
    assert.equal(mediaKeyHost({ baseUrl: '' }, undefined), '');
  });
});

describe('command lines', () => {
  it('split at spaces, quotes keeping an argument whole, backslashes as they are', () => {
    assert.deepEqual(splitCommandLine('  /opt/bin/tts  --voice calm '), ['/opt/bin/tts', '--voice', 'calm']);
    assert.deepEqual(splitCommandLine(`"/Applications/My App/tts" --say 'two words' ""`), ['/Applications/My App/tts', '--say', 'two words', '']);
    assert.deepEqual(splitCommandLine('C:\\Tools\\tts.exe --fast'), ['C:\\Tools\\tts.exe', '--fast']);
    assert.deepEqual(splitCommandLine('   '), []);
  });

  it('join back to a line that splits the same', () => {
    for (const parts of [LOCAL.command!, ['tts', 'say "hi"', "it's", ''], ['C:\\Tools\\tts.exe']]) assert.deepEqual(splitCommandLine(joinCommandLine(parts)), parts);
  });
});

describe('the add-a-source steps', () => {
  const taken = LIST.sources.map((s) => s.name);

  it('start a kind with the provider whose key the environment has, its key from that variable', () => {
    const draft = newMediaDraft('image', LIST);
    assert.equal(draft.provider, 'pixel-forge');
    assert.equal(draft.name, 'pixel-forge');
    assert.deepEqual([draft.keyMode, draft.keyEnv, draft.kinds], ['env', 'PIXEL_FORGE_API_KEY', ['image']]);
    // Without one, the key is to be pasted; a name taken gets the kind.
    const speech = newMediaDraft('speech', { ...LIST, sources: [...LIST.sources, { ...VOICES, name: 'acme-voice' }] });
    assert.deepEqual([speech.provider, speech.name, speech.keyMode, speech.keyEnv], ['acme-voice', 'acme-voice-speech', 'paste', 'ACME_VOICE_API_KEY']);
    // No provider here yet (the package is not downloaded): none chosen, and the first step says so.
    const none = newMediaDraft('image', { ...LIST, providers: [], suggestions: [] });
    assert.equal(none.provider, '');
    assert.equal(mediaDraftProblem(none, { taken }), 'mediaProviderMissing');
  });

  it('save a new source, made the source of a kind that has none', async () => {
    const draft: MediaDraft = { ...newMediaDraft('image', LIST), models: { image: 'pf-1' } };
    assert.equal(mediaDraftProblem(draft, { taken }), null);
    const { api, calls } = fakeApi();
    await mediaActions(api).save(mediaSaveRequest(draft, { kind: 'image', editing: null, media: LIST }));
    assert.deepEqual(calls, [
      {
        route: 'media.set',
        init: {
          body: {
            name: 'pixel-forge',
            source: { kinds: ['image'], provider: 'pixel-forge', apiKey: '${PIXEL_FORGE_API_KEY}', image: { model: 'pf-1' } },
            makeDefault: ['image'],
          },
        },
      },
    ]);
  });

  it('make a new source the source of a kind that has one only when asked', () => {
    const draft: MediaDraft = { ...newMediaDraft('speech', LIST), apiKey: 'test-key-not-real' };
    const request = mediaSaveRequest(draft, { kind: 'speech', editing: null, media: LIST });
    assert.equal(request.name, 'acme-voice');
    assert.equal(request.source?.apiKey, 'test-key-not-real');
    assert.equal('makeDefault' in request, false);
    assert.deepEqual(mediaSaveRequest({ ...draft, makeDefault: true }, { kind: 'speech', editing: null, media: LIST }).makeDefault, ['speech']);
  });

  it('change a saved source: the key left empty is not sent, so the daemon keeps it; its other settings stay', async () => {
    const draft: MediaDraft = { ...mediaDraftOfView(VOICES, LIST.providers), voice: 'bright' };
    assert.deepEqual([draft.origin, draft.keyMode, draft.apiKey, draft.voice, draft.models], ['provider', 'paste', '', 'bright', { speech: 'v2' }]);
    assert.equal(mediaKeyStays(draft, VOICES), true);
    assert.equal(mediaDraftProblem(draft, { taken, editing: VOICES }), null);
    const { api, calls } = fakeApi();
    await mediaActions(api).save(mediaSaveRequest(draft, { kind: null, editing: VOICES, media: LIST }));
    const body = calls[0]?.init?.body as { name: string; source: Record<string, unknown>; makeDefault?: unknown };
    assert.equal(calls[0]?.route, 'media.set');
    assert.equal(body.name, 'voices');
    assert.equal('apiKey' in body.source, false);
    assert.equal('makeDefault' in body, false);
    assert.deepEqual(body.source, { kinds: ['speech'], provider: 'acme-voice', speech: { model: 'v2', voice: 'bright', models: { draft: 'v1' } } });
    // A key typed replaces it.
    assert.equal(mediaSourceOf({ ...draft, apiKey: ' test-key-not-real ' }, VOICES, LIST.providers).apiKey, 'test-key-not-real');
    // At another address the saved key would not go along: it must be typed again.
    const moved = { ...draft, baseUrl: 'https://proxy.example.com' };
    assert.equal(mediaKeyStays(moved, VOICES), false);
    assert.equal(mediaDraftProblem(moved, { taken, editing: VOICES }), 'mediaKeyMissing');
  });

  it("test an unsaved source with the saved one's name, so its key is used when none is typed", async () => {
    const draft = mediaDraftOfView(VOICES, LIST.providers);
    const { api, calls } = fakeApi({ 'media.test': { ok: true, message: 'Acme Voice spoke.' } });
    const result = await mediaActions(api).test(mediaTestRequestOf(draft, 'speech', VOICES, LIST.providers));
    assert.equal(result.ok, true);
    assert.equal(calls[0]?.route, 'media.test');
    const body = calls[0]?.init?.body as { name: string; kind: string; source: Record<string, unknown> };
    assert.deepEqual([body.name, body.kind, 'apiKey' in body.source], ['voices', 'speech', false]);
    // A new source with no usable name yet is tested without one.
    const fresh = { ...newMediaDraft('image', LIST), name: 'not a name' };
    assert.equal('name' in mediaTestRequestOf(fresh, 'image', null, LIST.providers), false);
  });

  it("keep a program's line and its kinds, with no key; choosing no key forgets a saved one", () => {
    const draft = mediaDraftOfView(LOCAL, LIST.providers);
    assert.deepEqual([draft.origin, draft.command, draft.keyMode], ['command', '/opt/bin/whisper-local --model "small model"', 'none']);
    // Its label is its program's, so none is written.
    assert.deepEqual(mediaSourceOf(draft, LOCAL, LIST.providers), { kinds: ['transcript'], command: ['/opt/bin/whisper-local', '--model', 'small model'] });
    const keyed: MediaSourceView = { ...LOCAL, hasKey: true, keyHint: 'abcd' };
    assert.equal(mediaSourceOf({ ...draft, keyMode: 'none' }, keyed, LIST.providers).apiKey, '');
  });

  it('say the first problem of a draft', () => {
    const good: MediaDraft = { ...newMediaDraft('image', LIST), name: 'images' };
    const problem = (draft: Partial<MediaDraft>) => mediaDraftProblem({ ...good, ...draft }, { taken });
    assert.equal(problem({}), null);
    assert.equal(problem({ name: ' ' }), 'sourceNameMissing');
    assert.equal(problem({ name: 'two words' }), 'mediaNameBad');
    assert.equal(problem({ name: 'voices' }), 'sourceNameTaken');
    assert.equal(problem({ provider: '' }), 'mediaProviderMissing');
    assert.equal(problem({ kinds: [] }), 'mediaKindsMissing');
    assert.equal(problem({ keyEnv: '1BAD' }), 'mediaKeyEnvBad');
    assert.equal(problem({ keyMode: 'paste', apiKey: '' }), 'mediaKeyMissing');
    assert.equal(problem({ baseUrl: 'ftp://example.com' }), 'mediaBaseUrlBad');
    assert.equal(problem(withMediaCommand(good)), 'mediaCommandMissing');
    assert.equal(problem({ ...withMediaCommand(good), command: 'my-tts --fast' }), null);
    // A test needs no name.
    assert.equal(mediaDraftProblem({ ...good, name: '' }, { taken, forTest: true }), null);
  });

  it("forget the last provider's address, models and voice for another", () => {
    const draft: MediaDraft = { ...mediaDraftOfView(VOICES, LIST.providers), baseUrl: 'https://proxy.example.com' };
    const next = withMediaProvider(draft, LIST.providers[1], LIST.suggestions);
    assert.deepEqual([next.provider, next.kinds, next.baseUrl, next.models, next.voice, next.keyMode], ['pixel-forge', ['image'], '', {}, '', 'env']);
  });
});

describe("Settings → Usage's media line", () => {
  const say = (words: Record<string, string>) => (key: string, vars: Record<string, string> = {}) => (words[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? '');
  const totals = (calls: number, more: Partial<{ chars: number; seconds: number; images: number }> = {}) => ({ calls, chars: 0, seconds: 0, images: 0, ...more });

  it('says each kind used in a period: its calls and seconds, or its pictures', () => {
    const period = { speech: totals(3, { chars: 900, seconds: 42 }), image: totals(2, { images: 2 }) };
    assert.equal(mediaUsageText(period, say(en), 'en'), 'Speech 3 calls · 42 s · Image 2 pictures');
    assert.equal(mediaUsageText(period, say(zh), 'zh-CN'), '语音 3 次 · 42 s · 图片 2 张');
    assert.equal(mediaUsageText({ transcript: totals(1, { seconds: 125 }) }, say(en), 'en'), 'Transcription 1 calls · 2 min 5 s');
    assert.equal(mediaUsageText({ sfx: totals(2, { seconds: 1.48 }) }, say(en), 'en'), 'Sound effects 2 calls · 1.48 s');
    // Nothing used, or no media at all: no line.
    assert.equal(mediaUsageText({ speech: totals(0) }, say(en), 'en'), '');
    assert.equal(mediaUsageText(undefined, say(en), 'en'), '');
  });

  it("is carried in the table's rows and their JSON export", () => {
    const sample = { calls: 0, input: 0, output: 0, estimated: 0, unreported: 0 };
    const media = { today: {}, month: { image: totals(1, { images: 1 }) }, total: { image: totals(1, { images: 1 }) } };
    const summary: ArtifactUsageSummary = { artifactId: 'a', today: sample, month: sample, total: sample, hour: { calls: 0, limit: 30 }, recent: [], media };
    const rows = usageRows([summary, { ...summary, artifactId: 'b', media: undefined }], new Map(), null);
    assert.deepEqual(rows[0]?.media, media);
    assert.equal('media' in rows[1]!, false);
    assert.deepEqual((JSON.parse(usageJson(rows, '2026-12-20T00:00:00.000Z')) as { artifacts: { media?: unknown }[] }).artifacts[0]?.media, media);
  });

  it('sorts by calls including media and appends their separate counts and units to the CSV', () => {
    const sample = { calls: 0, input: 0, output: 0, estimated: 0, unreported: 0 };
    const period = { speech: totals(1, { chars: 16, seconds: 4.05 }), image: totals(1, { images: 3 }), sfx: totals(1, { seconds: 1.48 }) };
    const summary = { artifactId: 'a', today: sample, month: sample, total: { ...sample, calls: 2, input: 6 }, hour: { calls: 0, limit: 30 }, recent: [] };
    const rows = usageRows([summary, { ...summary, artifactId: 'b', total: sample, media: { today: {}, month: period, total: period } }], new Map(), null);
    assert.equal(sortUsageRows(rows, { by: 'calls', period: 'total' })[0]?.artifactId, 'b');
    assert.equal(sortUsageRows(rows, { by: 'tokens', period: 'total' })[0]?.artifactId, 'a');
    const [header, first, second] = usageCsv(rows).trimEnd().split('\r\n').map((line) => line.split(','));
    assert.equal(header?.length, first?.length);
    assert.equal(header?.length, second?.length);
    assert.equal(header?.includes('today_media_music_calls'), false);
    assert.equal(first![header!.indexOf('total_media_image_calls')], '0');
    const row = Object.fromEntries(header!.map((key, i) => [key, second![i]]));
    assert.equal(row.total_calls, '0');
    assert.equal(row.today_media_image_calls, '0');
    assert.equal(row.month_media_image_calls, '1');
    assert.equal(row.total_media_image_images, '3');
    assert.equal(row.total_media_speech_chars, '16');
    assert.equal(row.total_media_speech_seconds, '4.05');
    assert.equal(row.total_media_sfx_seconds, '1.48');
  });
});

describe('the media part, drawn', () => {
  let render: (api: SettingsApi, element: unknown) => string;
  let draw: (type: unknown, props?: Record<string, unknown>) => unknown;
  let MediaGroups: unknown;
  let MediaSources: unknown;
  let MediaSourceForm: unknown;

  before(async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { EnvProvider, EMPTY_SESSIONS } = await import('../src/env.tsx');
    const { translator } = await import('../src/i18n.ts');
    const { createPageStore, StoreProvider } = await import('../src/store.ts');
    ({ MediaGroups, MediaSources, MediaSourceForm } = await import('../src/settings/MediaSources.tsx'));
    const store = createPageStore({
      api: { list: async () => ({ artifacts: [], types: [] }), events: () => () => {} } as unknown as PageApi,
      host: { canCreate: () => false, visible: () => true } as never,
      t: (key) => key,
      eventDelayMs: 0,
    });
    draw = (type, props) => createElement(type as never, props as never);
    render = (api, element) => {
      const env = createElement(EnvProvider, { env: { t: translator(undefined), api: {} as PageApi, sessions: EMPTY_SESSIONS, settings: api }, children: element as never });
      return renderToStaticMarkup(createElement(StoreProvider, { store, children: env }));
    };
  });

  it('shows the six kinds in order, who answers each and where what it is given goes, the keys offered, and the saved sources', () => {
    const html = render(fakeApi().api, draw(MediaGroups, { media: LIST, reload() {} }));
    assert.deepEqual([...html.matchAll(/data-media-kind="(\w+)"/g)].map((m) => m[1]), ['speech', 'transcript', 'image', 'music', 'sfx', 'video']);
    for (const words of ['>Media<', '>Speech<', '>Transcription<', '>Image generation<', '>Music<', '>Sound effects<', '>Video generation<', 'Sends what it is given to Acme Voice', 'Runs on this computer', 'Not set up', '>Media sources<']) {
      assert.ok(html.includes(words), words);
    }
    assert.match(html, /PIXEL_FORGE_API_KEY is set: use Pixel Forge for images\?/);
    assert.match(html, /aria-label="Add a source for images"/);
    assert.deepEqual([...html.matchAll(/data-media-source="([\w.-]+)"/g)].map((m) => m[1]), ['voices', 'my-transcript']);
    assert.match(html, /…wxyz/);
    assert.match(html, /\/opt\/bin\/whisper-local --model &quot;small model&quot;/);
    // No line of types that use a kind when the daemon names none.
    assert.doesNotMatch(html, /data-media-types/);
  });

  it("asks, for a kind with a source, whether the agent app's own tool comes first or always the source", () => {
    const html = render(fakeApi().api, draw(MediaGroups, { media: { ...LIST, prefer: { speech: 'source', transcript: 'app', image: 'app' } }, reload() {} }));
    // Speech and transcripts have a source; images none, so nothing to ask there.
    assert.deepEqual([...html.matchAll(/data-media-prefer-row="(\w+)"/g)].map((m) => m[1]), ['speech', 'transcript']);
    const speechRow = html.slice(html.indexOf('data-media-kind="speech"'), html.indexOf('data-media-kind="transcript"'));
    assert.match(speechRow, /<option value="source" selected="">Always this source<\/option>/);
    assert.match(speechRow, />The agent app&#x27;s own tool</);
    const transcriptRow = html.slice(html.indexOf('data-media-kind="transcript"'), html.indexOf('data-media-kind="image"'));
    assert.match(transcriptRow, /<option value="app" selected="">/);
    assert.deepEqual(mediaKindRows(LIST).map((row) => row.prefer), ['app', 'app', 'app', 'app', 'app', 'app']);
    // A kind pinned with no source left keeps the choice in view, so it can be undone.
    const pinnedNoSource = render(fakeApi().api, draw(MediaGroups, { media: { ...LIST, prefer: { speech: 'app', transcript: 'app', image: 'source' } }, reload() {} }));
    assert.match(pinnedNoSource, /data-media-prefer-row="image"/);
  });

  it('says which types use a kind, in its row, only when there are some', () => {
    const types = [
      { id: 'motion', name: 'Motion' },
      { id: 'slides', name: 'Slides' },
    ];
    const html = render(fakeApi().api, draw(MediaGroups, { media: withSpeechTypes(types), reload() {} }));
    const lines = [...html.matchAll(/data-media-types="">([^<]*)</g)].map((m) => m[1]);
    assert.deepEqual(lines, ['Used by Motion, Slides']);
    // It is the speech row's.
    const speechRow = html.slice(html.indexOf('data-media-kind="speech"'), html.indexOf('data-media-kind="transcript"'));
    assert.ok(speechRow.includes('Used by Motion, Slides'));
    assert.doesNotMatch(render(fakeApi().api, draw(MediaGroups, { media: withSpeechTypes([]), reload() {} })), /data-media-types/);
  });

  it('tests a source for each kind it makes, from its own button; one kind has a single Test', () => {
    const both: MediaSourceView = { ...LOCAL, name: 'both', label: 'both', kinds: ['speech', 'image'] };
    const form = (source: MediaSourceView) => render(fakeApi().api, draw(MediaSourceForm, { kind: null, editing: source, media: { ...LIST, sources: [...LIST.sources, both] }, reload() {}, onDone() {} }));
    const buttons = (html: string) => [...html.matchAll(/<button[^>]*data-media-form-test="(\w+)"[^>]*>([^<]*)</g)].map((m) => [m[1], m[2]]);
    assert.deepEqual(buttons(form(both)), [
      ['speech', 'Test speech'],
      ['image', 'Test images'],
    ]);
    const one = form(LOCAL);
    assert.deepEqual(buttons(one), [['transcript', 'Test']]);
    assert.match(one, /aria-label="Test the source for transcription"/);
  });

  it('a kind no site makes says why where "not set up" would be, with nothing to add, choose or test (video on a site)', () => {
    const why = 'Video is not made on a site: a clip takes minutes.';
    const site = { ...LIST, kinds: [...LIST.kinds.filter((k) => k.kind !== 'video'), { kind: 'video' as const, source: null, available: false, reason: why, limit: 4, notOnSite: true as const }] };
    const html = render(fakeApi({}, {}).api, draw(MediaGroups, { media: site, reload() {} }));
    const row = html.slice(html.indexOf('data-media-kind="video"'));
    assert.match(row, /data-media-not-on-site="">Video is not made on a site/);
    assert.doesNotMatch(row, /data-media-add="video"/);
    assert.doesNotMatch(row, /data-media-test="video"/);
    assert.doesNotMatch(row, /data-media-default="video"/, 'no source to choose for it');
    assert.match(html, /data-media-add="music"/, 'the other kinds can still be set up');
    assert.match(html, /data-media-default="music"/);
  });

  it("is not there at all on a site's page", () => {
    const site = fakeApi({}, {});
    assert.equal(render(site.api, draw(MediaSources)), '');
    assert.deepEqual(site.calls, []);
    // On this computer it is (reading the list, first).
    assert.notEqual(render(fakeApi().api, draw(MediaSources)), '');
  });
});
