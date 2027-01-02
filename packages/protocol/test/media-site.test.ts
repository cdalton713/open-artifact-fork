/**
 * Media on a site, the parts every side shares: the uploads a request names and how a source is handed them, what is
 * refused before a call, the request as a source that can only prefer some of it gets it, the answer and provenance
 * made from what a source made (each file checked, measured and stored), what a call is counted in, the kinds a site
 * makes (whatever kinds there are), and the base64 of the wire.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MEDIA_KINDS,
  mediaInputRefs,
  namedMediaRequest,
  SITE_MEDIA_KINDS,
  SITE_MEDIA_SOURCE_NAME,
  SITE_MEDIA_VIDEO_FIX,
  SITE_MEDIA_VIDEO_REASON,
  siteMediaBase64,
  siteMediaBytes,
  siteMediaDegrade,
  siteMediaInputProblem,
  siteMediaKindFix,
  siteMediaKindProblem,
  siteMediaResult,
  siteMediaUnits,
  SiteMediaFailure,
  type MediaKind,
  type MediaRequest,
  type SiteMediaShape,
} from '../src/index.ts';

/** A 1×1 PNG. */
const PNG = Uint8Array.from(Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex'));

/** A WAV of `seconds` of silence, 16-bit mono at 8 kHz. */
function wav(seconds: number): Uint8Array {
  const rate = 8000;
  const data = Math.round(seconds * rate) * 2;
  const out = Buffer.alloc(44 + data);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + data, 4);
  out.write('WAVE', 8);
  out.write('fmt ', 12);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(data, 40);
  return Uint8Array.from(out);
}

const AT = '2026-12-20T10:00:00.000Z';

function shape(request: MediaRequest, made: SiteMediaShape['made'], extra: Partial<SiteMediaShape> = {}): SiteMediaShape & { stored: Array<{ name: string; mime: string; bytes: number }> } {
  const stored: Array<{ name: string; mime: string; bytes: number }> = [];
  return {
    request,
    made,
    by: { label: 'OpenAI', name: 'openai' },
    caller: 'page',
    at: AT,
    store: async (file) => {
      stored.push({ name: file.name, mime: file.mime, bytes: file.bytes.length });
      return `/_blob/${String(stored.length).padStart(32, '0')}`;
    },
    stored,
    ...extra,
  };
}

test('the uploads a request names, by the names a source is handed them under', () => {
  assert.deepEqual(mediaInputRefs({ kind: 'transcript', audio: '/_blob/a' }), [{ name: 'audio', ref: '/_blob/a' }]);
  assert.deepEqual(mediaInputRefs({ kind: 'image', prompt: 'x', references: ['/_blob/a', '/_blob/b'] }), [
    { name: 'reference-1', ref: '/_blob/a' },
    { name: 'reference-2', ref: '/_blob/b' },
  ]);
  assert.deepEqual(mediaInputRefs({ kind: 'speech', lines: [{ text: 'Hi.' }] }), []);
  assert.deepEqual(namedMediaRequest({ kind: 'image', prompt: 'x', references: ['/_blob/a', '/_blob/b'] }), { kind: 'image', prompt: 'x', references: ['reference-1', 'reference-2'] });
  assert.deepEqual(namedMediaRequest({ kind: 'transcript', audio: '/_blob/a' }), { kind: 'transcript', audio: 'audio' });
});

test('an input that is not what the request needs is refused before a call', () => {
  const request: MediaRequest = { kind: 'transcript', audio: '/_blob/a' };
  assert.equal(siteMediaInputProblem(request, [{ name: 'audio', mime: 'audio/wav', bytes: wav(0.1) }]), null);
  assert.match(siteMediaInputProblem(request, [{ name: 'audio', mime: 'image/png', bytes: PNG }])!, /not a recording/);
  assert.match(siteMediaInputProblem(request, [])!, /could not be read/);
  const picture: MediaRequest = { kind: 'image', prompt: 'x', references: ['/_blob/a'] };
  assert.match(siteMediaInputProblem(picture, [{ name: 'reference-1', mime: 'audio/wav', bytes: wav(0.1) }])!, /not a picture/);
});

