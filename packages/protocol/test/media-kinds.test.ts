/**
 * Music, sound effects and video clips in the media contract: what an agent may ask (held to one call's limits), what a
 * page may name (its own uploads only), what a source must be able to do for it (a requirement refuses, a wish does
 * not), each kind's default hourly limit and run limit, the measure of an MP4 taken here (size, length, a sound track,
 * a quarter turn), and how such a file's provenance is recorded.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MEDIA_BACKGROUND_KINDS,
  MEDIA_KIND_DEFAULT_LIMITS,
  MEDIA_KINDS,
  MEDIA_MAX_CLIPS,
  MEDIA_RUN_TIMEOUT_MS,
  MEDIA_VIDEO_RUN_TIMEOUT_MS,
  isMediaKind,
  mediaLimitsOf,
  mediaMetadata,
  mediaProvenanceFor,
  mediaProvenanceOf,
  mediaRequestProblem,
  mediaRunLimitOf,
  mediaSourceProblem,
  mediaUnsupported,
  pageMediaRequestProblem,
  videoInfo,
  type MediaRequest,
  type MediaSourceDescription,
} from '../src/index.ts';

const BLOB = '/_blob/0123456789abcdef0123456789abcdef';

test('the kinds: six, the three new ones known by name', () => {
  assert.deepEqual([...MEDIA_KINDS], ['speech', 'transcript', 'image', 'music', 'sfx', 'video']);
  for (const kind of ['music', 'sfx', 'video']) assert.ok(isMediaKind(kind), kind);
  assert.ok(!isMediaKind('hologram'));
});

test('music and sound effects: a prompt, a length within the kind\'s most, a count, a flag', () => {
  assert.equal(mediaRequestProblem({ kind: 'music', prompt: 'A slow cello theme' }), null);
  assert.equal(mediaRequestProblem({ kind: 'music', prompt: 'A slow cello theme', seconds: 30, instrumental: true, count: 2 }), null);
  assert.equal(mediaRequestProblem({ kind: 'sfx', prompt: 'A door creaks', seconds: 1.5, loop: false }), null);
  assert.match(mediaRequestProblem({ kind: 'music' }) ?? '', /prompt/);
  assert.match(mediaRequestProblem({ kind: 'music', prompt: '' }) ?? '', /prompt/);
  assert.match(mediaRequestProblem({ kind: 'music', prompt: 'x', seconds: 0 }) ?? '', /seconds/);
  assert.match(mediaRequestProblem({ kind: 'music', prompt: 'x', seconds: 601 }) ?? '', /at most 600/);
  assert.match(mediaRequestProblem({ kind: 'sfx', prompt: 'x', seconds: 31 }) ?? '', /at most 30/);
  assert.match(mediaRequestProblem({ kind: 'sfx', prompt: 'x', count: MEDIA_MAX_CLIPS + 1 }) ?? '', /count/);
  assert.match(mediaRequestProblem({ kind: 'music', prompt: 'x', instrumental: 'yes' }) ?? '', /instrumental/);
  assert.match(mediaRequestProblem({ kind: 'sfx', prompt: 'x', loop: 1 }) ?? '', /loop/);
  assert.match(mediaRequestProblem({ kind: 'music', prompt: 'x'.repeat(4001) }) ?? '', /4000/);
});

test('video: a prompt, a length, an aspect or a size, a first frame and pictures to follow, sound', () => {
  assert.equal(mediaRequestProblem({ kind: 'video', prompt: 'A train at night', seconds: 4, aspect: '16:9', audio: false, quality: 'draft' }), null);
  assert.equal(mediaRequestProblem({ kind: 'video', prompt: 'x', firstFrame: BLOB, references: [BLOB, '/abs/b.png'], size: { w: 640, h: 360 } }), null);
  assert.match(mediaRequestProblem({ kind: 'video', prompt: 'x', seconds: 61 }) ?? '', /at most 60/);
  assert.match(mediaRequestProblem({ kind: 'video', prompt: 'x', aspect: 'wide' }) ?? '', /aspect/);
  assert.match(mediaRequestProblem({ kind: 'video', prompt: 'x', size: { w: 8, h: 8 } }) ?? '', /size/);
  assert.match(mediaRequestProblem({ kind: 'video', prompt: 'x', firstFrame: 'frame.png' }) ?? '', /firstFrame/);
  assert.match(mediaRequestProblem({ kind: 'video', prompt: 'x', references: [BLOB, BLOB, BLOB, BLOB, BLOB] }) ?? '', /at most 4/);
  assert.match(mediaRequestProblem({ kind: 'video', prompt: 'x', audio: 'on' }) ?? '', /audio/);
  assert.match(mediaRequestProblem({ kind: 'video', prompt: 'x', quality: 'ultra' }) ?? '', /quality/);
  // A page names the artifact's uploads only.
  assert.equal(pageMediaRequestProblem({ kind: 'video', prompt: 'x', firstFrame: BLOB }), null);
  assert.match(pageMediaRequestProblem({ kind: 'video', prompt: 'x', firstFrame: '/abs/a.png' }) ?? '', /firstFrame/);
  assert.match(pageMediaRequestProblem({ kind: 'video', prompt: 'x', references: ['/abs/a.png'] }) ?? '', /references/);
  assert.equal(pageMediaRequestProblem({ kind: 'music', prompt: 'x' }), null);
});

test('what the source cannot do: no singing, a loop, more clips, a first frame, pictures, sound refuse; a length or an aspect does not', () => {
  const plain: MediaSourceDescription = { kinds: ['music', 'sfx', 'video'], label: 'Plain', music: { seconds: { min: 3, max: 30 } }, sfx: {}, video: { aspects: ['16:9'] } };
  const able: MediaSourceDescription = {
    kinds: ['music', 'sfx', 'video'],
    label: 'Able',
    music: { instrumental: true, maxCount: 2 },
    sfx: { loop: true, maxCount: 4 },
    video: { firstFrame: true, references: true, maxReferences: 2, audio: true, silent: true },
  };
  const asks: Array<[MediaRequest, RegExp]> = [
    [{ kind: 'music', prompt: 'x', instrumental: true }, /without singing/],
    [{ kind: 'music', prompt: 'x', count: 2 }, /at most 1 clip a call/],
    [{ kind: 'sfx', prompt: 'x', loop: true }, /seamless loops/],
    [{ kind: 'sfx', prompt: 'x', count: 3 }, /at most 1 sound a call/],
    [{ kind: 'video', prompt: 'x', firstFrame: BLOB }, /start a clip on a given picture/],
    [{ kind: 'video', prompt: 'x', references: [BLOB] }, /pictures to follow/],
    [{ kind: 'video', prompt: 'x', audio: true }, /without sound/],
  ];
  for (const [request, why] of asks) {
    assert.match(mediaUnsupported(request, plain) ?? '', why, JSON.stringify(request));
    assert.equal(mediaUnsupported(request, able), null, JSON.stringify(request));
  }
  assert.match(mediaUnsupported({ kind: 'video', prompt: 'x', references: [BLOB, BLOB, BLOB] }, able) ?? '', /at most 2 pictures/);
  // Wishes: the source makes the nearest it can.
  assert.equal(mediaUnsupported({ kind: 'music', prompt: 'x', seconds: 300 }, plain), null);
  assert.equal(mediaUnsupported({ kind: 'video', prompt: 'x', aspect: '9:16', seconds: 45, audio: false }, plain), null);
  assert.match(mediaUnsupported({ kind: 'video', prompt: 'x' }, { kinds: ['music'], label: 'Tunes' }) ?? '', /does not answer video/);
});

test('each kind\'s hourly default, video\'s longer run, and video answered as a task', () => {
  assert.deepEqual(MEDIA_KIND_DEFAULT_LIMITS, { speech: 30, transcript: 30, image: 30, music: 10, sfx: 30, video: 4 });
  for (const kind of MEDIA_KINDS) if (kind !== 'video') assert.ok(MEDIA_KIND_DEFAULT_LIMITS.video < MEDIA_KIND_DEFAULT_LIMITS[kind], kind);
  assert.deepEqual(mediaLimitsOf({ sources: {}, limits: { video: 1 } }), { speech: 30, transcript: 30, image: 30, music: 10, sfx: 30, video: 1 });
  assert.equal(mediaRunLimitOf('video', MEDIA_RUN_TIMEOUT_MS), MEDIA_VIDEO_RUN_TIMEOUT_MS);
  assert.equal(mediaRunLimitOf('music', MEDIA_RUN_TIMEOUT_MS), MEDIA_RUN_TIMEOUT_MS);
  assert.deepEqual([...MEDIA_BACKGROUND_KINDS], ['video']);
  // A source's own time limit may be as long as the longest run, and no longer.
  assert.equal(mediaSourceProblem({ provider: 'acme', kinds: ['video'], timeoutMs: MEDIA_VIDEO_RUN_TIMEOUT_MS }), null);
  assert.ok(mediaSourceProblem({ provider: 'acme', kinds: ['video'], timeoutMs: MEDIA_VIDEO_RUN_TIMEOUT_MS + 1 }));
});

/** An MP4 box. */
function box(type: string, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length, 0);
  head.write(type, 4, 'ascii');
  return Buffer.concat([head, body]);
}
const u32 = (n: number): Buffer => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0, 0);
  return b;
};
const u64 = (n: number): Buffer => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(n), 0);
  return b;
};

