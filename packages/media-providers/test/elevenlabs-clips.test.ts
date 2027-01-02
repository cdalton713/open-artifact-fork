/**
 * ElevenLabs music and sound effects through the real command against a fake vendor: one request a clip, the lengths
 * kept within the vendor's ranges, a clip that fails set aside, a refusal about the plan said in the vendor's words.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { after, before, test } from 'node:test';
import { commandRequest, errorOf, holdsKey, jsonOf, KEY, MP3_FRAME, MP3_ID3, QUICK, resultOf, run, sleep, startVendor, type FakeVendor } from './helpers.ts';

let vendor: FakeVendor;
before(async () => {
  vendor = await startVendor();
});
after(async () => {
  await vendor.close();
});

const config = () => ({ provider: 'elevenlabs', baseUrl: vendor.url });
const mp3 = { headers: { 'content-type': 'audio/mpeg' }, body: MP3_FRAME };

test('music: three clips are three requests; the second fails and is set aside; the length is kept within 3 s to 10 min', async () => {
  let calls = 0;
  vendor.answer(() => (++calls === 2 ? { status: 500, body: { detail: { message: 'busy' } } } : calls === 3 ? { body: MP3_ID3 } : mp3));
  const request = commandRequest('music', { prompt: 'calm piano, slow build', seconds: 1.2, instrumental: true, count: 3 }, config(), { options: { seed: 7, waitSeconds: 9 } });
  const ran = await run(request);
  assert.equal(ran.code, 0, ran.stderr);
  const result = resultOf(ran);
  assert.equal(result.model, 'music_v2_5');
  assert.deepEqual(
    result.files.map((f: { path: string; mime: string; n: number }) => [basename(f.path), f.mime, f.n]),
    [
      ['music-1.mp3', 'audio/mpeg', 1],
      ['music-3.mp3', 'audio/mpeg', 3],
    ],
  );
  assert.deepEqual(new Uint8Array(readFileSync(result.files[1].path)), MP3_ID3);
  assert.deepEqual(result.failed, [{ n: 2, code: 'upstream_error', message: 'ElevenLabs: busy' }]);
  assert.equal(vendor.seen.length, 3);
  const seen = vendor.seen[0]!;
  assert.equal(seen.method, 'POST');
  assert.equal(seen.url, '/v1/music?output_format=mp3_44100_128');
  assert.equal(seen.headers['xi-api-key'], KEY);
  // The model is always named (the API's own default is a model being removed); waitSeconds is the package's own.
  assert.deepEqual(jsonOf(seen), { seed: 7, prompt: 'calm piano, slow build', model_id: 'music_v2_5', music_length_ms: 3000, force_instrumental: true });
  assert.deepEqual(
    ran.lines.filter((line) => 'progress' in line).map((line) => line.progress),
    [
      { done: 1, total: 3 },
      { done: 2, total: 3 },
      { done: 3, total: 3 },
    ],
  );
});

test('music: no length asked, none sent; the model from the settings; 10 minutes at most', async () => {
  vendor.answer(() => mp3);
  const ran = await run(commandRequest('music', { prompt: 'a sting' }, { ...config(), music: { model: 'music_v2' } }));
  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(resultOf(ran).model, 'music_v2');
  assert.deepEqual(jsonOf(vendor.seen[0]!), { prompt: 'a sting', model_id: 'music_v2' });
  const long = await run(commandRequest('music', { prompt: 'a score', seconds: 600 }, config()));
  assert.equal(long.code, 0, long.stderr);
  assert.equal(jsonOf(vendor.seen.at(-1)!).music_length_ms, 600000);
});

test('music: a refusal about the plan keeps the vendor\'s words and stops the other clips', async () => {
  vendor.answer(() => ({ status: 403, body: { detail: { status: 'payment_required', message: `The Music API is only available on paid plans. Key ${KEY}` } } }));
  const ran = await run(commandRequest('music', { prompt: 'p', count: 2 }, config()));
  assert.equal(ran.code, 1);
  assert.equal(errorOf(ran).code, 'session_expired');
  assert.match(errorOf(ran).message, /^ElevenLabs: The Music API is only available on paid plans\./);
  assert.equal(vendor.seen.length, 1, 'the same account fails every clip');
  assert.ok(!holdsKey(ran.stdout + ran.stderr));
  // The same refusal as 402 Payment Required (how a free account's music call is answered): the person's to fix.
  vendor.answer(() => ({ status: 402, body: { detail: { status: 'payment_required', message: 'Music API is not available for free users. Please upgrade to a paid plan to use the API.' } } }));
  const free = errorOf(await run(commandRequest('music', { prompt: 'p' }, config())));
  assert.equal(free.code, 'session_expired');
  assert.match(free.message, /^ElevenLabs: Music API is not available for free users\./);
  // A key it refuses is still said in fixed words.
  vendor.answer(() => ({ status: 401, body: { detail: { status: 'invalid_api_key', message: 'Invalid API key' } } }));
  assert.match(errorOf(await run(commandRequest('music', { prompt: 'p' }, config()))).message, /refused the key/);
});

test('music: a slow clip sends a progress line every heartbeat while it is made', async () => {
  vendor.answer(async () => {
    await sleep(400);
    return mp3;
  });
  const ran = await run(commandRequest('music', { prompt: 'p' }, config()), QUICK);
  assert.equal(ran.code, 0, ran.stderr);
  const beats = ran.lines.filter((line) => 'progress' in line && typeof (line.progress as { note?: string }).note === 'string');
  assert.ok(beats.length >= 3, JSON.stringify(ran.lines));
  assert.match((beats[0]!.progress as { note: string }).note, /^music 1 of 1: waiting for ElevenLabs/);
  assert.deepEqual({ ...(beats[0]!.progress as object), note: undefined }, { done: 0, total: 1, note: undefined });
});

test('sfx: the length is kept within 0.5 to 30 s; a loop is asked for; two sounds are two requests', async () => {
  vendor.answer(() => mp3);
  const ran = await run(commandRequest('sfx', { prompt: 'a soft paper whoosh', seconds: 0.2, loop: true, count: 2 }, config()));
  assert.equal(ran.code, 0, ran.stderr);
  const result = resultOf(ran);
  assert.equal(result.model, 'eleven_text_to_sound_v3');
  assert.deepEqual(
    result.files.map((f: { path: string; n: number }) => [basename(f.path), f.n]),
    [
      ['sfx-1.mp3', 1],
      ['sfx-2.mp3', 2],
    ],
  );
  assert.equal(vendor.seen.length, 2);
  assert.equal(vendor.seen[0]!.url, '/v1/sound-generation?output_format=mp3_44100_128');
  assert.equal(vendor.seen[0]!.headers['xi-api-key'], KEY);
  assert.deepEqual(jsonOf(vendor.seen[0]!), { text: 'a soft paper whoosh', model_id: 'eleven_text_to_sound_v3', duration_seconds: 0.5, loop: true });
});

test('sfx: no length asked, none sent (the model chooses); a length is sent as asked', async () => {
  vendor.answer(() => mp3);
  await run(commandRequest('sfx', { prompt: 'rain' }, config()));
  assert.deepEqual(jsonOf(vendor.seen[0]!), { text: 'rain', model_id: 'eleven_text_to_sound_v3' });
  await run(commandRequest('sfx', { prompt: 'rain', seconds: 12.345 }, config()));
  assert.equal(jsonOf(vendor.seen.at(-1)!).duration_seconds, 12.35);
});

test('sfx: every sound failing answers the first one\'s error', async () => {
  vendor.answer(() => ({ status: 429, body: { detail: { message: 'Too many concurrent requests' } } }));
  const ran = await run(commandRequest('sfx', { prompt: 'p', count: 2 }, config()));
  assert.equal(ran.code, 1);
  assert.deepEqual(errorOf(ran), { code: 'rate_limited', message: 'ElevenLabs: Too many concurrent requests' });
  assert.equal(vendor.seen.length, 2);
});
