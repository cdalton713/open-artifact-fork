/**
 * ElevenLabs through the real command against a fake vendor: speech with word times from its character alignment, raw
 * PCM wrapped in a WAV, MP3 as it comes, and Scribe's words made into segments.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { ELEVENLABS_DEFAULT_VOICE } from '../src/index.ts';
import { commandRequest, formOf, inputFile, jsonOf, KEY, resultOf, run, smallWav, startVendor, type FakeVendor } from './helpers.ts';

let vendor: FakeVendor;
before(async () => {
  vendor = await startVendor();
});
after(async () => {
  await vendor.close();
});

const config = () => ({ provider: 'elevenlabs', baseUrl: vendor.url });

/** An alignment of `text`, each character 0.1 s long. */
function alignment(text: string): { characters: string[]; character_start_times_seconds: number[]; character_end_times_seconds: number[] } {
  const characters = [...text];
  return {
    characters,
    character_start_times_seconds: characters.map((_, i) => i / 10),
    character_end_times_seconds: characters.map((_, i) => (i + 1) / 10),
  };
}

test('speech: raw PCM comes back wrapped in a WAV; word times come from the character alignment', async () => {
  const pcm = new Uint8Array(4800).map((_, i) => i % 256);
  vendor.answer((seen) => {
    const { text } = jsonOf(seen) as { text: string };
    return { body: { audio_base64: Buffer.from(pcm).toString('base64'), alignment: alignment(text), normalized_alignment: alignment(text) } };
  });
  const ran = await run(commandRequest('speech', { lines: [{ text: 'Hi there, Ada.' }, { text: 'Bye.' }], voice: 'voice-123', timestamps: 'prefer', language: 'en' }, config()));
  assert.equal(ran.code, 0, ran.stderr);
  const result = resultOf(ran);
  assert.equal(result.model, 'eleven_multilingual_v2');
  assert.equal(result.voice, 'voice-123');
  assert.deepEqual(result.files[0].words, [
    { text: 'Hi', start: 0, end: 0.2 },
    { text: 'there,', start: 0.3, end: 0.9 },
    { text: 'Ada.', start: 1, end: 1.4 },
  ]);
  assert.deepEqual(result.files[1].words, [{ text: 'Bye.', start: 0, end: 0.4 }]);
  const wav = new Uint8Array(readFileSync(result.files[0].path));
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const ascii = (at: number, n: number) => String.fromCharCode(...wav.subarray(at, at + n));
  assert.equal(ascii(0, 4), 'RIFF');
  assert.equal(view.getUint32(4, true), 36 + pcm.length);
  assert.equal(ascii(8, 4), 'WAVE');
  assert.equal(ascii(12, 4), 'fmt ');
  assert.equal(view.getUint16(20, true), 1, 'PCM');
  assert.equal(view.getUint16(22, true), 1, 'mono');
  assert.equal(view.getUint32(24, true), 24000);
  assert.equal(view.getUint32(28, true), 48000, 'byte rate');
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(ascii(36, 4), 'data');
  assert.equal(view.getUint32(40, true), pcm.length);
  assert.deepEqual(wav.subarray(44), pcm);
  const seen = vendor.seen[0]!;
  assert.equal(seen.method, 'POST');
  assert.equal(seen.url, '/v1/text-to-speech/voice-123/with-timestamps?output_format=pcm_24000');
  assert.equal(seen.headers['xi-api-key'], KEY);
  assert.equal(seen.headers.authorization, undefined);
  // eleven_multilingual_v2 refuses a language code: none is sent.
  assert.deepEqual(jsonOf(seen), { text: 'Hi there, Ada.', model_id: 'eleven_multilingual_v2' });
});

test('speech: MP3 as it comes; the default voice; no words unless asked; a v2.5 model is sent the language', async () => {
  const mp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 1, 2, 3, 4]);
  vendor.answer((seen) => ({ body: { audio_base64: Buffer.from(mp3).toString('base64'), alignment: alignment((jsonOf(seen) as { text: string }).text) } }));
  const ran = await run(commandRequest('speech', { lines: [{ text: '你好。' }], format: 'mp3', language: 'zh-CN' }, { ...config(), speech: { model: 'eleven_flash_v2_5' } }));
  assert.equal(ran.code, 0, ran.stderr);
  const result = resultOf(ran);
  assert.equal(result.voice, ELEVENLABS_DEFAULT_VOICE);
  assert.equal(result.files[0].mime, 'audio/mpeg');
  assert.equal(result.files[0].words, undefined);
  assert.deepEqual(new Uint8Array(readFileSync(result.files[0].path)), mp3);
  assert.equal(vendor.seen[0]!.url, `/v1/text-to-speech/${ELEVENLABS_DEFAULT_VOICE}/with-timestamps?output_format=mp3_44100_128`);
  assert.deepEqual(jsonOf(vendor.seen[0]!), { text: '你好。', model_id: 'eleven_flash_v2_5', language_code: 'zh' });
});

