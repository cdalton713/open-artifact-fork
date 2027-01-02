/**
 * Google Gemini's music (Lyria) and video clips (Gemini Omni Flash, the Interactions API) through the real command
 * against a fake vendor: the length and "instrumental" said in the prompt, the audio's type read from its bytes, a clip
 * answered at once or asked after, cancelled when the run is stopped.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { after, before, test } from 'node:test';
import {
  commandRequest,
  errorOf,
  holdsKey,
  inputFile,
  jsonOf,
  KEY,
  MP3_ID3,
  MP4,
  PNG,
  QUICK,
  resultOf,
  run,
  sleep,
  smallWav,
  start,
  startVendor,
  type FakeVendor,
} from './helpers.ts';

let vendor: FakeVendor;
let elsewhere: FakeVendor;
before(async () => {
  vendor = await startVendor();
  elsewhere = await startVendor();
});
after(async () => {
  await vendor.close();
  await elsewhere.close();
});

const config = () => ({ provider: 'gemini', baseUrl: vendor.url });
const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');
const audio = (bytes: Uint8Array) => ({ candidates: [{ content: { parts: [{ text: '[Verse] la la' }, { inlineData: { data: b64(bytes) } }] }, finishReason: 'STOP' }] });
const done = (content: object) => ({ id: 'int-1', status: 'completed', steps: [{ type: 'user_input' }, { type: 'model_output', content: [content] }] });
/** The music prompt of the last request. */
const lastPrompt = (): string => (jsonOf(vendor.seen.at(-1)!).contents as { parts: { text: string }[] }[])[0]!.parts[0]!.text;

test('music: two clips are two requests; MP3 and WAV are told from their bytes; lyrics are left out', async () => {
  let calls = 0;
  vendor.answer(() => ({ body: audio(++calls === 1 ? MP3_ID3 : smallWav()) }));
  const ran = await run(commandRequest('music', { prompt: 'warm lo-fi beat', seconds: 120, instrumental: true, count: 2 }, config()));
  assert.equal(ran.code, 0, ran.stderr);
  const result = resultOf(ran);
  assert.equal(result.model, 'lyria-4');
  assert.deepEqual(
    result.files.map((f: { path: string; mime: string; n: number }) => [basename(f.path), f.mime, f.n]),
    [
      ['music-1.mp3', 'audio/mpeg', 1],
      ['music-2.wav', 'audio/wav', 2],
    ],
  );
  assert.deepEqual(new Uint8Array(readFileSync(result.files[0].path)), MP3_ID3);
  assert.equal(vendor.seen.length, 2);
  const seen = vendor.seen[0]!;
  assert.equal(seen.url, '/v1beta/models/lyria-4:generateContent');
  assert.equal(seen.headers['x-goog-api-key'], KEY);
  assert.deepEqual(jsonOf(seen), { contents: [{ parts: [{ text: 'warm lo-fi beat About 120 seconds long. Instrumental only, no vocals.' }] }] });
});

test('music: the length is said within the model\'s range; a fixed-length model is told none', async () => {
  vendor.answer(() => ({ body: audio(MP3_ID3) }));
  await run(commandRequest('music', { prompt: 'a sting', seconds: 5 }, config()));
  assert.equal(lastPrompt(), 'a sting About 45 seconds long.');
  await run(commandRequest('music', { prompt: 'a sting', seconds: 500 }, { ...config(), music: { model: 'lyria-3.5' } }));
  assert.equal(vendor.seen.at(-1)!.url, '/v1beta/models/lyria-3.5:generateContent');
  assert.equal(lastPrompt(), 'a sting About 180 seconds long.');
  await run(commandRequest('music', { prompt: 'a sting', seconds: 12 }, { ...config(), music: { model: 'lyria-3-clip-preview' } }));
  assert.equal(lastPrompt(), 'a sting');
});

test('music: a blocked prompt is refused; an answer without audio is upstream_error', async () => {
  vendor.answer(() => ({ body: { promptFeedback: { blockReason: 'SAFETY' }, candidates: [] } }));
  assert.equal(errorOf(await run(commandRequest('music', { prompt: 'p' }, config()))).code, 'refused');
  vendor.answer(() => ({ body: { candidates: [{ content: { parts: [{ text: 'only words' }] }, finishReason: 'STOP' }] } }));
  assert.equal(errorOf(await run(commandRequest('music', { prompt: 'p' }, config()))).code, 'upstream_error');
});

