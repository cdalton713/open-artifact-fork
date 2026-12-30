import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Mp4OutputFormat } from 'mediabunny';
import { MAX_PAGE_VIDEO_BYTES } from '@openartifactsai/motion-core';
import { EncoderSilent } from '@openartifactsai/editor-kit/video-codecs';
import { encodePart, encodeRecording, prepareConversion, probeClipEncoder, type PartEncoding } from '../src/clip/codec-fallback.ts';
import { VideoPartError, type VideoFileFacts, type VideoPart } from '../src/clip/problem.ts';
import { convertVideoPart } from '../src/clip/part.ts';

const clip: VideoFileFacts = { width: 3840, height: 2160, duration: 5, fps: 60, hasSound: true };
const part = ({ width, height }: PartEncoding, length = 128): VideoPart =>
  ({ width, height, sound: true, bytes: new Uint8Array(length) });
const describe = ({ width, height, codec }: PartEncoding): string => [codec, width, height].join('/');

test('a shared preview declines a VP9-only encoder before reading media', async () => {
  await assert.rejects(
    convertVideoPart(new Blob(), { start: 0, end: 1, facts: { ...clip, encoder: 'vp9' }, avcOnly: true }),
    (error) => error instanceof VideoPartError && error.problem === 'no-encoder',
  );
});

test('the probe caps recording sizes only if the first size fails, trying smaller AVC pictures before VP9', async () => {
  const tried: string[] = [];
  const found = await probeClipEncoder(clip, async (size) => {
    assert.equal(size.bitrate, 4_000_000);
    tried.push(describe(size));
    return size.height === 720 || size.codec === 'vp9';
  });
  assert.deepEqual(found, { encoder: 'avc', encodeShort: 720 });
  assert.deepEqual(tried, ['avc/1920/1080', 'avc/1280/720']);
  tried.length = 0;
  const small = await probeClipEncoder({ width: 320, height: 241 }, async (size) => {
    tried.push(describe(size));
    return size.codec === 'vp9';
  });
  assert.deepEqual(tried, ['avc/320/242', 'vp9/320/242']);
  assert.deepEqual(small, { encoder: 'vp9' });
  assert.deepEqual(await probeClipEncoder(clip, async () => false), { encoder: null });
});

test('a stall during setup releases the caller and disposes of a late conversion', async () => {
  let cancelled = 0;
  const conversion = { async cancel() { cancelled++; } };
  let finish!: (value: typeof conversion) => void;
  const setup = new Promise<typeof conversion>((resolve) => { finish = resolve; });
  await assert.rejects(prepareConversion(setup, Promise.reject(new EncoderSilent())), EncoderSilent);
  assert.equal(cancelled, 0);
  finish(conversion);
  await setup;
  assert.equal(cancelled, 1);
  const ready = await prepareConversion(Promise.resolve(conversion), new Promise<never>(() => {}));
  assert.equal(ready, conversion);
  assert.equal(cancelled, 1);
});

test('a screen retries the actual bitrate while keeping native cadence, pixel size and microphone', async () => {
  const settings = { width: 2880, height: 1800, fps: 60, bitrate: 8_000_000, audioBitrate: 96_000, keyFrameSeconds: 2, singleCodec: true };
  const writes: PartEncoding[] = [];
  const result = await encodeRecording(settings, {
    supports: async () => true,
    async encode(plan) {
      writes.push(plan);
      return part(plan, writes.length === 1 ? MAX_PAGE_VIDEO_BYTES + 1 : 48);
    },
  });
  assert.equal(result.bytes.byteLength, 48);
  assert.equal(writes.length, 2);
  assert.ok(writes[1]!.bitrate < settings.bitrate);
  assert.deepEqual(writes[1], { ...settings, codec: 'avc', bitrate: writes[1]!.bitrate });
  const tried: string[] = [];
  await assert.rejects(encodeRecording(settings, {
    supports: async () => true,
    async encode(plan) {
      tried.push(plan.codec);
      throw new Error('codec stopped');
    },
  }), VideoPartError);
  assert.deepEqual(tried, ['avc']);
});

