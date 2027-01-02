/**
 * Media on a site, in the viewer's browser (`lib/browser-media.ts`), with a fake providers' build and a Map for
 * storage:
 *
 * - Settings → Models' media part: a source with a pasted key, kept saved or in this tab only; nothing a page cannot
 *   run (a program, a key from the environment, an address the site does not allow); no `prefer`; signing out
 *   forgets every key; the site's own source listed first, with no key;
 * - a call: the site's own source for its kinds (and only what it can make), else the artifact's own source, else the
 *   default; the person allows it first (the same dialog as on a computer); only someone who edits; the hour's limit;
 *   a usage record with no prompt; the key goes to the providers' build, never to the site;
 * - music and sound effects as any other kind (measured from their files, counted in seconds); video never, said why.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MEDIA_KINDS, SITE_MEDIA_EDITORS_ONLY, SITE_MEDIA_VIDEO_FIX, SITE_MEDIA_VIDEO_REASON, siteMediaResult, type GrantAskEvent, type MediaMade, type MediaRequest, type MediaSourceSettings, type SiteMediaConfig, type SiteMediaInput } from '@openartifactsai/protocol';
import { BrowserMedia, BrowserMediaFailure, silentWav, type BrowserMediaSourceView, type MediaProvidersModule, type ProvidersCall, type SiteMediaClient } from '../src/lib/browser-media.ts';
import type { KeyValueStorage } from '../src/lib/site-models.ts';

const KEY = 'sk-viewer-own-key-7781';
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function memoryStorage(): KeyValueStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (key) => map.get(key) ?? null, setItem: (key, value) => void map.set(key, value), removeItem: (key) => void map.delete(key) };
}

/** The providers' build: OpenAI makes pictures and speech; a realtime model is something a page cannot open. */
function fakeProviders(calls: ProvidersCall[]): MediaProvidersModule {
  return {
    providerCatalog: () => [
      { provider: 'openai', label: 'OpenAI', kinds: ['speech', 'transcript', 'image'], key: true, keyEnv: [], baseUrl: 'https://api.openai.com/v1' },
      { provider: 'elevenlabs', label: 'ElevenLabs', kinds: ['speech', 'transcript', 'music', 'sfx'], key: true, keyEnv: [], baseUrl: 'https://api.elevenlabs.io' },
      { provider: 'gemini', label: 'Gemini', kinds: ['image', 'music', 'video'], key: true, keyEnv: [], baseUrl: 'https://generativelanguage.googleapis.com' },
    ],
    browserProblem: (config: MediaSourceSettings, kind) =>
      kind === 'video' ? SITE_MEDIA_VIDEO_REASON : config.provider === 'openai' && kind === 'speech' && !config.baseUrl ? 'speech: a realtime model needs a connection a web page cannot open with a key.' : null,
    describeInBrowser: async (config: MediaSourceSettings) => ({
      label: config.provider === 'openai' ? 'OpenAI' : config.provider === 'gemini' ? 'Gemini' : 'ElevenLabs',
      kinds: config.provider === 'openai' ? ['speech', 'transcript', 'image'] : config.provider === 'gemini' ? ['image', 'music', 'video'] : ['speech', 'transcript', 'music', 'sfx'],
      remote: true,
      image: { references: true, maxCount: 4 },
      speech: { formats: ['mp3'] },
      music: { instrumental: true, seconds: { min: 3, max: 600 }, maxCount: 4 },
      sfx: { loop: true, seconds: { min: 0.5, max: 30 }, maxCount: 4 },
    }),
    makeInBrowser: async (call: ProvidersCall) => {
      calls.push(call);
      const kind = call.request.kind;
      if (kind === 'music' || kind === 'sfx') {
        const count = (call.request as { count?: number }).count ?? 1;
        return { files: Array.from({ length: count }, (_, i) => ({ mime: 'audio/wav', bytes: silentWav(kind === 'music' ? 3 : 1), n: i + 1 })), model: kind === 'music' ? 'music_v2_5' : 'eleven_text_to_sound_v3' } as MediaMade;
      }
      return { files: [{ mime: 'image/png', bytes: PNG }], model: 'gpt-image-1' } as MediaMade;
    },
  };
}

/** The site's own source, as the browser asks it: what it was handed is kept. */
function fakeSite(asked: unknown[]): SiteMediaClient {
  return {
    async make(artifactId, request, inputs) {
      asked.push({ artifactId, request, inputs });
      return { files: [{ mime: 'audio/mpeg', bytes: Uint8Array.from([1, 2, 3]) }], model: 'house-1' } as MediaMade;
    },
    async hour() {
      return { speech: { calls: 3, limit: 60 } };
    },
  };
}

