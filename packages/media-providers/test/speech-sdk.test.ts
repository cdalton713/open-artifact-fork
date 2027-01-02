/**
 * The Speech SDK provider against a FAKE `@speech-sdk/core` in a temporary folder (OPEN_ARTIFACTS_MEDIA_SPEECH_SDK):
 * the real SDK is never installed, and no vendor is reached.
 */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { commandRequest, errorOf, holdsKey, KEY, resultOf, run, runBin, smallWav, tempDir } from './helpers.ts';

const wav = smallWav(480);

/** A folder with a fake `@speech-sdk/core` installed: it records every call in `calls.jsonl` beside it. */
function fakeSdk(): { dir: string; calls: () => Record<string, any>[] } {
  const dir = tempDir('sdk');
  const pkg = join(dir, 'node_modules', '@speech-sdk', 'core');
  mkdirSync(pkg, { recursive: true });
  const log = join(dir, 'calls.jsonl');
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@speech-sdk/core', version: '0.38.0', type: 'module', exports: { '.': './index.js', './providers': './providers.js' } }));
  writeFileSync(
    join(pkg, 'providers.js'),
    `const make = (prefix, fallback) => (settings) => (modelId) => ({ prefix, modelId: modelId ?? fallback, settings, provider: { models: [{ id: fallback, features: ${'["timestamps"]'} }] } });
export const createCartesia = make('cartesia', 'sonic-2');
export const createOpenAI = make('openai', 'gpt-4o-mini-tts');
export const createMiniMax = make('minimax', 'speech-02');
`,
  );
  writeFileSync(
    join(pkg, 'index.js'),
    `import { appendFileSync } from 'node:fs';
const WAV = Uint8Array.from(${JSON.stringify([...wav])});
const WORD_TIMES = new Set(['cartesia']);
export async function generateSpeech(request) {
  const { model, ...rest } = request;
  appendFileSync(${JSON.stringify(log)}, JSON.stringify({ ...rest, model: { prefix: model.prefix, modelId: model.modelId, settings: model.settings } }) + '\\n');
  if (request.text.includes('REFUSE')) throw Object.assign(new Error('Unauthorized: invalid key ' + model.settings.apiKey), { name: 'ApiError', status: 401 });
  if (request.text.includes('BREAK')) throw Object.assign(new Error('Service down'), { name: 'ApiError', status: 503 });
  if (request.timestamps && !WORD_TIMES.has(model.prefix)) throw Object.assign(new Error('no word times'), { name: 'TimestampProviderRequiredError' });
  const words = request.text.split(' ').map((text, i) => ({ text, start: i * 0.3, end: i * 0.3 + 0.25 }));
  return { audio: { uint8Array: WAV, mediaType: 'audio/wav' }, ...(request.timestamps ? { timestamps: words } : {}), metadata: {} };
}
`,
  );
  return {
    dir,
    calls: () => {
      try {
        return readFileSync(log, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Record<string, any>);
      } catch {
        return [];
      }
    },
  };
}

test('speech-sdk: each line through generateSpeech, the key and the address given to the vendor\'s factory, word times', async () => {
  const sdk = fakeSdk();
  const request = commandRequest(
    'speech',
    { lines: [{ text: 'One two three' }, { text: 'Four', say: 'Four five' }], timestamps: 'prefer', instructions: 'warm' },
    { provider: 'speech-sdk', baseUrl: 'https://proxy.example.com/cartesia', speech: { model: 'cartesia/sonic-2', voice: 'voice-9' } },
    { options: { speed: 'fast' } },
  );
  const ran = await run(request, { OPEN_ARTIFACTS_MEDIA_SPEECH_SDK: sdk.dir });
  assert.equal(ran.code, 0, ran.stderr);
  const result = resultOf(ran);
  assert.equal(result.model, 'cartesia/sonic-2');
  assert.equal(result.voice, 'voice-9');
  assert.equal(result.files.length, 2);
  assert.deepEqual(new Uint8Array(readFileSync(result.files[0].path)), wav);
  assert.deepEqual(result.files[0].words, [
    { text: 'One', start: 0, end: 0.25 },
    { text: 'two', start: 0.3, end: 0.55 },
    { text: 'three', start: 0.6, end: 0.85 },
  ]);
  assert.equal(result.files[0].mime, 'audio/wav');
  const calls = sdk.calls();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], {
    voice: 'voice-9',
    text: 'One two three',
    output: { format: 'wav' },
    instructions: 'warm',
    providerOptions: { speed: 'fast' },
    timestamps: true,
    model: { prefix: 'cartesia', modelId: 'sonic-2', settings: { apiKey: KEY, baseURL: 'https://proxy.example.com/cartesia' } },
  });
  assert.equal(calls[1]!.text, 'Four five');
  assert.equal(ran.lines.filter((line) => 'progress' in line).length, 2);
});