test('a smaller H.264 encoder is preferred over switching codecs, including portrait clips', async () => {
  const asked: string[] = [];
  const result = await encodePart({ ...clip, width: 2160, height: 3840 }, 5, {
    async supports(plan) {
      asked.push(describe(plan));
      return plan.width <= 720 || plan.codec === 'vp9';
    },
    async encode(plan) {
      assert.equal(plan.fps, 30);
      assert.equal(plan.codec, 'avc');
      return part(plan);
    },
  });
  assert.deepEqual(asked, ['avc/1080/1920', 'avc/720/1280']);
  assert.deepEqual([result.width, result.height], [720, 1280]);
});

test('a VP9-only browser gets its largest supported size and a compatible MP4 track pair', async () => {
  const asked: string[] = [];
  const result = await encodePart(clip, 5, {
    async supports(plan) {
      asked.push(describe(plan));
      return plan.codec === 'vp9' && plan.height <= 720;
    },
    async encode(plan) {
      const format = new Mp4OutputFormat();
      assert.equal(format.mimeType, 'video/mp4');
      assert.ok(format.getSupportedCodecs().includes(plan.codec));
      assert.ok(format.getSupportedCodecs().includes('opus'));
      return part(plan);
    },
  });
  assert.deepEqual(asked, ['avc/1920/1080', 'avc/1280/720', 'avc/854/480', 'vp9/1920/1080', 'vp9/1280/720']);
  assert.equal(result.height, 720);
  assert.equal(result.sound, true);
});

test('an early failure or a stall can switch codecs at the same size, an ordinary late failure cannot', async () => {
  for (const { progress, error, retry } of [
    { progress: 0.09, error: new Error('early'), retry: true },
    { progress: 0.10, error: new Error('late'), retry: false },
    { progress: 0.85, error: new EncoderSilent(), retry: true },
  ]) {
    const attempts: string[] = [];
    const updates: number[] = [];
    const action = encodePart(clip, 5, {
      supports: async () => true,
      async encode(plan, report) {
        attempts.push(describe(plan));
        report(progress);
        if (plan.codec === 'avc') throw error;
        return part(plan);
      },
      onProgress: (fraction) => updates.push(fraction),
    });
    if (retry) {
      assert.equal((await action).width, 1920);
      assert.deepEqual(attempts, ['avc/1920/1080', 'vp9/1920/1080']);
      assert.deepEqual(updates, [progress, progress, 1]);
    } else {
      await assert.rejects(action, (problem) => problem instanceof VideoPartError && problem.cause === error);
      assert.deepEqual(attempts, ['avc/1920/1080']);
      assert.deepEqual(updates, [progress]);
    }
  }
});

test('a codec fallback never reopens a size that exceeded the upload limit', async () => {
  const attempts: string[] = [];
  const result = await encodePart(clip, 5, {
    supports: async () => true,
    async encode(plan) {
      attempts.push(describe(plan));
      if (plan.height === 1080) return part(plan, MAX_PAGE_VIDEO_BYTES + 1);
      if (plan.codec === 'avc') throw new VideoPartError('no-encoder');
      return part(plan);
    },
  });
  assert.deepEqual(attempts, ['avc/1920/1080', 'avc/1280/720', 'vp9/1280/720']);
  assert.equal(result.width, 1280);
});

test('unsupported low resolution clips are refused without repeating probes or upscaling', async () => {
  const asked: string[] = [];
  const action = encodePart({ ...clip, width: 320, height: 180 }, 1, {
    async supports(plan) {
      asked.push(describe(plan));
      return false;
    },
    async encode() {
      assert.fail('no encoder is available');
    },
  });
  await assert.rejects(action, (error) => error instanceof VideoPartError && error.problem === 'no-encoder');
  assert.deepEqual(asked, ['avc/320/180', 'vp9/320/180']);
});

test('cancellation during a probe or encoder failure prevents all further attempts', async () => {
  for (const phase of ['probe', 'encode']) {
    const controller = new AbortController();
    const reason = new Error('stopped');
    const asked: string[] = [];
    await assert.rejects(encodePart(clip, 5, {
      signal: controller.signal,
      async supports(plan) {
        asked.push(describe(plan));
        if (phase === 'probe') controller.abort(reason);
        return true;
      },
      async encode() {
        controller.abort(reason);
        throw new EncoderSilent();
      },
    }), (error) => error === reason);
    assert.deepEqual(asked, ['avc/1920/1080']);
  }
});
