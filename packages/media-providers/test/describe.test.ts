/** `describe` and `providers`: what a source can do, whether it stays on this computer, and the catalog. */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { MediaProviderInfo, MediaSourceDescription } from '@openartifactsai/protocol';
import { PROVIDERS, providerCatalog } from '../src/index.ts';
import { holdsKey, KEY, runBin, startVendor, type FakeVendor } from './helpers.ts';

let vendor: FakeVendor;
before(async () => {
  vendor = await startVendor();
});
after(async () => {
  await vendor.close();
});

const describe = async (config: unknown, env?: Record<string, string | undefined>) => {
  const ran = await runBin('describe', config === undefined ? '' : JSON.stringify({ v: 1, config }), env);
  return { ran, description: ran.lines[0] as unknown as MediaSourceDescription };
};

test('describe: OpenAI on 127.0.0.1 stays on this computer; its kinds and what each can do', async () => {
  vendor.answer(() => ({ status: 500 }));
  const { ran, description } = await describe({ provider: 'openai', baseUrl: `${vendor.url}/v1`, speech: { voice: 'nova' } });
  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(ran.lines.length, 1);
  assert.equal(description.label, 'OpenAI');
  assert.equal(description.remote, false);
  assert.deepEqual(description.kinds, ['speech', 'transcript', 'image']);
  assert.equal(description.speech?.timestamps, false);
  assert.equal(description.speech?.instructions, true);
  assert.equal(description.speech?.defaultVoice, 'nova');
  assert.deepEqual(description.speech?.formats, ['wav', 'mp3']);
  assert.ok(description.speech?.voices?.some((voice) => voice.id === 'alloy'));
  assert.equal(description.transcript?.words, true);
  assert.equal(description.image?.references, true);
  assert.equal(description.image?.transparent, true);
  assert.equal(description.image?.maxCount, 4);
  assert.equal(vendor.seen.length, 0, 'OpenAI is described without a request');
  for (const host of ['http://localhost:8880/v1', 'http://[::1]:9000', 'http://127.1.2.3']) {
    assert.equal((await describe({ provider: 'openai', baseUrl: host })).description.remote, false, host);
  }
});

test('describe: a vendor at its own address is remote; Gemini makes pictures, music and video, not speech', async () => {
  const { ran, description } = await describe({ provider: 'gemini' });
  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(description.remote, true);
  assert.deepEqual(description.kinds, ['image', 'music', 'video']);
  assert.equal(description.image?.transparent, false);
  assert.equal(description.image?.references, true);
  assert.ok(description.image?.aspects?.includes('16:9'));
  assert.deepEqual(description.music, { instrumental: true, seconds: { min: 45, max: 300 }, maxCount: 4, models: ['lyria-4', 'lyria-3.5', 'lyria-3-clip-preview'] });
  assert.deepEqual(description.video, {
    aspects: ['16:9', '9:16'],
    resolutions: ['360p', '720p', '1080p', '4k'],
    seconds: { min: 3, max: 15 },
    firstFrame: false,
    references: true,
    maxReferences: 1,
    audio: true,
    silent: false,
    models: ['gemini-omni-1.2-flash'],
  });
  assert.equal(description.sfx, undefined, 'Gemini has no sound-effect model');
});

test('describe: the music lengths follow the chosen Lyria model; no request is made', async () => {
  vendor.answer(() => ({ status: 500 }));
  const lyria35 = (await describe({ provider: 'gemini', baseUrl: vendor.url, music: { model: 'lyria-3.5' } })).description;
  assert.deepEqual(lyria35.music?.seconds, { min: 10, max: 180 });
  assert.deepEqual(lyria35.music?.models, ['lyria-3.5', 'lyria-4', 'lyria-3-clip-preview']);
  const clip = (await describe({ provider: 'gemini', baseUrl: vendor.url, music: { model: 'lyria-3-clip-preview' } })).description;
  assert.deepEqual(clip.music?.seconds, { min: 30, max: 30 });
  const own = (await describe({ provider: 'gemini', baseUrl: vendor.url, music: { model: 'lyria-next' } })).description;
  assert.equal(own.music?.seconds, undefined, 'a model it does not know: no range is promised');
  assert.equal(vendor.seen.length, 0);
});

