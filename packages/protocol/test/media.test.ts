/**
 * The media contract: what an agent may ask (`mediaRequestProblem`, held to the limits of one call), what a source must
 * be able to do for it (`mediaUnsupported`: a requirement refuses, a preference does not), a `models.json` `media`
 * entry's checks and reading, the options a source is handed, and the measures the daemon takes itself (seconds of WAV
 * and MP3, the size of PNG, GIF, JPEG and WebP pictures).
 */

import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { test } from 'node:test';
import {
  audioSeconds,
  imageSize,
  isMediaErrorCode,
  MEDIA_ERROR_CODES,
  MEDIA_MAX_LINES,
  MEDIA_MAX_SPEECH_CHARS,
  mediaConfigOf,
  mediaContentType,
  mediaExtension,
  mediaLimitsOf,
  mediaMetadata,
  mediaProvenanceOf,
  mediaRequestProblem,
  mediaSettingsOf,
  mediaSourceProblem,
  mediaUnsupported,
  mp3Seconds,
  SAMPLE_ERROR_CODES,
  splitOptions,
  wavSeconds,
  type MediaRequest,
  type MediaSourceDescription,
} from '../src/index.ts';

test('image provenance keeps dated Seedream model ids and still removes key-like values', () => {
  const model = 'doubao-seedream-5-0-flash-260915';
  const key = 'sk-test-QWERTYUIOPASDFGHJKL0987';
  const read = (id: string) => {
    const input = { kind: 'image', source: 'Ark', model: id, request: { prompt: 'A lighthouse ' + key } };
    const saved = mediaProvenanceOf(input, 'agent', '2026-12-01T00:00:00Z');
    assert.ok(!('problem' in saved));
    assert.equal(saved.request.prompt, 'A lighthouse [removed]');
    return saved.model;
  };
  assert.equal(read(model), model);
  assert.equal(read(key), '[removed]');
  assert.equal(read(model + '-private'), '[removed]');
  assert.equal(read('doubao-seedream-5-0-flash-abcdef'), '[removed]');
});

test('error codes: sample\'s, and no_source and unsupported', () => {
  for (const code of SAMPLE_ERROR_CODES) assert.ok(MEDIA_ERROR_CODES.includes(code));
  assert.ok(isMediaErrorCode('no_source'));
  assert.ok(isMediaErrorCode('unsupported'));
  assert.ok(!isMediaErrorCode('timeout'));
});

test('a request: the kind and its fields, within one call\'s limits', () => {
  assert.equal(mediaRequestProblem({ kind: 'speech', lines: [{ text: 'Hello.' }] }), null);
  assert.match(mediaRequestProblem({ kind: 'hologram' }) ?? '', /kind/);
  assert.match(mediaRequestProblem({ kind: 'speech', lines: [] }) ?? '', /lines/);
  assert.match(mediaRequestProblem({ kind: 'speech', lines: Array.from({ length: MEDIA_MAX_LINES + 1 }, () => ({ text: 'x' })) }) ?? '', /at most/);
  const long = 'x'.repeat(2000);
  assert.match(mediaRequestProblem({ kind: 'speech', lines: Array.from({ length: Math.ceil(MEDIA_MAX_SPEECH_CHARS / 2000) + 1 }, () => ({ text: long })) }) ?? '', /characters in one call/);
  assert.match(mediaRequestProblem({ kind: 'speech', lines: [{ text: 'x' }], timestamps: 'always' }) ?? '', /timestamps/);
  assert.equal(mediaRequestProblem({ kind: 'transcript', audio: '/_blob/0123456789abcdef0123456789abcdef' }), null);
  assert.equal(mediaRequestProblem({ kind: 'transcript', audio: 'C:\\talks\\one.wav' }), null);
  assert.match(mediaRequestProblem({ kind: 'transcript', audio: 'talk.wav' }) ?? '', /audio/);
  assert.equal(mediaRequestProblem({ kind: 'image', prompt: 'A lighthouse', aspect: '16:9', count: 2, quality: 'draft' }), null);
  assert.match(mediaRequestProblem({ kind: 'image', prompt: '' }) ?? '', /prompt/);
  assert.match(mediaRequestProblem({ kind: 'image', prompt: 'x', count: 9 }) ?? '', /count/);
  assert.match(mediaRequestProblem({ kind: 'image', prompt: 'x', size: { w: 1, h: 10 } }) ?? '', /size/);
  assert.match(mediaRequestProblem({ kind: 'image', prompt: 'x', references: ['relative.png'] }) ?? '', /references/);
  assert.match(mediaRequestProblem({ kind: 'image', prompt: 'x', options: 'fast' }) ?? '', /options/);
});