test('what a source can only prefer is left to it, as on a computer', () => {
  assert.deepEqual(siteMediaDegrade({ kind: 'speech', lines: [{ text: 'Hi.' }], timestamps: 'prefer', format: 'wav' }, { kinds: ['speech'], label: 'X', speech: { formats: ['mp3'] } }), {
    kind: 'speech',
    lines: [{ text: 'Hi.' }],
    timestamps: 'none',
  });
  assert.deepEqual(siteMediaDegrade({ kind: 'image', prompt: 'x', aspect: '21:9' }, { kinds: ['image'], label: 'X', image: { aspects: ['1:1'] } }), { kind: 'image', prompt: 'x' });
  assert.deepEqual(siteMediaDegrade({ kind: 'transcript', audio: 'a', granularity: 'word' }, { kinds: ['transcript'], label: 'X' }), { kind: 'transcript', audio: 'a', granularity: 'segment' });
});

test('a recognized picture keeps its actual type even when the source mislabels it', async () => {
  const input = shape({ kind: 'image', prompt: 'A dot' }, { files: [{ mime: 'image/jpeg', bytes: PNG }] });
  await siteMediaResult(input);
  assert.deepEqual(input.stored, [{ name: 'image-1.png', mime: 'image/png', bytes: PNG.length }]);
});

test('a picture: stored, measured, and its provenance names the source and the page', async () => {
  const input = shape({ kind: 'image', prompt: 'A lighthouse at dusk' }, { files: [{ mime: 'image/png', bytes: PNG }], model: 'gpt-image-1', revisedPrompt: 'A lighthouse' });
  const { result, provenance } = await siteMediaResult(input);
  assert.deepEqual(result, { images: [{ ref: `/_blob/${'1'.padStart(32, '0')}`, mime: 'image/png', w: 1, h: 1, bytes: PNG.length }], model: 'gpt-image-1', revisedPrompt: 'A lighthouse' });
  assert.deepEqual(input.stored, [{ name: 'image-1.png', mime: 'image/png', bytes: PNG.length }]);
  assert.equal(provenance.length, 1);
  const record = provenance[0]!.record;
  assert.deepEqual([record.kind, record.source, record.name, record.model, record.by, record.at, record.request.prompt], ['image', 'OpenAI', 'openai', 'gpt-image-1', 'page', AT, 'A lighthouse at dusk']);
  assert.deepEqual(siteMediaUnits(input.request, result), { images: 1 });
});

test('speech: one clip a line, in order, its seconds measured; a line that failed is said; an editor is the caller', async () => {
  const request: MediaRequest = { kind: 'speech', lines: [{ text: 'One.' }, { text: 'Two two.' }, { text: 'Three.' }] };
  const input = shape(
    request,
    {
      files: [
        { n: 3, mime: 'audio/wav', bytes: wav(0.5) },
        { n: 1, mime: 'audio/wav', bytes: wav(0.25) },
      ],
      failed: [{ n: 2, code: 'upstream_error', message: 'Too fast.' }],
      voice: 'alloy',
    },
    { caller: 'editor', by: { label: 'Our media service', name: SITE_MEDIA_SOURCE_NAME } },
  );
  const { result, provenance } = await siteMediaResult(input);
  const speech = result as { clips: Array<{ n: number; dur: number; mime: string }>; failed?: unknown; voice: string; model: string };
  assert.deepEqual(speech.clips.map((c) => [c.n, c.dur, c.mime]), [
    [1, 0.25],
    [3, 0.5],
  ].map(([n, dur]) => [n, dur, 'audio/wav']));
  assert.deepEqual(speech.failed, [{ n: 2, code: 'upstream_error', message: 'Too fast.' }]);
  assert.equal(speech.voice, 'alloy');
  assert.equal(speech.model, 'Our media service', 'no model said: the source');
  assert.deepEqual(input.stored.map((s) => s.name), ['line-003.wav', 'line-001.wav']);
  // Each clip's record carries its own line's words and the voice made.
  assert.deepEqual(provenance.map((p) => [p.record.by, p.record.name, p.record.request.text, p.record.request.voice]), [
    ['editor', 'site', 'Three.', 'alloy'],
    ['editor', 'site', 'One.', 'alloy'],
  ]);
  assert.deepEqual(siteMediaUnits(request, result), { chars: 'One.'.length + 'Three.'.length, seconds: 0.75 });
});

