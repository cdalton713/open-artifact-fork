/** Google Gemini's image models through the real command against a fake vendor: one picture a request, references inline. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { after, before, test } from 'node:test';
import { commandRequest, errorOf, inputFile, jsonOf, KEY, PNG, resultOf, run, startVendor, type FakeVendor } from './helpers.ts';

let vendor: FakeVendor;
before(async () => {
  vendor = await startVendor();
});
after(async () => {
  await vendor.close();
});

const config = () => ({ provider: 'gemini', baseUrl: vendor.url });
const picture = { candidates: [{ content: { parts: [{ text: 'Here it is.' }, { inlineData: { mimeType: 'image/png', data: Buffer.from(PNG).toString('base64') } }] }, finishReason: 'STOP' }] };

test('image: two pictures are two requests; the reference goes inline; the aspect ratio is asked for', async () => {
  vendor.answer(() => ({ body: picture }));
  const reference = inputFile('sketch.png', PNG);
  const ran = await run(
    commandRequest('image', { prompt: 'a lighthouse at dusk', aspect: '16:9', count: 2, references: ['reference-1'] }, config(), {
      inputs: [{ name: 'reference-1', path: reference, mime: 'image/png' }],
    }),
  );
  assert.equal(ran.code, 0, ran.stderr);
  assert.deepEqual(ran.lines.slice(0, 2), [{ progress: { done: 1, total: 2 } }, { progress: { done: 2, total: 2 } }]);
  const result = resultOf(ran);
  assert.equal(result.model, 'gemini-nano-banana-3');
  assert.deepEqual(
    result.files.map((f: { path: string; mime: string }) => [basename(f.path), f.mime]),
    [
      ['image-1.png', 'image/png'],
      ['image-2.png', 'image/png'],
    ],
  );
  assert.deepEqual(new Uint8Array(readFileSync(result.files[1].path)), PNG);
  assert.equal(vendor.seen.length, 2);
  const seen = vendor.seen[0]!;
  assert.equal(seen.url, '/v1beta/models/gemini-nano-banana-3:generateContent');
  assert.equal(seen.headers['x-goog-api-key'], KEY);
  assert.deepEqual(jsonOf(seen), {
    contents: [{ role: 'user', parts: [{ text: 'a lighthouse at dusk' }, { inline_data: { mime_type: 'image/png', data: Buffer.from(PNG).toString('base64') } }] }],
    generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '16:9' } },
  });
});

test('image: a size is sent as the nearest aspect ratio; the quality picks the model', async () => {
  vendor.answer(() => ({ body: picture }));
  const ran = await run(commandRequest('image', { prompt: 'p', size: { w: 1000, h: 1250 }, quality: 'high' }, { ...config(), image: { models: { high: 'gemini-3-pro-image' } } }));
  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(resultOf(ran).model, 'gemini-3-pro-image');
  assert.equal(vendor.seen[0]!.url, '/v1beta/models/gemini-3-pro-image:generateContent');
  assert.deepEqual((jsonOf(vendor.seen[0]!).generationConfig as { imageConfig: unknown }).imageConfig, { aspectRatio: '4:5' });
});

test('image: a prompt the model declines answers refused', async () => {
  vendor.answer(() => ({ body: { candidates: [{ finishReason: 'IMAGE_SAFETY', content: { parts: [] } }] } }));
  const ran = await run(commandRequest('image', { prompt: 'p' }, config()));
  assert.equal(ran.code, 1);
  assert.equal(errorOf(ran).code, 'refused');
});

test('image: a transparent background is unsupported, and nothing is sent', async () => {
  vendor.answer(() => ({ body: picture }));
  const ran = await run(commandRequest('image', { prompt: 'p', background: 'transparent' }, config()));
  assert.equal(ran.code, 1);
  assert.equal(errorOf(ran).code, 'unsupported');
  assert.equal(vendor.seen.length, 0);
});

test('a bad key, which Gemini answers with 400, is a refused key', async () => {
  vendor.answer(() => ({ status: 400, body: { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } } }));
  const ran = await run(commandRequest('image', { prompt: 'p' }, config()));
  assert.equal(errorOf(ran).code, 'session_expired');
  assert.match(errorOf(ran).message, /refused the key/);
});