test('video: answered at once; the length, aspect and resolution are the nearest it makes; the quality picks the model', async () => {
  vendor.answer(() => ({ body: done({ type: 'video', mime_type: 'video/mp4', data: b64(MP4) }) }));
  const ran = await run(
    commandRequest('video', { prompt: 'slow push in on a paper boat', seconds: 20.4, size: { w: 1080, h: 1920 }, quality: 'high', audio: false }, { ...config(), video: { models: { high: 'gemini-omni-9-flash' } } }),
  );
  assert.equal(ran.code, 0, ran.stderr);
  const result = resultOf(ran);
  assert.equal(result.model, 'gemini-omni-9-flash');
  assert.deepEqual(
    result.files.map((f: { path: string; mime: string }) => [basename(f.path), f.mime]),
    [['video-1.mp4', 'video/mp4']],
  );
  assert.deepEqual(new Uint8Array(readFileSync(result.files[0].path)), MP4);
  assert.equal(vendor.seen.length, 1);
  const seen = vendor.seen[0]!;
  assert.equal(seen.method, 'POST');
  assert.equal(seen.url, '/v1beta/interactions');
  assert.equal(seen.headers['x-goog-api-key'], KEY);
  assert.equal(seen.headers['api-revision'], '2026-05-20');
  // A silent clip is only a wish: it always makes a sound track.
  assert.deepEqual(jsonOf(seen), {
    model: 'gemini-omni-9-flash',
    input: 'slow push in on a paper boat',
    response_format: { type: 'video', duration: '15s', aspect_ratio: '9:16', resolution: '1080p' },
  });
});

test('video: a reference picture goes inline; draft is the lowest resolution; no aspect asked, none sent', async () => {
  vendor.answer(() => ({ body: done({ type: 'video', data: b64(MP4) }) }));
  const picture = inputFile('hero.png', PNG);
  const ran = await run(
    commandRequest('video', { prompt: 'the hero waves', seconds: 2, quality: 'draft', references: ['reference-1'] }, config(), { inputs: [{ name: 'reference-1', path: picture, mime: 'image/png' }] }),
  );
  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(resultOf(ran).model, 'gemini-omni-1.2-flash');
  assert.deepEqual(jsonOf(vendor.seen[0]!), {
    model: 'gemini-omni-1.2-flash',
    input: [
      { type: 'text', text: 'the hero waves' },
      { type: 'image', data: b64(PNG), mime_type: 'image/png' },
    ],
    response_format: { type: 'video', duration: '3s', resolution: '360p' },
  });
});

test('video: a first frame is unsupported, and nothing is sent', async () => {
  vendor.answer(() => ({ body: done({ type: 'video', data: b64(MP4) }) }));
  const picture = inputFile('first.png', PNG);
  const ran = await run(commandRequest('video', { prompt: 'p', firstFrame: 'first-frame' }, config(), { inputs: [{ name: 'first-frame', path: picture, mime: 'image/png' }] }));
  assert.equal(ran.code, 1);
  assert.equal(errorOf(ran).code, 'unsupported');
  assert.equal(vendor.seen.length, 0);
});

test('video: an answer still in progress is asked after until it is done; a file it keeps is fetched with the key', async () => {
  let looks = 0;
  vendor.answer((seen) => {
    if (seen.method === 'POST') return { body: { id: 'int/7', status: 'in_progress' } };
    if (seen.url.startsWith('/v1beta/interactions/')) return { body: ++looks < 3 ? { id: 'int/7', status: 'in_progress' } : done({ type: 'video', uri: `${vendor.url}/v1beta/files/clip-7:download` }) };
    if (seen.url === '/v1beta/files/clip-7:download') return { headers: { 'content-type': 'video/mp4' }, body: MP4 };
    return { status: 404 };
  });
  const ran = await run(commandRequest('video', { prompt: 'p', aspect: '16:9' }, config()), QUICK);
  assert.equal(ran.code, 0, ran.stderr);
  assert.deepEqual(new Uint8Array(readFileSync(resultOf(ran).files[0].path)), MP4);
  assert.deepEqual(
    vendor.seen.map((s) => `${s.method} ${s.url}`),
    ['POST /v1beta/interactions', 'GET /v1beta/interactions/int%2F7', 'GET /v1beta/interactions/int%2F7', 'GET /v1beta/interactions/int%2F7', 'GET /v1beta/files/clip-7:download'],
  );
  assert.equal(vendor.seen[4]!.headers['x-goog-api-key'], KEY);
  assert.deepEqual(vendor.seen.map((s) => s.headers['api-revision']), ['2026-05-20', '2026-05-20', '2026-05-20', '2026-05-20', undefined]);
  assert.equal((jsonOf(vendor.seen[0]!).response_format as { aspect_ratio: string }).aspect_ratio, '16:9');
  const notes = ran.lines.filter((line) => 'progress' in line).map((line) => (line.progress as { note?: string }).note);
  assert.ok(notes.includes('in_progress'), JSON.stringify(notes));
});