test('what is not usable fails the call: a file of the wrong family, nothing made, not a result', async () => {
  await assert.rejects(siteMediaResult(shape({ kind: 'image', prompt: 'x' }, { files: [{ mime: 'audio/wav', bytes: wav(0.1) }] })), (e: unknown) => e instanceof SiteMediaFailure && e.code === 'upstream_error' && /where a picture was asked for/.test(e.message));
  await assert.rejects(siteMediaResult(shape({ kind: 'image', prompt: 'x' }, { files: [] })), /made no picture/);
  await assert.rejects(siteMediaResult(shape({ kind: 'speech', lines: [{ text: 'Hi.' }] }, { files: [], failed: [{ n: 1, code: 'x', message: 'No voice.' }] })), /OpenAI: No voice\./);
  await assert.rejects(siteMediaResult(shape({ kind: 'image', prompt: 'x' }, 'nothing' as never)), /not a result/);
});

test('a transcript: its text and segments, the recording measured here, nothing stored or kept', async () => {
  const audio = { name: 'audio', mime: 'audio/wav', bytes: wav(2) };
  const input = shape({ kind: 'transcript', audio: '/_blob/a' }, { files: [], text: ' Hello there. ', language: 'en' }, { audio });
  const { result, provenance } = await siteMediaResult(input);
  assert.deepEqual(result, { text: ' Hello there. ', segments: [{ start: 0, end: 2, text: 'Hello there.' }], model: 'OpenAI', language: 'en', dur: 2 });
  assert.deepEqual(provenance, []);
  assert.deepEqual(input.stored, []);
  assert.deepEqual(siteMediaUnits(input.request, result), { seconds: 2 });
});

test('music: each clip stored as music-<n>, its seconds measured from its own bytes, a clip that failed said; provenance per clip', async () => {
  const request: MediaRequest = { kind: 'music', prompt: 'calm piano', seconds: 4, instrumental: true, count: 3 };
  const input = shape(
    request,
    {
      files: [
        { n: 2, mime: 'audio/wav', bytes: wav(1.5), dur: 99 },
        { n: 1, mime: 'audio/wav', bytes: wav(1) },
      ],
      failed: [{ n: 3, code: 'refused', message: 'Declined.' }],
      model: 'music_v2_5',
    },
    { by: { label: 'ElevenLabs', name: 'el' } },
  );
  const { result, provenance } = await siteMediaResult(input);
  assert.deepEqual(result, {
    clips: [
      { n: 1, ref: `/_blob/${'2'.padStart(32, '0')}`, mime: 'audio/wav', dur: 1, bytes: wav(1).length },
      { n: 2, ref: `/_blob/${'1'.padStart(32, '0')}`, mime: 'audio/wav', dur: 1.5, bytes: wav(1.5).length },
    ],
    model: 'music_v2_5',
    failed: [{ n: 3, code: 'refused', message: 'Declined.' }],
  });
  assert.deepEqual(input.stored.map((s) => s.name), ['music-2.wav', 'music-1.wav']);
  assert.deepEqual(provenance.map((p) => [p.record.kind, p.record.name, p.record.model, p.record.by, p.record.request.prompt, p.record.request.instrumental]), [
    ['music', 'el', 'music_v2_5', 'page', 'calm piano', true],
    ['music', 'el', 'music_v2_5', 'page', 'calm piano', true],
  ]);
  assert.deepEqual(siteMediaUnits(request, result), { seconds: 2.5 });
});

