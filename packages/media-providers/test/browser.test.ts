/**
 * The providers built for a web page (`browser-build.mjs`, `src/browser.ts`): one module with no Node module in it,
 * which says what a page cannot make and makes the rest against a fake vendor, its files coming back as bytes and the
 * key taken out of its failures.
 */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { browserBuildOptions } from '../browser-build.mjs';
import { base64ToBytes, bytesToBase64 } from '../src/base64.ts';
import { holdsKey, jsonOf, KEY, MP3_ID3, PNG, smallWav, startVendor, tempDir, type FakeVendor } from './helpers.ts';

type Browser = typeof import('../src/browser.ts');

let vendor: FakeVendor;
let code: string;
let page: Browser;

before(async () => {
  vendor = await startVendor();
  const out = await build(browserBuildOptions());
  code = out.outputFiles[0]!.text;
  const file = join(tempDir('browser'), 'media-providers.mjs');
  writeFileSync(file, code);
  page = (await import(pathToFileURL(file).href)) as Browser;
});
after(async () => {
  await vendor.close();
});

test('the page build imports no Node module and loads no package at run time', () => {
  assert.doesNotMatch(code, /["']node:[a-z_/]+["']/);
  assert.doesNotMatch(code, /\brequire\(/);
  assert.ok(code.length < 400_000, `${code.length} bytes`);
});

test('base64 both ways without Buffer, as in a page', () => {
  const bytes = new Uint8Array(70_000).map((_, i) => (i * 7) % 256);
  const node = Buffer.from(bytes).toString('base64');
  const saved = globalThis.Buffer;
  try {
    // @ts-expect-error a page has none
    delete globalThis.Buffer;
    assert.equal(bytesToBase64(bytes), node);
    assert.deepEqual(base64ToBytes(node), bytes);
    assert.deepEqual(base64ToBytes('aGk'), new TextEncoder().encode('hi'), 'padding left out');
  } finally {
    globalThis.Buffer = saved;
  }
});

test('what a page cannot make is said: realtime speech, a program, a kind a vendor does not make', () => {
  assert.match(page.browserProblem({ provider: 'openai' }, 'speech')!, /realtime models.*cannot open with a key/);
  assert.equal(page.browserProblem({ provider: 'openai', baseUrl: 'https://speech.example.com/v1' }, 'speech'), null, 'a server that answers /audio/speech');
  assert.equal(page.browserProblem({ provider: 'openai' }, 'image'), null);
  assert.equal(page.browserProblem({ provider: 'openai' }, 'transcript'), null);
  assert.equal(page.browserProblem({ provider: 'elevenlabs' }, 'speech'), null);
  assert.equal(page.browserProblem({ provider: 'elevenlabs' }, 'transcript'), null);
  assert.equal(page.browserProblem({ provider: 'gemini' }, 'image'), null);
  assert.match(page.browserProblem({ provider: 'gemini' }, 'speech')!, /does not make speech/);
  assert.match(page.browserProblem({ provider: 'speech-sdk', speech: { model: 'cartesia/sonic-2' } }, 'speech')!, /program on a computer/);
  assert.match(page.browserProblem({ provider: 'nope' } as never, 'image')!, /not a provider/);
  // Music and sound effects are plain requests a page makes as well.
  assert.equal(page.browserProblem({ provider: 'elevenlabs' }, 'music'), null);
  assert.equal(page.browserProblem({ provider: 'elevenlabs' }, 'sfx'), null);
  assert.equal(page.browserProblem({ provider: 'gemini' }, 'music'), null);
  assert.match(page.browserProblem({ provider: 'openai' }, 'music')!, /does not make music/);
  assert.match(page.browserProblem({ provider: 'gemini' }, 'sfx')!, /does not make sfx/);
  // Video never: a clip takes minutes, and a tab closed meanwhile would lose it.
  for (const provider of ['gemini', 'ark', 'openai']) assert.match(page.browserProblem({ provider }, 'video')!, /Video is not made on a site: a clip takes minutes/);
});

test('music and sound effects made in the page: one request a clip, the bytes back with their type, the key only to the vendor', async () => {
  vendor.answer(() => ({ headers: { 'content-type': 'audio/mpeg' }, body: MP3_ID3 }));
  const progress: unknown[] = [];
  const music = await page.makeInBrowser({
    config: { provider: 'elevenlabs', baseUrl: vendor.url },
    key: KEY,
    request: { kind: 'music', prompt: 'calm piano', seconds: 8, instrumental: true, count: 2 },
    onProgress: (p) => progress.push(p),
  });
  assert.deepEqual(music.files.map((f) => [f.n, f.mime, f.bytes.length]), [[1, 'audio/mpeg', MP3_ID3.length], [2, 'audio/mpeg', MP3_ID3.length]]);
  assert.equal(music.model, 'music_v2_5');
  assert.equal(vendor.seen.length, 2);
  assert.equal(vendor.seen[0]!.url, '/v1/music?output_format=mp3_44100_128');
  assert.equal(vendor.seen[0]!.headers['xi-api-key'], KEY);
  assert.deepEqual(jsonOf(vendor.seen[0]!), { prompt: 'calm piano', model_id: 'music_v2_5', music_length_ms: 8000, force_instrumental: true });
  assert.ok(progress.length >= 2, 'a line after each clip');

  vendor.answer(() => ({ headers: { 'content-type': 'audio/mpeg' }, body: MP3_ID3 }));
  const sound = await page.makeInBrowser({ config: { provider: 'elevenlabs', baseUrl: vendor.url }, key: KEY, request: { kind: 'sfx', prompt: 'a soft click', seconds: 1, loop: true } });
  assert.deepEqual(sound.files.map((f) => [f.n, f.mime]), [[1, 'audio/mpeg']]);
  assert.equal(vendor.seen[0]!.url, '/v1/sound-generation?output_format=mp3_44100_128');
  assert.deepEqual(jsonOf(vendor.seen[0]!), { text: 'a soft click', model_id: 'eleven_text_to_sound_v3', duration_seconds: 1, loop: true });

  const b64 = Buffer.from(MP3_ID3).toString('base64');
  vendor.answer(() => ({ body: { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/mpeg', data: b64 } }] }, finishReason: 'STOP' }] } }));
  const lyria = await page.makeInBrowser({ config: { provider: 'gemini', baseUrl: vendor.url }, key: KEY, request: { kind: 'music', prompt: 'a bright sting' } });
  assert.deepEqual(lyria.files.map((f) => [f.n, f.mime]), [[1, 'audio/mpeg']]);
  assert.equal(vendor.seen[0]!.url, '/v1beta/models/lyria-4:generateContent');
  assert.equal(vendor.seen[0]!.headers['x-goog-api-key'], KEY);
});

test('a video is refused before any request, whatever the source', async () => {
  vendor.answer(() => ({ body: {} }));
  await assert.rejects(page.makeInBrowser({ config: { provider: 'gemini', baseUrl: vendor.url }, key: KEY, request: { kind: 'video', prompt: 'a boat' } }), (error: { code: string; message: string }) => {
    assert.equal(error.code, 'unsupported');
    assert.match(error.message, /Video is not made on a site/);
    return true;
  });
  assert.equal(vendor.seen.length, 0);
});

test('pictures made in the page come back as bytes with their type; the vendor got the key', async () => {
  const b64 = Buffer.from(PNG).toString('base64');
  vendor.answer(() => ({ body: { created: 1, data: [{ b64_json: b64 }] } }));
  const progress: unknown[] = [];
  const made = await page.makeInBrowser({
    config: { provider: 'openai', baseUrl: `${vendor.url}/v1` },
    key: KEY,
    request: { kind: 'image', prompt: 'a red fox in snow' },
    onProgress: (p) => progress.push(p),
  });
  assert.equal(made.files.length, 1);
  assert.equal(made.files[0]!.mime, 'image/png');
  assert.deepEqual(made.files[0]!.bytes, PNG);
  assert.equal('path' in made.files[0]!, false);
  assert.equal(typeof made.model, 'string');
  assert.equal(vendor.seen[0]!.url, '/v1/images/generations');
  assert.equal(vendor.seen[0]!.headers.authorization, `Bearer ${KEY}`);
});

test('speech and a transcript from inputs handed over as bytes', async () => {
  const wav = smallWav();
  vendor.answer(() => ({ headers: { 'content-type': 'audio/wav' }, body: wav }));
  const speech = await page.makeInBrowser({
    config: { provider: 'openai', baseUrl: `${vendor.url}/v1`, speech: { model: 'gpt-4o-mini-tts' } },
    key: KEY,
    request: { kind: 'speech', lines: [{ text: 'One.' }, { text: 'Two.' }] },
  });
  assert.deepEqual(speech.files.map((f) => [f.n, f.mime, f.bytes.length]), [[1, 'audio/wav', wav.length], [2, 'audio/wav', wav.length]]);

  vendor.answer(() => ({ body: { text: 'Hello there.', language: 'en', segments: [{ start: 0, end: 0.1, text: 'Hello there.' }] } }));
  const heard = await page.makeInBrowser({
    config: { provider: 'openai', baseUrl: `${vendor.url}/v1`, transcript: { model: 'whisper-1' } },
    key: KEY,
    request: { kind: 'transcript', audio: 'audio' },
    inputs: [{ name: 'audio', mime: 'audio/wav', bytes: wav }],
  });
  assert.equal(heard.text, 'Hello there.');
  assert.deepEqual(heard.files, []);
  assert.equal(vendor.seen[0]!.url, '/v1/audio/transcriptions');
  assert.ok(vendor.seen[0]!.body.length > wav.length, 'the recording was sent');
});

test('a failure keeps its code and never the key; a page refuses what it cannot make before any request', async () => {
  vendor.answer(() => ({ status: 401, body: { error: { message: `Incorrect API key provided: ${KEY}` } } }));
  await assert.rejects(
    page.makeInBrowser({ config: { provider: 'openai', baseUrl: `${vendor.url}/v1` }, key: KEY, request: { kind: 'image', prompt: 'x' } }),
    (error: { code: string; message: string }) => {
      assert.equal(error.code, 'session_expired', 'a refused key');
      assert.equal(holdsKey(error.message), false, error.message);
      return true;
    },
  );
  vendor.answer(() => ({ body: {} }));
  await assert.rejects(page.makeInBrowser({ config: { provider: 'openai' }, key: KEY, request: { kind: 'speech', lines: [{ text: 'Hi.' }] } }), { code: 'unsupported' });
  assert.equal(vendor.seen.length, 0);
});

test('stopping music between clips asks for no more', async () => {
  vendor.answer(() => new Promise((resolve) => setTimeout(() => resolve({ headers: { 'content-type': 'audio/mpeg' }, body: MP3_ID3 }), 150)));
  const stop = new AbortController();
  const call = page.makeInBrowser({ config: { provider: 'elevenlabs', baseUrl: vendor.url }, key: KEY, request: { kind: 'music', prompt: 'x', count: 4 }, signal: stop.signal });
  setTimeout(() => stop.abort(), 50);
  await assert.rejects(call, { code: 'cancelled' });
  await new Promise((done) => setTimeout(done, 400));
  assert.equal(vendor.seen.length, 1, 'the clips after the first were never asked for');
});

test('stopping a call rejects cancelled at once', async () => {
  vendor.answer(() => new Promise((resolve) => setTimeout(() => resolve({ body: { data: [] } }), 300)));
  const stop = new AbortController();
  const call = page.makeInBrowser({ config: { provider: 'openai', baseUrl: `${vendor.url}/v1` }, key: KEY, request: { kind: 'image', prompt: 'x' }, signal: stop.signal });
  stop.abort();
  await assert.rejects(call, { code: 'cancelled' });
});