function setup(config: SiteMediaConfig, options: { storage?: KeyValueStorage & { map: Map<string, string> }; account?: string } = {}) {
  const storage = options.storage ?? memoryStorage();
  const made: ProvidersCall[] = [];
  const asked: unknown[] = [];
  const events: GrantAskEvent[] = [];
  const media = new BrowserMedia({
    account: options.account ?? 'u_ada',
    config,
    origin: 'https://artifacts.example.com',
    storage,
    providers: async () => fakeProviders(made),
    site: fakeSite(asked),
    emit: (event) => {
      if (event.type === 'grant/ask') events.push(event);
    },
  });
  return { media, storage, made, asked, events };
}

const ART = { id: 'art_poster', title: 'Poster', edits: true };
const finish = async (made: MediaMade) => ({ kind: 'image', files: made.files.map((_, i) => ({ ref: `/_blob/${String(i).repeat(32)}`, mime: 'image/png' })) }) as never;

/** Runs a call, allowing it when the dialog asks. */
async function run(t: ReturnType<typeof setup>, request: MediaRequest, artifact = ART, inputs: SiteMediaInput[] = []) {
  const call = t.media.run({ artifact, request, inputs: async () => inputs }, finish);
  for (let i = 0; i < 20 && !t.events.length; i++) await new Promise((done) => setTimeout(done, 5));
  const ask = t.events.shift();
  if (ask) t.media.grantsAnswer({ ask: ask.ask, allow: true });
  return call;
}

describe('a site’s media in the viewer’s browser: the sources', () => {
  it('keeps a pasted key saved, or in this tab only; lists it with the last four characters, never the key', async () => {
    const t = setup({ viewerKey: true });
    await t.media.mediaSet({ name: 'openai', source: { provider: 'openai', kinds: ['image'], apiKey: KEY } });
    const listed = await t.media.mediaList();
    const view = listed.sources.find((s) => s.name === 'openai')!;
    assert.equal(view.hasKey, true);
    assert.equal(view.keyHint, KEY.slice(-4));
    assert.equal(JSON.stringify(listed).includes(KEY), false, 'the list never says the key');
    assert.equal(listed.default.image, 'openai');
    assert.ok([...t.storage.map.values()].some((v) => v.includes(KEY)), 'saved in this origin’s storage');
    await t.media.mediaSet({ name: 'tab', source: { provider: 'elevenlabs', kinds: ['speech'], apiKey: 'el-tab-key-0001' }, tabOnly: true });
    assert.equal(((await t.media.mediaList()).sources.find((s) => s.name === 'tab') as BrowserMediaSourceView | undefined)?.tabOnly, true);
    assert.equal([...t.storage.map.values()].some((v) => v.includes('el-tab-key-0001')), false, 'a tab’s key is not saved');
    // Another tab (the same storage) sees the saved source, not this tab's.
    const other = setup({ viewerKey: true }, { storage: t.storage });
    assert.deepEqual((await other.media.mediaList()).sources.map((s) => s.name), ['openai']);
  });

  it('refuses what a page cannot run, prefer, the site’s reserved name, and an address the site does not allow', async () => {
    const t = setup({ viewerKey: true, endpoints: ['https://api.openai.com'] });
    const refused = async (request: Parameters<BrowserMedia['mediaSet']>[0], pattern: RegExp) => assert.rejects(t.media.mediaSet(request), pattern);
    await refused({ name: 'cmd', source: { command: ['say'], kinds: ['speech'] } as never }, /command: a program runs on a computer/);
    await refused({ name: 'env', source: { provider: 'openai', kinds: ['image'], apiKey: '${OPENAI_API_KEY}' } }, /a web page reads no environment/);
    await refused({ name: 'site', source: { provider: 'openai', kinds: ['image'], apiKey: KEY } }, /not "site"/);
    await refused({ prefer: { image: 'app' } } as never, /prefer: no agent app makes media on a site/);
    await refused({ name: 'el', source: { provider: 'elevenlabs', kinds: ['speech'], apiKey: KEY } }, /this site allows only https:\/\/api\.openai\.com/);
    await refused({ name: 'nope', source: { provider: 'acme', kinds: ['image'], apiKey: KEY } }, /not one a web page can call/);
    await t.media.mediaSet({ name: 'openai', source: { provider: 'openai', kinds: ['image'], apiKey: KEY } });
    assert.equal((await t.media.mediaList()).sources.length, 1);
  });

  it('a speech source a page cannot open is listed, and its kind said unavailable with the reason', async () => {
    const t = setup({ viewerKey: true });
    await t.media.mediaSet({ name: 'openai', source: { provider: 'openai', kinds: ['speech', 'image'], apiKey: KEY } });
    const kinds = Object.fromEntries((await t.media.mediaList()).kinds.map((k) => [k.kind, k]));
    assert.equal(kinds.speech!.available, false);
    assert.match(String(kinds.speech!.reason), /a connection a web page cannot open/);
    assert.equal(kinds.image!.available, true);
    // Every kind is answered, whatever it is.
    assert.deepEqual(Object.keys(kinds).sort(), [...MEDIA_KINDS].sort());
  });

  it('signing out forgets every key, saved and this tab’s', async () => {
    const t = setup({ viewerKey: true });
    await t.media.mediaSet({ name: 'openai', source: { provider: 'openai', kinds: ['image'], apiKey: KEY } });
    await t.media.mediaSet({ name: 'tab', source: { provider: 'elevenlabs', kinds: ['speech'], apiKey: 'el-tab-key-0001' }, tabOnly: true });
    t.media.forgetKeys();
    assert.deepEqual((await t.media.mediaList()).sources, []);
    assert.equal([...t.storage.map.values()].some((v) => v.includes(KEY)), false);
  });

  it('with OA_MEDIA=off and a site source: only the site’s source, nothing to set', async () => {
    const t = setup({ viewerKey: false, site: { label: 'House', kinds: ['speech'], remote: true } });
    const listed = await t.media.mediaList();
    assert.deepEqual(listed.sources.map((s) => [s.name, s.label, s.hasKey]), [['site', 'House', false]]);
    assert.equal(listed.default.speech, 'site');
    await assert.rejects(t.media.mediaSet({ name: 'openai', source: { provider: 'openai', kinds: ['image'], apiKey: KEY } }), /does not let viewers make media with their own keys/);
    const image = listed.kinds.find((k) => k.kind === 'image')!;
    assert.equal(image.available, false);
  });
});