test('a sound effect: sound-<n>, measured, counted in seconds; nothing made fails with the first reason; not audio fails', async () => {
  const request: MediaRequest = { kind: 'sfx', prompt: 'a soft click', loop: true };
  const input = shape(request, { files: [{ mime: 'audio/wav', bytes: wav(0.5) }], model: 'eleven_text_to_sound_v3' });
  const { result, provenance } = await siteMediaResult(input);
  assert.deepEqual((result as { clips: Array<{ n: number; dur: number }> }).clips.map((c) => [c.n, c.dur]), [[1, 0.5]]);
  assert.deepEqual(input.stored.map((s) => s.name), ['sound-1.wav']);
  assert.equal(provenance[0]!.record.request.loop, true);
  assert.deepEqual(siteMediaUnits(request, result), { seconds: 0.5 });
  await assert.rejects(siteMediaResult(shape(request, { files: [], failed: [{ n: 1, code: 'refused', message: 'No.' }] })), /OpenAI: No\./);
  await assert.rejects(siteMediaResult(shape(request, { files: [] })), /made no sound/);
  await assert.rejects(siteMediaResult(shape(request, { files: [{ mime: 'image/png', bytes: PNG }] })), /where audio was asked for/);
});

test('clips numbered or not: each keeps a number of its own (its own when it is one asked for, else the lowest free)', async () => {
  const request: MediaRequest = { kind: 'music', prompt: 'calm piano', count: 3 };
  const input = shape(request, { files: [{ n: 2, mime: 'audio/wav', bytes: wav(0.5) }, { mime: 'audio/wav', bytes: wav(0.5) }, { n: 2, mime: 'audio/wav', bytes: wav(0.5) }, { n: 9, mime: 'audio/wav', bytes: wav(0.5) }] });
  const { result } = await siteMediaResult(input);
  assert.deepEqual((result as { clips: Array<{ n: number }> }).clips.map((c) => c.n), [1, 2, 3, 4]);
  assert.deepEqual(input.stored.map((s) => s.name), ['music-2.wav', 'music-1.wav', 'music-3.wav', 'music-4.wav']);
});

test('the kinds a site makes are every kind but video, which is said with why and what to do instead', async () => {
  for (const kind of MEDIA_KINDS) {
    const problem = siteMediaKindProblem(kind);
    assert.equal(problem === null, SITE_MEDIA_KINDS.includes(kind), kind);
    assert.equal(siteMediaKindFix(kind) === undefined, problem === null, kind);
  }
  assert.deepEqual([...SITE_MEDIA_KINDS], MEDIA_KINDS.filter((k) => k !== 'video'));
  assert.equal(siteMediaKindProblem('video'), SITE_MEDIA_VIDEO_REASON);
  assert.match(SITE_MEDIA_VIDEO_REASON, /a clip takes minutes, a browser tab closed meanwhile would lose a clip already paid for, and the site keeps no task running that long/);
  assert.equal(siteMediaKindFix('video'), SITE_MEDIA_VIDEO_FIX);
  assert.match(SITE_MEDIA_VIDEO_FIX, /on a computer.*published with Link/);
  await assert.rejects(siteMediaResult(shape({ kind: 'video', prompt: 'a boat' }, { files: [] })), (e: unknown) => e instanceof SiteMediaFailure && e.code === 'unsupported' && e.message === SITE_MEDIA_VIDEO_REASON);
});

test('the wire: bytes as base64 and back, whatever their size', () => {
  for (const size of [0, 1, 2, 3, 100_000]) {
    const bytes = Uint8Array.from({ length: size }, (_, i) => (i * 37) % 256);
    assert.deepEqual(siteMediaBytes(siteMediaBase64(bytes)), bytes, String(size));
  }
  assert.equal(siteMediaBase64(new TextEncoder().encode('hi')), 'aGk=');
});