test('describe: ElevenLabs makes music and sound effects; Ark makes video, its ranges by model', async () => {
  vendor.answer(() => ({ body: { voices: [] } }));
  const eleven = (await describe({ provider: 'elevenlabs', baseUrl: vendor.url }, { OPEN_ARTIFACTS_MEDIA_KEY: undefined })).description;
  assert.deepEqual(eleven.kinds, ['speech', 'transcript', 'music', 'sfx']);
  assert.deepEqual(eleven.music, { instrumental: true, seconds: { min: 3, max: 600 }, maxCount: 4, models: ['music_v2_5', 'music_v2'] });
  assert.deepEqual(eleven.sfx, { loop: true, seconds: { min: 0.5, max: 30 }, maxCount: 4, models: ['eleven_text_to_sound_v3'] });

  const ark = (await describe({ provider: 'ark' })).description;
  assert.equal(ark.label, 'Volcengine Ark');
  assert.equal(ark.remote, true);
  assert.deepEqual(ark.kinds, ['video']);
  assert.deepEqual(ark.video, {
    aspects: ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9'],
    resolutions: ['480p', '720p', '1080p'],
    seconds: { min: 4, max: 15 },
    firstFrame: true,
    references: true,
    maxReferences: 1,
    audio: true,
    silent: true,
    models: ['doubao-seedance-2-0-260128', 'doubao-seedance-2-5-260628', 'doubao-seedance-2-6-261215'],
  });
  const ark26 = (await describe({ provider: 'ark', video: { model: 'doubao-seedance-2-6-261215' } })).description;
  assert.deepEqual([ark26.video?.resolutions, ark26.video?.seconds], [['720p', '1080p'], { min: 4, max: 30 }]);
  const ark25 = (await describe({ provider: 'ark', video: { model: 'doubao-seedance-2-5-260628' } })).description;
  assert.deepEqual([ark25.video?.resolutions, ark25.video?.seconds], [['480p', '720p', '1080p'], { min: 4, max: 30 }]);
  // An endpoint id: what every model makes.
  const endpoint = (await describe({ provider: 'ark', video: { model: 'ep-20261220-abcde' } })).description;
  assert.deepEqual([endpoint.video?.resolutions, endpoint.video?.seconds, endpoint.video?.models?.[0]], [['720p', '1080p'], { min: 4, max: 15 }, 'ep-20261220-abcde']);
});

test('describe: ElevenLabs lists the account\'s voices with the key; without the vendor, none and no error', async () => {
  vendor.answer(() => ({
    body: {
      voices: [
        { voice_id: 'abc', name: 'Aria', labels: { accent: 'american', gender: 'female' }, verified_languages: [{ language: 'en', locale: 'en-US' }] },
        { voice_id: 'def', name: 'Kai' },
      ],
    },
  }));
  const { ran, description } = await describe({ provider: 'elevenlabs', baseUrl: vendor.url });
  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(description.remote, false);
  assert.deepEqual(description.speech?.voices, [
    { id: 'abc', name: 'Aria', languages: ['en-US'], traits: ['american', 'female'] },
    { id: 'def', name: 'Kai' },
  ]);
  assert.equal(description.speech?.timestamps, true);
  assert.equal(description.transcript?.words, true);
  assert.equal(vendor.seen[0]!.url, '/v1/voices');
  assert.equal(vendor.seen[0]!.headers['xi-api-key'], KEY);

  vendor.answer(() => ({ status: 401, body: { detail: { message: `bad key ${KEY}` } } }));
  const failed = await describe({ provider: 'elevenlabs', baseUrl: vendor.url });
  assert.equal(failed.ran.code, 0);
  assert.equal(failed.description.speech?.voices, undefined);
  assert.ok(!holdsKey(failed.ran.stdout + failed.ran.stderr));

  vendor.answer(() => ({ body: { voices: [] } }));
  const keyless = await describe({ provider: 'elevenlabs', baseUrl: vendor.url }, { OPEN_ARTIFACTS_MEDIA_KEY: undefined });
  assert.equal(keyless.ran.code, 0);
  assert.equal(vendor.seen.length, 0, 'no key: the voices are not asked for');
});

