/**
 * OpenAI's API through the real command against a fake vendor (a server copying it, so speech goes to
 * `/audio/speech`): speech a file a line, Whisper's segments and words, gpt-transcribe's text alone, pictures made and
 * changed from a reference. The Realtime API's speech is in openai-realtime.test.ts.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { after, before, test } from 'node:test';
import { describeSource } from '../src/index.ts';
import { commandRequest, formOf, inputFile, jsonOf, KEY, PNG, resultOf, run, smallWav, startVendor, type FakeVendor } from './helpers.ts';

let vendor: FakeVendor;
before(async () => {
  vendor = await startVendor();
});
after(async () => {
  await vendor.close();
});

const config = () => ({ provider: 'openai', baseUrl: `${vendor.url}/v1` });

test('speech: two lines make two WAV files, a progress line after each; the vendor sees the key, the words and the voice', async () => {
  const wav = smallWav();
  vendor.answer(() => ({ headers: { 'content-type': 'audio/wav' }, body: wav }));
  const request = commandRequest(
    'speech',
    { lines: [{ text: 'The furnace is lit.' }, { text: 'It is 5 a.m.', say: 'It is five in the morning.' }], instructions: 'calm and clear' },
    { ...config(), speech: { voice: 'coral' } },
  );
  const ran = await run(request);
  assert.equal(ran.code, 0, ran.stderr);
  assert.deepEqual(ran.lines.slice(0, 2), [{ progress: { done: 1, total: 2 } }, { progress: { done: 2, total: 2 } }]);
  const result = resultOf(ran);
  assert.equal(result.model, 'gpt-4o-mini-tts');
  assert.equal(result.voice, 'coral');
  assert.equal(result.failed, undefined);
  assert.equal(result.files.length, 2);
  for (const [i, file] of result.files.entries()) {
    assert.equal(file.n, i + 1);
    assert.equal(file.mime, 'audio/wav');
    assert.equal(file.words, undefined);
    assert.equal(basename(file.path), `line-${i + 1}.wav`);
    assert.equal(dirname(file.path), request.outDir);
    assert.deepEqual(new Uint8Array(readFileSync(file.path)), wav);
  }
  assert.equal(vendor.seen.length, 2);
  for (const seen of vendor.seen) {
    assert.equal(seen.method, 'POST');
    assert.equal(seen.url, '/v1/audio/speech');
    assert.equal(seen.headers.authorization, `Bearer ${KEY}`);
  }
  assert.deepEqual(jsonOf(vendor.seen[0]!), { model: 'gpt-4o-mini-tts', input: 'The furnace is lit.', voice: 'coral', response_format: 'wav', instructions: 'calm and clear' });
  assert.equal(jsonOf(vendor.seen[1]!).input, 'It is five in the morning.', 'say is what the voice is sent');
});

test('speech: the request voice wins, mp3 asked for, tts-1 is sent no instructions, options go into the body', async () => {
  vendor.answer(() => ({ headers: { 'content-type': 'audio/mpeg' }, body: new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0, 0, 0, 0]) }));
  const ran = await run(
    commandRequest('speech', { lines: [{ text: 'Hello.' }], voice: 'onyx', format: 'mp3', instructions: 'slowly' }, { ...config(), speech: { model: 'tts-1', voice: 'coral' } }, { options: { speed: 1.25 } }),
  );
  assert.equal(ran.code, 0, ran.stderr);
  const result = resultOf(ran);
  assert.equal(result.voice, 'onyx');
  assert.equal(result.files[0].mime, 'audio/mpeg');
  assert.match(result.files[0].path, /line-1\.mp3$/);
  assert.deepEqual(jsonOf(vendor.seen[0]!), { speed: 1.25, model: 'tts-1', input: 'Hello.', voice: 'onyx', response_format: 'mp3' });
});

test('transcript: whisper-1 answers verbose JSON; segments carry their words when asked', async () => {
  vendor.answer(() => ({
    body: {
      text: 'Hello there. Ada wrote it.',
      language: 'english',
      duration: 3.2,
      segments: [
        { id: 0, start: 0, end: 1.5, text: ' Hello there.' },
        { id: 1, start: 1.6, end: 3.1, text: ' Ada wrote it.' },
      ],
      words: [
        { word: 'Hello', start: 0, end: 0.6 },
        { word: 'there', start: 0.7, end: 1.4 },
        { word: 'Ada', start: 1.6, end: 2.0 },
        { word: 'wrote', start: 2.1, end: 2.5 },
        { word: 'it', start: 2.6, end: 3.0 },
      ],
    },
  }));
  const audio = inputFile('talk.wav', smallWav());
  const ran = await run(
    commandRequest('transcript', { audio: 'audio', granularity: 'word', language: 'en-US', hints: ['Ada', 'Babbage'] }, config(), { inputs: [{ name: 'audio', path: audio, mime: 'audio/wav' }] }),
  );
  assert.equal(ran.code, 0, ran.stderr);
  const result = resultOf(ran);
  assert.equal(result.text, 'Hello there. Ada wrote it.');
  assert.equal(result.language, 'en-US');
  assert.equal(result.model, 'whisper-1');
  assert.deepEqual(result.segments, [
    { start: 0, end: 1.5, text: 'Hello there.', words: [{ text: 'Hello', start: 0, end: 0.6 }, { text: 'there', start: 0.7, end: 1.4 }] },
    { start: 1.6, end: 3.1, text: 'Ada wrote it.', words: [{ text: 'Ada', start: 1.6, end: 2 }, { text: 'wrote', start: 2.1, end: 2.5 }, { text: 'it', start: 2.6, end: 3 }] },
  ]);
  const seen = vendor.seen[0]!;
  assert.equal(seen.url, '/v1/audio/transcriptions');
  assert.equal(seen.headers.authorization, `Bearer ${KEY}`);
  const form = await formOf(seen);
  const file = form.get('file') as File;
  assert.equal(file.name, 'talk.wav');
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), new Uint8Array(readFileSync(audio)));
  assert.equal(form.get('model'), 'whisper-1');
  assert.equal(form.get('language'), 'en');
  assert.equal(form.get('prompt'), 'Ada, Babbage');
  assert.equal(form.get('response_format'), 'verbose_json');
  assert.deepEqual(form.getAll('timestamp_granularities[]'), ['segment', 'word']);
});

test('transcript: whisper-1 without words asks for segments only; the language comes back as a tag', async () => {
  vendor.answer(() => ({ body: { text: 'Bonjour.', language: 'french', segments: [{ start: 0, end: 1, text: ' Bonjour.' }] } }));
  // An upload's file has no extension: it is sent under one from its type (the vendor goes by it).
  const audio = inputFile('9f86d081884c7d65', new Uint8Array([1, 2, 3]));
  const ran = await run(commandRequest('transcript', { audio: 'audio' }, config(), { inputs: [{ name: 'audio', path: audio, mime: 'audio/mpeg' }] }));
  const result = resultOf(ran);
  assert.equal(result.language, 'fr');
  assert.deepEqual(result.segments, [{ start: 0, end: 1, text: 'Bonjour.' }]);
  const form = await formOf(vendor.seen[0]!);
  assert.deepEqual(form.getAll('timestamp_granularities[]'), ['segment']);
  assert.equal((form.get('file') as File).name, '9f86d081884c7d65.mp3');
});

test('transcript: gpt-transcribe answers text alone, and the languages it heard; no segments are made up', async () => {
  vendor.answer(() => ({ body: { text: 'Juste les mots.', languages: [{ code: 'fr' }] } }));
  const audio = inputFile('b.wav', smallWav());
  const ran = await run(commandRequest('transcript', { audio: 'audio', granularity: 'word' }, { ...config(), transcript: { model: 'gpt-transcribe' } }, { inputs: [{ name: 'audio', path: audio, mime: 'audio/wav' }] }));
  assert.equal(ran.code, 0, ran.stderr);
  assert.deepEqual(resultOf(ran), { text: 'Juste les mots.', language: 'fr', segments: [], model: 'gpt-transcribe' });
  const form = await formOf(vendor.seen[0]!);
  assert.equal(form.get('response_format'), 'json');
  assert.deepEqual(form.getAll('timestamp_granularities[]'), []);
});

test('image: pictures from a prompt, base64 answers written as PNG files; quality picks the model and its word', async () => {
  const b64 = Buffer.from(PNG).toString('base64');
  vendor.answer(() => ({ body: { created: 1, data: [{ b64_json: b64 }, { b64_json: b64 }] } }));
  const request = commandRequest(
    'image',
    { prompt: 'a red fox in snow', aspect: '16:9', quality: 'draft', background: 'transparent', count: 2 },
    { ...config(), image: { model: 'gpt-image-2.6-sunburst', models: { draft: 'gpt-image-2.6-flare' } } },
  );
  const ran = await run(request);
  assert.equal(ran.code, 0, ran.stderr);
  const result = resultOf(ran);
  assert.equal(result.model, 'gpt-image-2.6-flare');
  assert.equal(result.files.length, 2);
  for (const [i, file] of result.files.entries()) {
    assert.equal(file.mime, 'image/png');
    assert.equal(basename(file.path), `image-${i + 1}.png`);
    assert.equal(dirname(file.path), request.outDir);
    assert.deepEqual(new Uint8Array(readFileSync(file.path)), PNG);
  }
  assert.equal(vendor.seen.length, 1);
  assert.equal(vendor.seen[0]!.url, '/v1/images/generations');
  assert.deepEqual(jsonOf(vendor.seen[0]!), {
    model: 'gpt-image-2.6-flare',
    prompt: 'a red fox in snow',
    size: '1536x864',
    quality: 'low',
    output_format: 'png',
    background: 'transparent',
    n: 2,
  });
});

test('image: Seedream 5 advertises both wide aspects and sends matching dimensions to the compatible API', async () => {
  vendor.answer(() => ({ body: { data: [{ b64_json: Buffer.from(PNG).toString('base64') }] } }));
  for (const [model, aspect, size] of [
    ['doubao-seedream-5-0-flash-260915', '16:9', '1536x864'],
    ['doubao-seedream-5-0-pro-260628', '9:16', '864x1536'],
    ['doubao-seedream-5-5-261028', '1:1', '1024x1024'],
  ] as const) {
    const source = { ...config(), image: { model } };
    const { image } = await describeSource(source, {});
    assert.ok(image?.aspects?.includes('16:9') && image.aspects.includes('9:16'), model);
    const ran = await run(commandRequest('image', { prompt: 'a lighthouse', aspect }, source));
    assert.equal(ran.code, 0, ran.stderr);
    assert.equal(jsonOf(vendor.seen.at(-1)!).size, size);
  }
  const other = await describeSource({ ...config(), image: { model: 'custom-image' } }, {});
  assert.deepEqual(other.image?.aspects, ['1:1', '3:2', '2:3']);
});

test('image: a reference picture goes to the edits endpoint as a file; a picture answered as a link is downloaded', async () => {
  vendor.answer((seen) => {
    if (seen.url === '/files/made.png') return { headers: { 'content-type': 'image/png' }, body: PNG };
    return { body: { data: [{ url: `${vendor.url}/files/made.png`, revised_prompt: 'a fox, but blue' }] } };
  });
  const reference = inputFile('fox.png', PNG);
  const ran = await run(
    commandRequest('image', { prompt: 'make the fox blue', references: ['reference-1'], aspect: '9:16', quality: 'high' }, config(), {
      inputs: [{ name: 'reference-1', path: reference, mime: 'image/png' }],
    }),
  );
  assert.equal(ran.code, 0, ran.stderr);
  const result = resultOf(ran);
  assert.equal(result.model, 'gpt-image-2.6-flare');
  assert.equal(result.revisedPrompt, 'a fox, but blue');
  assert.equal(result.files.length, 1);
  assert.ok(existsSync(result.files[0].path));
  assert.equal(vendor.seen.length, 2);
  const edit = vendor.seen[0]!;
  assert.equal(edit.url, '/v1/images/edits');
  assert.equal(edit.headers.authorization, `Bearer ${KEY}`);
  const form = await formOf(edit);
  assert.equal(form.get('model'), 'gpt-image-2.6-flare');
  assert.equal(form.get('prompt'), 'make the fox blue');
  assert.equal(form.get('size'), '864x1536');
  assert.equal(form.get('quality'), 'high');
  assert.equal(form.get('n'), '1');
  const images = form.getAll('image[]') as File[];
  assert.equal(images.length, 1);
  assert.equal(images[0]!.name, 'fox.png');
  assert.deepEqual(new Uint8Array(await images[0]!.arrayBuffer()), PNG);
  // The download carries no key.
  assert.equal(vendor.seen[1]!.url, '/files/made.png');
  assert.equal(vendor.seen[1]!.headers.authorization, undefined);
});