describe('a site’s media in the viewer’s browser: a call', () => {
  it('the editor reads the requested uploads in order and identifies a missing recording', async () => {
    const { media } = setup({ viewerKey: true });
    const references = ['1', '2'].map((id) => `/_blob/${id.repeat(32)}`);
    const seen: string[] = [];
    const files = await media.readInputs({ kind: 'image', prompt: 'Together', references }, async (ref) => {
      seen.push(ref);
      return { mime: 'image/png', bytes: PNG };
    });
    assert.deepEqual(seen, references);
    assert.deepEqual(files.map((file) => file.name), ['reference-1', 'reference-2']);
    await assert.rejects(
      media.readInputs({ kind: 'transcript', audio: references[0]! }, async () => { throw new Error('HTTP 404'); }),
      { code: 'invalid_request', message: /audio: .* could not be read \(HTTP 404\)/ },
    );
  });

  it('the person allows it first; the key goes to the providers’ build only; a usage record without the prompt', async () => {
    const t = setup({ viewerKey: true });
    await t.media.mediaSet({ name: 'openai', source: { provider: 'openai', kinds: ['image'], apiKey: KEY } });
    const result = await run(t, { kind: 'image', prompt: 'A lighthouse at dusk' });
    assert.equal((result as unknown as { files: unknown[] }).files.length, 1);
    assert.equal(t.made.length, 1);
    assert.equal(t.made[0]!.key, KEY);
    assert.equal(t.asked.length, 0, 'the site is never asked');
    const usage = JSON.stringify(t.media.usageSummary(ART.id));
    assert.match(usage, /image/);
    assert.equal(usage.includes('lighthouse'), false);
    assert.equal(usage.includes(KEY), false);
    // Allowed once, the next call is not asked again.
    await t.media.run({ artifact: ART, request: { kind: 'image', prompt: 'again' }, inputs: async () => [] }, finish);
    assert.equal(t.made.length, 2);
  });

  it('only someone who edits; a refusal in the dialog is not_granted', async () => {
    const t = setup({ viewerKey: true });
    await t.media.mediaSet({ name: 'openai', source: { provider: 'openai', kinds: ['image'], apiKey: KEY } });
    await assert.rejects(t.media.run({ artifact: { ...ART, edits: false }, request: { kind: 'image', prompt: 'x' }, inputs: async () => [] }, finish), (e: unknown) => e instanceof BrowserMediaFailure && e.code === 'not_granted' && e.message === SITE_MEDIA_EDITORS_ONLY);
    const call = t.media.run({ artifact: ART, request: { kind: 'image', prompt: 'x' }, inputs: async () => [] }, finish);
    for (let i = 0; i < 20 && !t.events.length; i++) await new Promise((done) => setTimeout(done, 5));
    t.media.grantsAnswer({ ask: t.events.shift()!.ask, allow: false });
    await assert.rejects(call, (e: unknown) => e instanceof BrowserMediaFailure && e.code === 'not_granted');
    assert.equal(t.made.length, 0);
  });

  it('the site’s own source answers its kinds first, without the key; the viewer’s the rest', async () => {
    const t = setup({ viewerKey: true, site: { label: 'House', kinds: ['speech'], remote: true, speech: { formats: ['mp3'] } } });
    await t.media.mediaSet({ name: 'el', source: { provider: 'elevenlabs', kinds: ['speech'], apiKey: KEY } });
    await t.media.mediaSet({ name: 'openai', source: { provider: 'openai', kinds: ['image'], apiKey: KEY } });
    await run(t, { kind: 'speech', lines: [{ text: 'Hello.' }] } as MediaRequest);
    assert.equal(t.asked.length, 1, 'the site made the speech');
    assert.equal(t.made.length, 0, 'not the viewer’s ElevenLabs');
    assert.equal(JSON.stringify(t.asked).includes(KEY), false, 'the site is never handed a key');
    await run(t, { kind: 'image', prompt: 'x' });
    assert.equal(t.made.length, 1, 'the viewer’s source made the picture');
    const offers = await t.media.offers(ART);
    assert.equal(offers.speech?.name, 'site');
    assert.deepEqual(offers.speech?.hour, { calls: 3, limit: 60 });
    assert.equal(offers.image?.name, 'openai');
  });

  it('what the site’s source cannot make goes to the viewer’s; without one it is unsupported', async () => {
    const site = { label: 'House', kinds: ['image' as const], remote: true, image: { references: false } };
    const t = setup({ viewerKey: true, site });
    await t.media.mediaSet({ name: 'openai', source: { provider: 'openai', kinds: ['image'], apiKey: KEY } });
    const withReference: MediaRequest = { kind: 'image', prompt: 'x', references: [`/_blob/${'a'.repeat(32)}`] } as MediaRequest;
    await run(t, withReference, ART, [{ name: 'reference-1', mime: 'image/png', bytes: PNG }]);
    assert.equal(t.made.length, 1, 'the viewer’s source took the reference');
    assert.equal(t.asked.length, 0);
    const only = setup({ viewerKey: false, site });
    await assert.rejects(only.media.run({ artifact: ART, request: withReference, inputs: async () => [] }, finish), (e: unknown) => e instanceof BrowserMediaFailure && e.code === 'unsupported');
  });

  it('the artifact’s own source comes before the default', async () => {
    const t = setup({ viewerKey: true });
    await t.media.mediaSet({ name: 'openai', source: { provider: 'openai', kinds: ['image'], apiKey: KEY } });
    await t.media.mediaSet({ name: 'second', source: { provider: 'openai', kinds: ['image'], apiKey: 'sk-second-0002' } });
    assert.equal((await t.media.mediaList()).default.image, 'openai');
    t.media.mediaArtifact({ artifactId: ART.id, kind: 'image', source: 'second' });
    await run(t, { kind: 'image', prompt: 'x' });
    assert.equal(t.made[0]!.key, 'sk-second-0002');
    const offers = await t.media.offers(ART);
    assert.equal(offers.image?.via, 'artifact');
  });

  it('the hour’s limit per artifact and kind: the next call is rate_limited', async () => {
    const t = setup({ viewerKey: true });
    await t.media.mediaSet({ name: 'openai', source: { provider: 'openai', kinds: ['image'], apiKey: KEY }, limits: { image: 1 } } as never);
    await run(t, { kind: 'image', prompt: 'one' });
    await assert.rejects(t.media.run({ artifact: ART, request: { kind: 'image', prompt: 'two' }, inputs: async () => [] }, finish), (e: unknown) => e instanceof BrowserMediaFailure && e.code === 'rate_limited');
    assert.equal(t.made.length, 1);
  });

  it('the day’s limit per source and kind, over every artifact and after a reload: past it the source is not asked', async () => {
    const t = setup({ viewerKey: true });
    await t.media.mediaSet({ name: 'openai', source: { provider: 'openai', kinds: ['image'], apiKey: KEY }, dailyLimits: { image: 2 } } as never);
    await run(t, { kind: 'image', prompt: 'one' });
    await run(t, { kind: 'image', prompt: 'two' }, { ...ART, id: 'art_other' });
    const again = setup({ viewerKey: true }, { storage: t.storage });
    const listed = await again.media.mediaList();
    assert.deepEqual([listed.dailyLimits.image, listed.dailyLimits.music, listed.sources[0]!.day], [2, 100, { image: { calls: 2, limit: 2 } }]);
    assert.deepEqual((await again.media.offers(ART)).image?.day, { calls: 2, limit: 2 });
    await assert.rejects(again.media.run({ artifact: ART, request: { kind: 'image', prompt: 'three' }, inputs: async () => [] }, finish), (e: unknown) => e instanceof BrowserMediaFailure && e.code === 'rate_limited' && /for today/.test(e.message) && /Settings/.test(String(e.fix)));
    assert.deepEqual([t.made.length, again.made.length], [2, 0]);
    await assert.rejects(again.media.mediaSet({ dailyLimits: { image: -1 } }), /whole number/);
    await assert.rejects(again.media.mediaSet({ name: 'ref', source: { provider: 'openai', kinds: ['image'], apiKey: 'oskey:00ff#wxyz' } }), (e: Error & { code?: string }) => e.code === 'invalid_argument');
  });

  it('no source: no_source, with where to set one', async () => {
    const t = setup({ viewerKey: true });
    await assert.rejects(t.media.run({ artifact: ART, request: { kind: 'image', prompt: 'x' }, inputs: async () => [] }, finish), (e: unknown) => e instanceof BrowserMediaFailure && e.code === 'no_source' && /Settings/.test(String(e.fix)));
  });
});