test('describe: nothing on standard input describes the package; an unknown provider is an error', async () => {
  const { ran, description } = await describe(undefined);
  assert.equal(ran.code, 0, ran.stderr);
  assert.deepEqual(description.kinds, ['speech', 'transcript', 'image', 'music', 'sfx', 'video']);
  const unknown = await describe({ provider: 'nobody' });
  assert.equal(unknown.ran.code, 1);
  assert.equal((unknown.ran.lines[0]!.error as { code: string }).code, 'invalid_request');
});

test('providers: the catalog, one entry a provider, the same as the module exports', async () => {
  const ran = await runBin('providers', undefined);
  assert.equal(ran.code, 0, ran.stderr);
  const catalog = ran.lines[0] as unknown as MediaProviderInfo[];
  assert.deepEqual(catalog, providerCatalog());
  assert.deepEqual(catalog, PROVIDERS);
  assert.deepEqual(
    catalog.map((p) => [p.provider, p.label, p.kinds]),
    [
      ['openai', 'OpenAI', ['speech', 'transcript', 'image']],
      ['elevenlabs', 'ElevenLabs', ['speech', 'transcript', 'music', 'sfx']],
      ['gemini', 'Google Gemini', ['image', 'music', 'video']],
      ['ark', 'Volcengine Ark', ['video']],
      ['speech-sdk', 'Speech SDK', ['speech']],
    ],
  );
  const by = Object.fromEntries(catalog.map((p) => [p.provider, p]));
  assert.deepEqual(by.openai!.keyEnv, ['OPENAI_API_KEY']);
  assert.equal(by.openai!.models?.speech?.[0], 'gpt-realtime-2.1-mini');
  assert.equal(by.openai!.models?.transcript?.[0], 'gpt-transcribe');
  assert.equal(by.openai!.models?.image?.[0], 'gpt-image-2.6-flare');
  assert.equal(by.openai!.voices?.length, 10, 'the realtime voices: OpenAI speaks through them');
  assert.deepEqual(by.elevenlabs!.keyEnv, ['ELEVENLABS_API_KEY']);
  assert.deepEqual(by.elevenlabs!.models?.music, ['music_v2_5', 'music_v2']);
  assert.deepEqual(by.elevenlabs!.models?.sfx, ['eleven_text_to_sound_v3']);
  assert.deepEqual(by.gemini!.keyEnv, ['GEMINI_API_KEY', 'GOOGLE_API_KEY']);
  assert.deepEqual(by.gemini!.models?.music, ['lyria-4', 'lyria-3.5', 'lyria-3-clip-preview']);
  assert.deepEqual(by.gemini!.models?.video, ['gemini-omni-1.2-flash']);
  assert.deepEqual(by.ark!.keyEnv, ['ARK_API_KEY']);
  assert.equal(by.ark!.baseUrl, 'https://ark.cn-beijing.volces.com/api/v3');
  assert.equal(by.ark!.models?.video?.[0], 'doubao-seedance-2-0-260128');
  assert.equal(by['speech-sdk']!.keyEnv[0], 'TTS_API_KEY');
  assert.ok(by['speech-sdk']!.keyEnv.includes('CARTESIA_API_KEY'));
  for (const entry of catalog) {
    assert.equal(entry.key, true);
    // Ark's key page is not named: its address is not confirmed.
    if (entry.provider !== 'ark') assert.ok(entry.keyUrl?.startsWith('https://'));
  }
});
