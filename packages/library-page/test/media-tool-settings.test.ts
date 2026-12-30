/**
 * Settings → Models' add-a-source steps, third way: a tool of a connector. The draft (the shipped mapping picked by
 * the tool's name, the kinds it makes, the person's own mapping typed as JSON and its problems), what Save sends (the
 * binding and the mapping, never a key or an address), changing a saved one, `media.tools`, and the saved source's row
 * and the steps drawn (React on the server; esbuild compiles .tsx as it is loaded).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { MediaListResponse, MediaSourceView } from '@openartifactsai/protocol';
import { transformSync } from 'esbuild';
import type { PageApi, SettingsApi, SettingsCall } from '../src/api.ts';
import { SETTINGS_ROUTES } from '../src/library/index.ts';
import {
  mediaDraftOfView,
  mediaDraftProblem,
  mediaSaveRequest,
  mediaStepOneProblem,
  mediaToolKindsOf,
  mediaToolLentSlowKindsOf,
  mediaToolMappingText,
  mediaToolPresetLabel,
  mediaToolsCall,
  newMediaDraft,
  withMediaTool,
  withMediaToolChoice,
  withMediaToolMap,
  withMediaToolPreset,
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

const ELEVEN: MediaSourceView = {
  name: 'eleven',
  label: 'ElevenLabs (MCP)',
  kinds: ['speech'],
  hasKey: false,
  remote: true,
  tool: { server: 'host:elevenlabs', name: 'text_to_speech' },
  preset: 'elevenlabs-speech',
  speech: { voice: 'v1', model: 'eleven_v3' },
  available: false,
  reason: 'No connected agent app lends the MCP server elevenlabs (host:elevenlabs).',
};

const LIST: MediaListResponse = {
  sources: [ELEVEN],
  default: { speech: 'eleven' },
  limits: { speech: 30, transcript: 30, image: 30, music: 10, sfx: 30, video: 4 },
  dailyLimits: { speech: 300, transcript: 300, image: 300, music: 100, sfx: 300, video: 40 },
  prefer: { speech: 'app', transcript: 'app', image: 'app', music: 'app', sfx: 'app', video: 'app' },
  kinds: [
    { kind: 'speech', source: 'eleven', available: false, reason: ELEVEN.reason!, limit: 30 },
    { kind: 'transcript', source: null, available: false, limit: 30 },
    { kind: 'image', source: null, available: false, limit: 30 },
  ],
  providers: [],
  suggestions: [],
  package: { available: true, version: '0.1.0', from: 'development' },
};

const blank = (): MediaDraft => withMediaTool(newMediaDraft('speech', LIST));
const context = { kind: 'speech' as const, editing: null, media: LIST };

describe('a tool of a connector, as a draft', () => {
  it('takes the shipped mapping for a tool of that name, and the kinds it makes', () => {
    const draft = withMediaToolChoice(blank(), 'host:elevenlabs', 'text_to_speech');
    assert.equal(draft.preset, 'elevenlabs-speech');
    assert.deepEqual(draft.kinds, ['speech']);
    assert.deepEqual(mediaToolKindsOf(draft), ['speech']);
    assert.equal(mediaStepOneProblem(draft), null);
    const saved = mediaSaveRequest({ ...draft, name: 'eleven-2', voice: 'v2' }, context);
    assert.deepEqual(saved, {
      name: 'eleven-2',
      source: { kinds: ['speech'], tool: { server: 'host:elevenlabs', name: 'text_to_speech' }, preset: 'elevenlabs-speech', speech: { voice: 'v2' } },
    });
    // A picture tool of MiniMax: its mapping makes pictures, so the kinds follow.
    const pictures = withMediaToolChoice(blank(), 'minimax', 'text_to_image');
    assert.equal(pictures.preset, 'minimax-image');
    assert.deepEqual(pictures.kinds, ['image']);
    // Music, sound effects and video: the shipped mapping for each tool, its kind checked.
    assert.deepEqual(
      [
        ['elevenlabs', 'text_to_sound_effects'],
        ['elevenlabs', 'compose_music'],
        ['minimax', 'generate_video'],
      ].map(([server, tool]) => {
        const draft = withMediaToolChoice(blank(), server!, tool!);
        return [draft.preset, draft.kinds, mediaStepOneProblem(draft)];
      }),
      [
        ['elevenlabs-sfx', ['sfx'], null],
        ['elevenlabs-music', ['music'], null],
        ['minimax-video', ['video'], null],
      ],
    );
    // Listed with the kinds each makes, in the page's words.
    assert.equal(mediaToolPresetLabel({ label: 'ElevenLabs (MCP)', kinds: ['sfx'] }, (kind) => ({ sfx: 'Sound effects' })[kind as 'sfx']), 'ElevenLabs (MCP) · Sound effects');
    assert.equal(mediaToolPresetLabel({ label: 'Mine', kinds: [] }, () => 'x'), 'Mine');
  });

  it('says when a server an app lends may not finish a kind in one call (music, video), not for a mapping that waits', () => {
    const own = (server: string, kinds: MediaDraft['kinds']): MediaDraft => ({
      ...withMediaToolChoice(blank(), server, 'film'),
      kinds,
      mapText: JSON.stringify({ video: { args: { prompt: '{prompt}' } }, image: { args: { prompt: '{prompt}' } } }),
    });
    assert.deepEqual(mediaToolLentSlowKindsOf(own('host:studio', ['video', 'image'])), ['video']);
    assert.deepEqual(mediaToolLentSlowKindsOf(own('host:studio', ['image'])), []);
    assert.deepEqual(mediaToolLentSlowKindsOf(own('studio', ['video'])), [], 'a connector of connectors.json');
    assert.deepEqual(mediaToolLentSlowKindsOf(withMediaToolChoice(blank(), 'host:minimax', 'generate_video')), [], 'the shipped video mapping waits on its job');
  });

  it("asks for a mapping of the person's own when none ships, and says what is wrong with it", () => {
    const draft = withMediaToolChoice(blank(), 'studio', 'draw');
    assert.equal(draft.preset, '');
    assert.equal(mediaStepOneProblem(draft), 'mediaToolMappingMissing');
    assert.equal(mediaStepOneProblem({ ...draft, mapText: '{not json' }), 'mediaToolMappingBad');
    assert.equal(mediaStepOneProblem({ ...draft, mapText: '[]' }), 'mediaToolMappingBad');
    const wrongKind = { ...draft, kinds: ['speech' as const], mapText: JSON.stringify({ image: { args: { prompt: '{prompt}' } } }) };
    assert.equal(mediaStepOneProblem(wrongKind), 'mediaToolMappingBad');
    assert.match(mediaToolMappingText(wrongKind), /nothing of speech/);
    assert.deepEqual(mediaToolKindsOf(wrongKind), ['image']);
    const fine = { ...wrongKind, kinds: ['image' as const], name: 'studio-pictures' };
    assert.equal(mediaDraftProblem(fine, { taken: ['eleven'] }), null);
    assert.deepEqual(mediaSaveRequest(fine, { ...context, kind: 'image' }).source, { kinds: ['image'], tool: { server: 'studio', name: 'draw' }, map: { image: { args: { prompt: '{prompt}' } } } });
    assert.equal(mediaStepOneProblem({ ...blank(), server: 'studio' }), 'mediaToolMissing');
    // Choosing the own mapping for a tool that has a shipped one.
    assert.equal(withMediaToolPreset(withMediaToolChoice(blank(), 'eleven', 'text_to_speech'), '').preset, '');
  });

  it('drops hidden checks when the mapping is ready and drops custom arguments when switching back to a shipped mapping', () => {
    const tool = withMediaToolChoice(blank(), 'studio', 'text_to_speech');
    const own = withMediaToolPreset(tool, '');
    const partial = withMediaToolMap({ ...own, kinds: ['speech', 'image'] }, '{"image":');
    assert.deepEqual(partial.kinds, ['speech', 'image']);
    const mapped = withMediaToolMap(partial, '{"image":{"args":{"prompt":"{prompt}"}}}');
    assert.deepEqual(mapped.kinds, ['image']);
    assert.equal(mediaStepOneProblem(mapped), null);
    const speech = withMediaToolMap(mapped, '{"speech":{"args":{"line":"{text}"}}}');
    assert.deepEqual(speech.kinds, ['speech']);
    assert.deepEqual(withMediaToolPreset(speech, 'elevenlabs-speech'), tool);
    const saved = { ...ELEVEN, map: { speech: { args: { override: true } } } };
    assert.deepEqual(mediaSaveRequest(mediaDraftOfView(saved, []), { ...context, editing: saved }).source?.map, saved.map);
  });

  it('changes a saved one: its binding and mapping shown, its settings kept, never a key or an address sent', () => {
    const draft = mediaDraftOfView(ELEVEN, []);
    assert.equal(draft.origin, 'tool');
    assert.deepEqual([draft.server, draft.tool, draft.preset, draft.voice], ['host:elevenlabs', 'text_to_speech', 'elevenlabs-speech', 'v1']);
    const saved = mediaSaveRequest(draft, { ...context, editing: ELEVEN });
    assert.deepEqual(saved.source, { kinds: ['speech'], tool: { server: 'host:elevenlabs', name: 'text_to_speech' }, preset: 'elevenlabs-speech', speech: { voice: 'v1', model: 'eleven_v3' } });
    // A provider with a key and an address, turned into a tool: neither goes with it.
    const provider: MediaSourceView = { name: 'p', label: 'P', provider: 'acme', kinds: ['speech'], hasKey: true, keyHint: 'abcd', baseUrl: 'https://x.test', remote: true };
    const turned = withMediaToolChoice(withMediaTool(mediaDraftOfView(provider, [])), 'host:elevenlabs', 'text_to_speech');
    const sent = mediaSaveRequest(turned, { ...context, editing: provider }).source ?? {};
    assert.equal('apiKey' in sent, false);
    assert.equal('baseUrl' in sent, false);
  });

  it('lists the connectors and their tools with media.tools, a write of the person (it starts them)', async () => {
    const calls: Array<{ route: string; init?: SettingsCall }> = [];
    const api = { call: async (route: string, init?: SettingsCall) => (calls.push({ route, ...(init ? { init } : {}) }), { servers: [], presets: [] }) } as unknown as SettingsApi;
    await mediaToolsCall(api);
    await mediaToolsCall(api, 'studio');
    assert.deepEqual(calls, [
      { route: 'media.tools', init: { body: {} } },
      { route: 'media.tools', init: { body: { server: 'studio' } } },
    ]);
    assert.equal(SETTINGS_ROUTES['media.tools'], 'POST');
  });
});

describe('a tool source, drawn', () => {
  let render: (element: unknown) => string;
  let draw: (type: unknown, props?: Record<string, unknown>) => unknown;
  let MediaGroups: unknown;
  let MediaSourceForm: unknown;

  before(async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { EnvProvider, EMPTY_SESSIONS } = await import('../src/env.tsx');
    const { translator } = await import('../src/i18n.ts');
    const { createPageStore, StoreProvider } = await import('../src/store.ts');
    ({ MediaGroups, MediaSourceForm } = await import('../src/settings/MediaSources.tsx'));
    const store = createPageStore({
      api: { list: async () => ({ artifacts: [], types: [] }), events: () => () => {} } as unknown as PageApi,
      host: { canCreate: () => false, visible: () => true } as never,
      t: (key) => key,
      eventDelayMs: 0,
    });
    const api = { call: async () => ({}) } as unknown as SettingsApi;
    draw = (type, props) => createElement(type as never, props as never);
    render = (element) => {
      const env = createElement(EnvProvider, { env: { t: translator(undefined), api: {} as PageApi, sessions: EMPTY_SESSIONS, settings: api }, children: element as never });
      return renderToStaticMarkup(createElement(StoreProvider, { store, children: env }));
    };
  });

  it("shows the saved one's tool and connector, that the connector keeps the key, and why it is not available", () => {
    const html = render(draw(MediaGroups, { media: LIST, reload() {} }));
    const row = html.slice(html.indexOf('data-media-source="eleven"'));
    assert.match(row, /tool text_to_speech of host:elevenlabs/);
    assert.match(row, /The connector keeps the key/);
    assert.match(row, /No connected agent app lends the MCP server elevenlabs/);
  });

  it('offers the third way in the first step, with the connector, the tool and the mapping', () => {
    const form = render(draw(MediaSourceForm, { kind: 'speech', editing: null, media: LIST, reload() {}, onDone() {} }));
    assert.match(form, />A tool of a connector</);
    // Changing the saved one: the second step, no key field, the summary naming the tool.
    const editing = render(draw(MediaSourceForm, { kind: null, editing: ELEVEN, media: LIST, reload() {}, onDone() {} }));
    assert.match(editing, /data-media-summary="">text_to_speech · host:elevenlabs/);
    assert.doesNotMatch(editing, /data-media-key-mode/);
  });
});