test('what a source must do: a requirement it lacks is unsupported, a preference is not', () => {
  const plain: MediaSourceDescription = { kinds: ['speech', 'image'], label: 'Plain', speech: { timestamps: false }, image: { maxCount: 1 } };
  const speech = (timestamps: 'require' | 'prefer'): MediaRequest => ({ kind: 'speech', lines: [{ text: 'x' }], timestamps });
  assert.match(mediaUnsupported(speech('require'), plain) ?? '', /word times/);
  assert.equal(mediaUnsupported(speech('prefer'), plain), null);
  assert.match(mediaUnsupported({ kind: 'image', prompt: 'x', count: 2 }, plain) ?? '', /at most 1/);
  assert.match(mediaUnsupported({ kind: 'image', prompt: 'x', references: ['/_blob/0123456789abcdef0123456789abcdef'] }, plain) ?? '', /reference/);
  assert.match(mediaUnsupported({ kind: 'image', prompt: 'x', background: 'transparent' }, plain) ?? '', /transparent/);
  assert.match(mediaUnsupported({ kind: 'transcript', audio: '/a.wav' }, plain) ?? '', /does not answer transcript/);
});

test('a models.json media entry: a provider or a command, its kinds, its settings', () => {
  assert.equal(mediaSourceProblem({ provider: 'acme', kinds: ['speech'] }), null);
  assert.equal(mediaSourceProblem({ command: ['node', '/x.mjs'], kinds: ['image'], timeoutMs: 5000 }), null);
  assert.ok(mediaSourceProblem({ provider: 'acme', command: ['x'], kinds: ['speech'] }));
  assert.ok(mediaSourceProblem({ kinds: ['speech'] }));
  assert.ok(mediaSourceProblem({ provider: 'acme', kinds: [] }));
  assert.ok(mediaSourceProblem({ provider: 'acme', kinds: ['speech', 'speech'] }));
  assert.ok(mediaSourceProblem({ provider: 'acme', kinds: ['speech'], baseUrl: 'ftp://x' }));
  assert.ok(mediaSourceProblem({ provider: 'acme', kinds: ['speech'], timeoutMs: 10 }));
  const read = mediaConfigOf({ sources: { a: { provider: 'acme', kinds: ['speech'] }, 'b/c': { provider: 'acme', kinds: ['speech'] } }, default: { speech: 'a', image: 'a' }, limits: { speech: 5, image: -1 } });
  assert.deepEqual(Object.keys(read.sources), ['a']);
  assert.deepEqual(read.default, { speech: 'a' });
  // Each kind's own default: fewer music and video calls than the rest.
  assert.deepEqual(mediaLimitsOf(read), { speech: 5, transcript: 30, image: 30, music: 10, sfx: 30, video: 4 });
  const settings = mediaSettingsOf({ provider: 'acme', kinds: ['speech'], apiKey: 'sk-x', label: 'A', speech: { voice: 'v' } });
  assert.deepEqual(settings, { provider: 'acme', speech: { voice: 'v' } });
});

test('a request\'s options: the groups named for this source only', () => {
  const { request, options } = splitOptions({ kind: 'image', prompt: 'x', options: { mine: { a: 1 }, acme: { b: 2 }, other: { c: 3 } } }, ['mine', 'acme']);
  assert.deepEqual(options, { a: 1, b: 2 });
  assert.equal((request as { options?: unknown }).options, undefined);
});

function wav(seconds: number, rate = 8000, channels = 1): Uint8Array {
  const data = Math.round(seconds * rate) * 2 * channels;
  const b = Buffer.alloc(44 + data);
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(36 + data, 4);
  b.write('WAVE', 8, 'ascii');
  b.write('fmt ', 12, 'ascii');
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(channels, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2 * channels, 28);
  b.writeUInt16LE(2 * channels, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36, 'ascii');
  b.writeUInt32LE(data, 40);
  return b;
}

/** `frames` MPEG-1 Layer III frames at 128 kbit/s, 44.1 kHz (417 bytes, 1152 samples each). */
function mp3(frames: number): Uint8Array {
  const frame = Buffer.alloc(417);
  frame[0] = 0xff;
  frame[1] = 0xfb;
  frame[2] = 0x90;
  frame[3] = 0x64;
  return Buffer.concat(Array.from({ length: frames }, () => frame));
}