test('speech: speech.sampleRate 44100 asks for 44.1 kHz PCM; characters of a script without spaces are words of their own', async () => {
  vendor.answer((seen) => ({ body: { audio_base64: Buffer.from(new Uint8Array(8)).toString('base64'), alignment: alignment((jsonOf(seen) as { text: string }).text) } }));
  const ran = await run(commandRequest('speech', { lines: [{ text: '你好，世界。' }], timestamps: 'require' }, { ...config(), speech: { sampleRate: 44100, voice: 'v' } }));
  assert.equal(ran.code, 0, ran.stderr);
  assert.match(vendor.seen[0]!.url, /output_format=pcm_44100$/);
  const result = resultOf(ran);
  assert.deepEqual(
    result.files[0].words.map((w: { text: string }) => w.text),
    ['你', '好，', '世', '界。'],
  );
  const wav = readFileSync(result.files[0].path);
  assert.equal(wav.readUInt32LE(24), 44100);
});

test('transcript: Scribe words become segments (a sentence end, or a second of silence), with their words when asked', async () => {
  const w = (text: string, start: number, end: number, type = 'word') => ({ text, start, end, type });
  vendor.answer(() => ({
    body: {
      language_code: 'eng',
      language_probability: 0.99,
      text: 'Hello world. Second part (laughs) after a pause',
      words: [
        w('Hello', 0, 0.4),
        w(' ', 0.4, 0.5, 'spacing'),
        w('world.', 0.5, 0.9),
        w(' ', 0.9, 1.0, 'spacing'),
        w('Second', 1.0, 1.4),
        w(' ', 1.4, 1.5, 'spacing'),
        w('part', 1.5, 1.8),
        w('(laughs)', 1.8, 2.0, 'audio_event'),
        w(' ', 2.0, 3.5, 'spacing'),
        w('after', 3.5, 3.8),
        w(' ', 3.8, 3.9, 'spacing'),
        w('a', 3.9, 4.0),
        w(' ', 4.0, 4.1, 'spacing'),
        w('pause', 4.1, 4.5),
      ],
    },
  }));
  const audio = inputFile('talk.mp3', smallWav());
  const ran = await run(commandRequest('transcript', { audio: 'audio', granularity: 'word', language: 'en' }, config(), { inputs: [{ name: 'audio', path: audio, mime: 'audio/mpeg' }] }));
  assert.equal(ran.code, 0, ran.stderr);
  const result = resultOf(ran);
  assert.equal(result.model, 'scribe_v3');
  assert.equal(result.language, 'en');
  assert.equal(result.text, 'Hello world. Second part (laughs) after a pause');
  assert.deepEqual(result.segments, [
    { start: 0, end: 0.9, text: 'Hello world.', words: [{ text: 'Hello', start: 0, end: 0.4 }, { text: 'world.', start: 0.5, end: 0.9 }] },
    { start: 1, end: 1.8, text: 'Second part', words: [{ text: 'Second', start: 1, end: 1.4 }, { text: 'part', start: 1.5, end: 1.8 }] },
    { start: 3.5, end: 4.5, text: 'after a pause', words: [{ text: 'after', start: 3.5, end: 3.8 }, { text: 'a', start: 3.9, end: 4 }, { text: 'pause', start: 4.1, end: 4.5 }] },
  ]);
  const seen = vendor.seen[0]!;
  assert.equal(seen.url, '/v1/speech-to-text');
  assert.equal(seen.headers['xi-api-key'], KEY);
  const form = await formOf(seen);
  assert.equal(form.get('model_id'), 'scribe_v3');
  assert.equal(form.get('language_code'), 'en');
  assert.equal(form.get('timestamps_granularity'), 'word');
  assert.equal((form.get('file') as File).name, 'talk.mp3');
});

test('transcript: segments without words by default; the language from the vendor\'s three-letter code', async () => {
  vendor.answer(() => ({ body: { language_code: 'fra', text: 'Oui.', words: [{ text: 'Oui.', start: 0.1, end: 0.5, type: 'word' }] } }));
  const audio = inputFile('oui.wav', smallWav());
  const ran = await run(commandRequest('transcript', { audio: 'audio' }, config(), { inputs: [{ name: 'audio', path: audio, mime: 'audio/wav' }] }));
  assert.deepEqual(resultOf(ran), { text: 'Oui.', language: 'fr', segments: [{ start: 0.1, end: 0.5, text: 'Oui.' }], model: 'scribe_v3' });
});