test('speech-sdk: timestamps "require" on a vendor without word times is unsupported before the SDK is called', async () => {
  const sdk = fakeSdk();
  const ran = await run(commandRequest('speech', { lines: [{ text: 'Hi' }], timestamps: 'require' }, { provider: 'speech-sdk', speech: { model: 'openai/gpt-4o-mini-tts', voice: 'alloy' } }), {
    OPEN_ARTIFACTS_MEDIA_SPEECH_SDK: sdk.dir,
  });
  assert.equal(ran.code, 1);
  assert.equal(errorOf(ran).code, 'unsupported');
  assert.equal(sdk.calls().length, 0);
});

test('speech-sdk: "prefer" on a model without word times records without them, and stops asking after the first line', async () => {
  const sdk = fakeSdk();
  const ran = await run(commandRequest('speech', { lines: [{ text: 'A b' }, { text: 'C d' }], timestamps: 'prefer', format: 'mp3' }, { provider: 'speech-sdk', speech: { model: 'minimax', voice: 'v' } }), {
    OPEN_ARTIFACTS_MEDIA_SPEECH_SDK: sdk.dir,
  });
  assert.equal(ran.code, 0, ran.stderr);
  const result = resultOf(ran);
  assert.equal(result.files.length, 2);
  assert.equal(result.files[0].words, undefined);
  assert.equal(result.files[0].mime, 'audio/mpeg');
  assert.deepEqual(
    sdk.calls().map((call) => [call.text, call.timestamps ?? false, call.model.modelId]),
    [
      ['A b', true, 'speech-02'],
      ['A b', false, 'speech-02'],
      ['C d', false, 'speech-02'],
    ],
  );
  assert.equal(sdk.calls()[0]!.model.settings.baseURL, undefined);
});

test('speech-sdk: a refused key is session_expired in fixed words, the key out of every message', async () => {
  const sdk = fakeSdk();
  const ran = await run(commandRequest('speech', { lines: [{ text: 'REFUSE me' }, { text: 'next' }] }, { provider: 'speech-sdk', speech: { model: 'cartesia/sonic-2', voice: 'v' } }), {
    OPEN_ARTIFACTS_MEDIA_SPEECH_SDK: sdk.dir,
  });
  assert.equal(ran.code, 1);
  assert.equal(errorOf(ran).code, 'session_expired');
  assert.match(errorOf(ran).message, /refused the key/);
  assert.equal(sdk.calls().length, 1, 'the rest are not tried');
  assert.ok(!holdsKey(ran.stdout + ran.stderr));
  // A vendor's failure on one line leaves the others.
  const broke = await run(commandRequest('speech', { lines: [{ text: 'fine' }, { text: 'BREAK' }] }, { provider: 'speech-sdk', speech: { model: 'cartesia/sonic-2', voice: 'v' } }), {
    OPEN_ARTIFACTS_MEDIA_SPEECH_SDK: sdk.dir,
  });
  assert.equal(broke.code, 0, broke.stderr);
  assert.deepEqual(resultOf(broke).failed, [{ n: 2, code: 'upstream_error', message: 'Speech SDK (cartesia): Service down' }]);
});

test('speech-sdk: no model, an unknown vendor or no voice is invalid_request; a folder without the SDK is an error, never an install', async () => {
  const sdk = fakeSdk();
  const env = { OPEN_ARTIFACTS_MEDIA_SPEECH_SDK: sdk.dir };
  const line = { lines: [{ text: 'Hi' }] };
  assert.equal(errorOf(await run(commandRequest('speech', line, { provider: 'speech-sdk' }), env)).code, 'invalid_request');
  assert.equal(errorOf(await run(commandRequest('speech', line, { provider: 'speech-sdk', speech: { model: 'nobody/x', voice: 'v' } }), env)).code, 'invalid_request');
  assert.equal(errorOf(await run(commandRequest('speech', line, { provider: 'speech-sdk', speech: { model: 'cartesia/sonic-2' } }), env)).code, 'invalid_request');
  assert.equal(sdk.calls().length, 0);
  const empty = tempDir('no-sdk');
  const missing = await run(commandRequest('speech', line, { provider: 'speech-sdk', speech: { model: 'cartesia/sonic-2', voice: 'v' } }), { OPEN_ARTIFACTS_MEDIA_SPEECH_SDK: empty });
  assert.equal(errorOf(missing).code, 'upstream_error');
  assert.match(errorOf(missing).message, /not installed in/);
});

test('speech-sdk: describe reads the installed SDK\'s models (no install, no vendor)', async () => {
  const sdk = fakeSdk();
  const ran = await runBin('describe', JSON.stringify({ v: 1, config: { provider: 'speech-sdk', speech: { model: 'minimax', voice: 'v' } } }), { OPEN_ARTIFACTS_MEDIA_SPEECH_SDK: sdk.dir });
  assert.equal(ran.code, 0, ran.stderr);
  const description = ran.lines[0] as Record<string, any>;
  assert.equal(description.label, 'Speech SDK (minimax)');
  assert.equal(description.remote, true);
  assert.deepEqual(description.kinds, ['speech']);
  assert.equal(description.speech.defaultVoice, 'v');
  assert.deepEqual(description.speech.models, ['minimax', 'minimax/speech-02']);
  assert.equal(description.speech.timestamps, true, 'the fake SDK says its model gives word times');
  assert.equal(sdk.calls().length, 0);
});