test('media calls identify mislabeled files and preserve the family of ambiguous containers', () => {
  assert.equal(mediaContentType(wav(1), 'audio/mpeg'), 'audio/wav');
  assert.equal(mediaContentType(mp3(2), 'image/png'), 'audio/mpeg');
  const container = Buffer.from('0000ftypisom');
  assert.equal(mediaContentType(container, 'audio/mp4'), 'audio/mp4');
  assert.equal(mediaContentType(container, 'video/quicktime'), 'video/mp4');
  assert.equal(mediaContentType(Buffer.from('0000ftypavif'), 'image/avif'), 'image/avif');
  assert.equal(mediaExtension('Audio/MP4; codecs=mp4a'), 'm4a');
  assert.equal(mediaExtension('video/quicktime'), 'mov');
  assert.equal(mediaExtension('unknown/format'), 'bin');
});

test('seconds of audio: WAV from its header, MP3 by its frames; rounded up to hundredths', () => {
  assert.equal(wavSeconds(wav(2.5)), 2.5);
  assert.equal(wavSeconds(wav(1, 16000, 2)), 1);
  assert.equal(audioSeconds(wav(0.75), 'audio/wav'), 0.75);
  const seconds = mp3Seconds(mp3(100));
  assert.ok(seconds !== null && Math.abs(seconds - (100 * 1152) / 44100) < 0.02, String(seconds));
  assert.equal(wavSeconds(new Uint8Array([1, 2, 3])), null);
  assert.equal(audioSeconds(new Uint8Array(10), 'audio/ogg'), null);
});

test('MP3 duration excludes encoder delay and end padding when a Xing or Info frame identifies the encoder', () => {
  const tagged = (frames: number, flags: number, mono: boolean, encoder: string, padding: number) => {
    const bytes = Buffer.from(mp3(frames + 1));
    if (mono) bytes[3] = 0xc0;
    const at = mono ? 21 : 36;
    bytes.write(mono ? 'Xing' : 'Info', at);
    bytes.writeUInt32BE(flags, at + 4);
    bytes.writeUInt32BE(frames, at + 8);
    const tag = at + 12 + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0);
    bytes.write(encoder, tag);
    bytes.writeUIntBE((576 << 12) | padding, tag + 21, 3);
    return bytes;
  };
  assert.equal(mp3Seconds(tagged(58, 15, false, 'Lavf', 972)), 1.48);
  assert.equal(mp3Seconds(tagged(131, 1, true, 'LAME', 832)), 3.4);
  assert.equal(mp3Seconds(tagged(58, 3, false, 'Lavc', 972)), 1.48);
  assert.equal(mp3Seconds(tagged(58, 15, false, 'other', 972)), 1.52);
  assert.equal(mp3Seconds(tagged(58, 15, false, 'Lavf', 972).subarray(0, 179)), 1.52);
  assert.equal(mp3Seconds(tagged(1, 15, false, 'Lavf', 972)), 0.03, 'invalid padding leaves frame duration intact');
});

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  return Buffer.concat([head, data, Buffer.alloc(4)]);
}

test('the size of a picture: PNG, GIF, JPEG, WebP', () => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(640, 0);
  ihdr.writeUInt32BE(360, 4);
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.alloc(1)))]);
  assert.deepEqual(imageSize(png), { w: 640, h: 360, mime: 'image/png' });
  // The header and the logical screen descriptor (800×600, no colour table).
  const gif = Buffer.from('GIF89a\x20\x03\x58\x02\x00\x00\x00', 'latin1');
  assert.deepEqual(imageSize(gif), { w: 800, h: 600, mime: 'image/gif' });
  // SOI, an APP0 segment, then SOF0 with height 100 and width 200.
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x64, 0x00, 0xc8, 0x01, 0x01, 0x11, 0x00]);
  assert.deepEqual(imageSize(jpeg), { w: 200, h: 100, mime: 'image/jpeg' });
  const vp8x = Buffer.alloc(30);
  vp8x.write('RIFF', 0, 'ascii');
  vp8x.write('WEBP', 8, 'ascii');
  vp8x.write('VP8X', 12, 'ascii');
  vp8x.writeUIntLE(1919, 24, 3);
  vp8x.writeUIntLE(1079, 27, 3);
  assert.deepEqual(imageSize(vp8x), { w: 1920, h: 1080, mime: 'image/webp' });
  assert.deepEqual(mediaMetadata(png, 'image/png'), { w: 640, h: 360 });
  assert.deepEqual(mediaMetadata(wav(1.5), 'audio/wav'), { dur: 1.5 });
  assert.deepEqual(mediaMetadata(Buffer.from('hello'), 'text/plain'), {});
});