describe('a site’s media in the viewer’s browser: music and sound effects, never video', () => {
  /** What the page's frame does with what was made: measured, stored, shaped as on a computer. */
  const shaped = (stored: string[]) => async (made: MediaMade, by: { label: string; name: string }, _inputs: SiteMediaInput[], request: MediaRequest) =>
    (
      await siteMediaResult({
        request,
        made,
        by,
        caller: 'page',
        at: '2026-12-20T00:00:00.000Z',
        store: async (file) => {
          stored.push(file.name);
          return `/_blob/${String(stored.length).padStart(32, '0')}`;
        },
      })
    ).result;

  it('music and a sound effect with the viewer’s key: allowed per kind, made in the page, measured from the files, counted in seconds', async () => {
    const t = setup({ viewerKey: true });
    await t.media.mediaSet({ name: 'el', source: { provider: 'elevenlabs', kinds: ['music', 'sfx'], apiKey: KEY } });
    const stored: string[] = [];
    const finishing = shaped(stored);
    const make = async (request: MediaRequest) => {
      const call = t.media.run({ artifact: ART, request, inputs: async () => [] }, (made, by, inputs) => finishing(made, by, inputs, request));
      for (let i = 0; i < 20 && !t.events.length; i++) await new Promise((done) => setTimeout(done, 5));
      const ask = t.events.shift();
      assert.ok(ask, `${request.kind}: the person is asked`);
      t.media.grantsAnswer({ ask: ask.ask, allow: true });
      return call;
    };
    const music = (await make({ kind: 'music', prompt: 'calm piano', seconds: 3, count: 2 })) as { clips: Array<{ n: number; dur: number; mime: string }>; model: string };
    assert.deepEqual(music.clips.map((c) => [c.n, c.dur, c.mime]), [[1, 3, 'audio/wav'], [2, 3, 'audio/wav']]);
    assert.equal(music.model, 'music_v2_5');
    const sound = (await make({ kind: 'sfx', prompt: 'a soft click', loop: true })) as { clips: Array<{ n: number; dur: number }> };
    assert.deepEqual(sound.clips.map((c) => [c.n, c.dur]), [[1, 1]]);
    assert.deepEqual(stored, ['music-1.wav', 'music-2.wav', 'sound-1.wav']);
    assert.deepEqual(t.made.map((c) => [c.request.kind, c.key]), [['music', KEY], ['sfx', KEY]]);
    // A usage record per call, in seconds; no prompt in it.
    const records = [...t.storage.map.values()].flatMap((v) => {
      const parsed = (JSON.parse(v) as { data?: unknown }).data;
      return Array.isArray(parsed) ? (parsed as Array<{ kind?: string; units?: { seconds?: number } }>) : [];
    });
    assert.deepEqual(records.filter((r) => r.kind === 'music' || r.kind === 'sfx').map((r) => [r.kind, r.units?.seconds]), [['music', 6], ['sfx', 1]]);
    assert.equal(JSON.stringify(records).includes('calm piano'), false);
    // What the source cannot do is refused before it runs: Gemini makes no sound effects.
    const offers = await t.media.offers(ART);
    assert.equal(offers.music?.available, true);
    assert.deepEqual(offers.music?.music, { instrumental: true, seconds: { min: 3, max: 600 }, maxCount: 4 });
    assert.equal(offers.sfx?.available, true);
  });

  it('video: Settings and limits() say why, with or without a source; a call is refused with what to do instead; nothing is asked', async () => {
    const t = setup({ viewerKey: true });
    const none = (await t.media.mediaList()).kinds.find((k) => k.kind === 'video')!;
    assert.deepEqual([none.available, none.reason, (none as { notOnSite?: true }).notOnSite], [false, SITE_MEDIA_VIDEO_REASON, true]);
    let offers = await t.media.offers(ART);
    assert.equal(offers.video?.available, false);
    assert.equal(offers.video?.reason, SITE_MEDIA_VIDEO_REASON);
    // A source that makes video in its own right changes nothing here.
    await t.media.mediaSet({ name: 'gem', source: { provider: 'gemini', kinds: ['image', 'music', 'video'], apiKey: KEY } });
    const set = (await t.media.mediaList()).kinds.find((k) => k.kind === 'video')!;
    assert.deepEqual([set.source, set.available, set.reason], ['gem', false, SITE_MEDIA_VIDEO_REASON]);
    offers = await t.media.offers(ART);
    assert.deepEqual([offers.video?.name, offers.video?.available, offers.video?.reason], ['gem', false, SITE_MEDIA_VIDEO_REASON]);
    assert.equal(offers.music?.available, true, 'its music is made');
    await assert.rejects(t.media.run({ artifact: ART, request: { kind: 'video', prompt: 'a paper boat' }, inputs: async () => [] }, finish), (e: unknown) => {
      assert.ok(e instanceof BrowserMediaFailure);
      assert.equal(e.code, 'unsupported');
      assert.equal(e.message, SITE_MEDIA_VIDEO_REASON);
      assert.equal(e.fix, SITE_MEDIA_VIDEO_FIX);
      return true;
    });
    assert.equal(t.events.length, 0, 'the person is not asked');
    assert.equal(t.made.length, 0);
    const tested = await t.media.mediaTest({ name: 'gem', kind: 'video' });
    assert.deepEqual(tested, { ok: false, message: SITE_MEDIA_VIDEO_REASON });
  });

  it('each kind’s hourly limit: music 10, video 4, the others 30, unless the viewer set one', async () => {
    const t = setup({ viewerKey: true });
    assert.deepEqual((await t.media.mediaList()).limits, { speech: 30, transcript: 30, image: 30, music: 10, sfx: 30, video: 4 });
    await t.media.mediaSet({ name: 'el', source: { provider: 'elevenlabs', kinds: ['music'], apiKey: KEY }, limits: { music: 1 } } as never);
    const offers = await t.media.offers(ART);
    assert.deepEqual(offers.music?.hour, { calls: 0, limit: 1 });
    assert.deepEqual(offers.sfx, null, 'no source for sound effects yet');
  });

  it('a test of a music or sound source makes the shortest clip it can and plays it back', async () => {
    const t = setup({ viewerKey: true });
    await t.media.mediaSet({ name: 'el', source: { provider: 'elevenlabs', kinds: ['music', 'sfx'], apiKey: KEY } });
    const music = await t.media.mediaTest({ name: 'el', kind: 'music' });
    assert.equal(music.ok, true);
    assert.equal(music.message, 'ElevenLabs made music.');
    assert.match(String(music.audio), /^data:audio\/wav;base64,/);
    assert.equal(music.dur, 3);
    const sound = await t.media.mediaTest({ name: 'el', kind: 'sfx' });
    assert.equal(sound.message, 'ElevenLabs made a sound.');
    assert.deepEqual(t.made.map((c) => [c.request.kind, (c.request as { seconds?: number }).seconds]), [['music', 3], ['sfx', 1]]);
  });
});