/** A movie header and tracks, version 0 or 1, the picture turned a quarter or not, with or without a sound track. */
function movie(o: { w: number; h: number; seconds: number; version?: 0 | 1; turned?: boolean; audio?: boolean; scale?: number }): Buffer {
  const scale = o.scale ?? 600;
  const duration = Math.round(o.seconds * scale);
  const v1 = o.version === 1;
  const matrix = Buffer.concat((o.turned ? [0, 0x10000, 0, -0x10000, 0, 0, 0, 0, 0x40000000] : [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000]).map(u32));
  const tkhd = (id: number, w: number, h: number): Buffer =>
    v1
      ? box('tkhd', u32(0x01000003), u64(0), u64(0), u32(id), u32(0), u64(duration), Buffer.alloc(16), matrix, u32(w * 65536), u32(h * 65536))
      : box('tkhd', u32(3), u32(0), u32(0), u32(id), u32(0), u32(duration), Buffer.alloc(16), matrix, u32(w * 65536), u32(h * 65536));
  const hdlr = (handler: string): Buffer => box('hdlr', u32(0), u32(0), Buffer.from(handler, 'ascii'), Buffer.alloc(13));
  const trak = (id: number, handler: string, w: number, h: number): Buffer => box('trak', tkhd(id, w, h), box('mdia', hdlr(handler)));
  const mvhd = v1 ? box('mvhd', u32(0x01000000), u64(0), u64(0), u32(scale), u64(duration), Buffer.alloc(80)) : box('mvhd', u32(0), u32(0), u32(0), u32(scale), u32(duration), Buffer.alloc(80));
  const moov = box('moov', mvhd, ...(o.audio ? [trak(2, 'soun', 0, 0)] : []), trak(1, 'vide', o.w, o.h));
  return Buffer.concat([box('ftyp', Buffer.from('isom', 'ascii'), u32(512), Buffer.from('isomiso2mp41', 'ascii')), box('free'), box('mdat', Buffer.alloc(32, 7)), moov]);
}