test('video: a link to another host is downloaded without the key', async () => {
  elsewhere.answer(() => ({ headers: { 'content-type': 'video/mp4' }, body: MP4 }));
  vendor.answer(() => ({ body: done({ type: 'video', uri: `${elsewhere.url}/clip.mp4` }) }));
  const ran = await run(commandRequest('video', { prompt: 'p' }, config()));
  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(elsewhere.seen.length, 1);
  assert.equal(elsewhere.seen[0]!.headers['x-goog-api-key'], undefined);
  assert.equal(elsewhere.seen[0]!.headers['api-revision'], undefined);
  assert.ok(!holdsKey(JSON.stringify(elsewhere.seen[0]!.headers)));
});

test('video: a failed interaction keeps its words; a safety error is refused', async () => {
  vendor.answer(() => ({ body: { id: 'int-2', status: 'failed', errors: [{ code: 'SAFETY', message: `The prompt was blocked. ${KEY}` }] } }));
  const ran = await run(commandRequest('video', { prompt: 'p' }, config()));
  assert.equal(ran.code, 1);
  assert.equal(errorOf(ran).code, 'refused');
  assert.match(errorOf(ran).message, /^Google Gemini: The prompt was blocked\./);
  assert.ok(!holdsKey(ran.stdout + ran.stderr));
  vendor.answer(() => ({ body: { id: 'int-3', status: 'incomplete', errors: [{ message: 'Ran out of time.' }] } }));
  assert.deepEqual(errorOf(await run(commandRequest('video', { prompt: 'p' }, config()))), { code: 'upstream_error', message: 'Google Gemini: Ran out of time.' });
});

test('video: a slow answer sends a progress line every heartbeat while the request is open', async () => {
  vendor.answer(async () => {
    await sleep(500);
    return { body: done({ type: 'video', data: b64(MP4) }) };
  });
  const ran = await run(commandRequest('video', { prompt: 'p' }, config()), QUICK);
  assert.equal(ran.code, 0, ran.stderr);
  const beats = ran.lines.filter((line) => 'progress' in line).map((line) => line.progress as { done: number; total?: number; note: string });
  assert.ok(beats.length >= 4, JSON.stringify(beats));
  for (const beat of beats) {
    assert.equal(beat.note, 'waiting for Google Gemini (gemini-omni-1.2-flash)');
    assert.equal(beat.total, undefined);
    assert.equal(typeof beat.done, 'number');
  }
});

test('video: a stopped run cancels the interaction it waits for and answers cancelled', { skip: process.platform === 'win32' ? 'Windows ends a process without a SIGTERM it can handle' : false }, async () => {
  vendor.answer((seen) => (seen.method === 'POST' && seen.url === '/v1beta/interactions' ? { body: { id: 'int-9', status: 'in_progress' } } : seen.method === 'POST' ? { body: {} } : { body: { id: 'int-9', status: 'in_progress' } }));
  let started!: () => void;
  const polling = new Promise<void>((done) => (started = done));
  const job = start(commandRequest('video', { prompt: 'p' }, config()), QUICK, (line) => {
    if ((line.progress as { note?: string } | undefined)?.note === 'in_progress') started();
  });
  await polling;
  const at = Date.now();
  job.child.kill('SIGTERM');
  const ran = await job.done;
  assert.ok(Date.now() - at < 1900, 'it ends before the daemon would kill it');
  assert.equal(ran.code, 1);
  assert.equal(errorOf(ran).code, 'cancelled');
  const cancel = vendor.seen.find((s) => s.method === 'POST' && s.url === '/v1beta/interactions/int-9/cancel');
  assert.equal(cancel?.headers['x-goog-api-key'], KEY);
  assert.equal(cancel?.headers['api-revision'], '2026-05-20');
});