test('a video measured here: its size, its length, whether it has sound; a quarter turn swaps the sides', () => {
  assert.deepEqual(videoInfo(movie({ w: 640, h: 360, seconds: 4, audio: true })), { w: 640, h: 360, dur: 4, audio: true });
  assert.deepEqual(videoInfo(movie({ w: 1280, h: 720, seconds: 2.5, version: 1, scale: 1000 })), { w: 1280, h: 720, dur: 2.5, audio: false });
  assert.deepEqual(videoInfo(movie({ w: 1920, h: 1080, seconds: 6, turned: true, audio: true })), { w: 1080, h: 1920, dur: 6, audio: true });
  assert.deepEqual(mediaMetadata(movie({ w: 320, h: 240, seconds: 3 }), 'video/mp4'), { dur: 3, w: 320, h: 240 });
  // Not a movie, or one cut short: nothing measured, never a throw.
  assert.equal(videoInfo(new Uint8Array([1, 2, 3])), null);
  assert.equal(videoInfo(movie({ w: 64, h: 36, seconds: 1 }).subarray(0, 70)), null);
  assert.deepEqual(mediaMetadata(new Uint8Array(16), 'video/mp4'), {});
});

test('provenance of music, a sound and a clip: the prompt and how it was asked for, never a picture\'s bytes', () => {
  const at = '2026-12-20T00:00:00Z';
  const made = { source: 'Fixture', name: 'fix', model: 'm' };
  const music = mediaProvenanceFor({ kind: 'music', prompt: 'Rain on a tin roof', seconds: 20, instrumental: true }, made, 'agent', at);
  assert.deepEqual(music.request, { prompt: 'Rain on a tin roof', seconds: 20, instrumental: true });
  assert.equal(music.kind, 'music');
  const sfx = mediaProvenanceFor({ kind: 'sfx', prompt: 'A click', loop: true }, made, 'page', at);
  assert.deepEqual(sfx.request, { prompt: 'A click', loop: true });
  const video = mediaProvenanceFor({ kind: 'video', prompt: 'Dawn', seconds: 4, aspect: '9:16', firstFrame: BLOB, references: [BLOB], audio: false, quality: 'draft' }, made, 'editor', at);
  assert.deepEqual(video.request, { prompt: 'Dawn', aspect: '9:16', quality: 'draft', references: [BLOB], seconds: 4, audio: false, firstFrame: BLOB });
  // Read back: the same fields kept, anything else dropped.
  const back = mediaProvenanceOf({ kind: 'video', source: 'S', request: { prompt: 'p', seconds: 9999, loop: 'yes', firstFrame: BLOB, extra: 1 } }, 'agent', at);
  assert.ok(!('problem' in back));
  assert.deepEqual((back as { request: unknown }).request, { prompt: 'p', firstFrame: BLOB });
});
