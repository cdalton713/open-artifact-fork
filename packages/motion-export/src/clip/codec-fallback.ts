import type { Conversion } from 'mediabunny';
import { EncoderSilent } from '@openartifactsai/editor-kit/video-codecs';
import { MAX_PAGE_VIDEO_BYTES, VIDEO_ENCODE_TARGET_BYTES, VIDEO_ENCODE_ATTEMPTS, retryTextVideo, videoEncodePlan, type RecordingEncoding, type VideoEncodePlan } from '@openartifactsai/motion-core';
import { VideoPartError, type VideoFileFacts, type VideoPart } from './problem.ts';

export interface PartEncoding extends RecordingEncoding {
  codec: 'avc' | 'vp9';
}

export interface PartEncoder {
  supports(plan: PartEncoding): Promise<boolean>;
  encode(plan: PartEncoding, report: (fraction: number) => void): Promise<VideoPart>;
  onProgress?: ((fraction: number) => void) | undefined;
  signal?: AbortSignal | undefined;
}

/** Test the same sizes a short clip can request before planning a long recording. */
export async function probeClipEncoder(
  source: Pick<VideoFileFacts, 'width' | 'height'>,
  supports: PartEncoder['supports'],
): Promise<Pick<VideoFileFacts, 'encoder' | 'encodeShort'>> {
  const sizes = new Map<number, VideoEncodePlan>();
  for (let i = 0; i < VIDEO_ENCODE_ATTEMPTS; i++) {
    const plan = videoEncodePlan({ ...source, fps: 30 }, 1, i);
    if (plan) sizes.set(Math.min(plan.width, plan.height), plan);
  }
  const first = sizes.keys().next().value;
  for (const codec of ['avc', 'vp9'] as const) {
    for (const [side, size] of sizes) {
      if (await supports({ ...size, bitrate: 4_000_000, codec })) {
        return { encoder: codec, ...(side !== first && { encodeShort: side }) };
      }
    }
  }
  return { encoder: null };
}

/**
 * A conversion can hang on its first test frame during setup, before execute() gets a chance to run.
 * If setup finishes after a stall, let go of that conversion without delaying the next attempt.
 */
export async function prepareConversion<T extends Pick<Conversion, 'cancel'>>(setup: Promise<T>, stalled: Promise<never>): Promise<T> {
  try {
    return await Promise.race([setup, stalled]);
  } catch (error) {
    if (error instanceof EncoderSilent) void setup.then((made) => made.cancel()).catch(() => undefined);
    throw error;
  }
}

/** Screen files must keep the same frame size throughout a take. Retry the bit rate, then let the editor retry the whole take at a smaller size. */
export async function encodeRecording(settings: RecordingEncoding, encoder: PartEncoder): Promise<VideoPart> {
  let bitrate = settings.bitrate;
  let issue: VideoPartError | undefined;
  const codecs = ['avc', 'vp9'] as const;
  for (const codec of codecs) {
    for (let attempt = 0; attempt < VIDEO_ENCODE_ATTEMPTS; attempt++) {
      encoder.signal?.throwIfAborted();
      const plan = { ...settings, bitrate, codec };
      const supported = await encoder.supports(plan);
      encoder.signal?.throwIfAborted();
      if (!supported) break;
      let progress = 0;
      try {
        const output = await encoder.encode(plan, (value) => {
          progress = value;
          encoder.onProgress?.(value);
        });
        encoder.signal?.throwIfAborted();
        if (output.bytes.byteLength <= MAX_PAGE_VIDEO_BYTES) {
          encoder.onProgress?.(1);
          return output;
        }
        issue = new VideoPartError('too-large');
        bitrate = Math.floor(0.9 * VIDEO_ENCODE_TARGET_BYTES * bitrate / output.bytes.byteLength);
        if (settings.singleCodec && bitrate < 500_000) break;
      } catch (error) {
        encoder.signal?.throwIfAborted();
        issue = error instanceof VideoPartError ? error : new VideoPartError('failed', error);
        if (progress >= 0.1 && !(error instanceof EncoderSilent)) throw issue;
        break;
      }
    }
    if (issue?.problem === 'too-large' || settings.singleCodec && issue) break;
  }
  throw issue ?? new VideoPartError('failed');
}

/**
 * Seek a working H.264 size first. If even the smallest is unsupported, try VP9 starting with the original budget.
 * A probe that succeeds can still be followed by an encoder failure. Retry an early failure or a stall at most once
 * with the other codec, never increasing a size that already went over the byte limit.
 */
export async function encodePart(source: VideoFileFacts, seconds: number, encoder: PartEncoder, forText = false): Promise<VideoPart> {
  let start = 0;
  let smaller: VideoEncodePlan | undefined;
  let failure: VideoPartError | undefined;
  for (const codec of ['avc', 'vp9'] as const) {
    let previous: VideoEncodePlan | undefined;
    for (let n = start; n < VIDEO_ENCODE_ATTEMPTS; n++) {
      encoder.signal?.throwIfAborted();
      const size: VideoEncodePlan | null = smaller ?? videoEncodePlan(source, seconds, n, forText);
      smaller = undefined;
      if (!size) throw new VideoPartError('too-large');
      // Small inputs can already be at the last size on the first pass.
      if (previous && previous.width === size.width && previous.height === size.height && previous.bitrate === size.bitrate && previous.audioBitrate === size.audioBitrate) continue;
      previous = size;
      const plan = { ...size, codec };
      const supported = await encoder.supports(plan);
      encoder.signal?.throwIfAborted();
      if (!supported) continue;
      let progress = 0;
      let part: VideoPart;
      try {
        part = await encoder.encode(plan, (fraction) => {
          progress = fraction;
          encoder.onProgress?.(fraction);
        });
      } catch (error) {
        encoder.signal?.throwIfAborted();
        failure = error instanceof VideoPartError ? error : new VideoPartError('failed', error);
        if (codec === 'vp9' || (progress >= 0.1 && !(error instanceof EncoderSilent))) throw failure;
        if (forText) smaller = size;
        start = n;
        break;
      }
      encoder.signal?.throwIfAborted();
      if (part.bytes.byteLength <= MAX_PAGE_VIDEO_BYTES) {
        encoder.onProgress?.(1);
        return part;
      }
      failure = new VideoPartError('too-large');
      if (forText) {
        smaller = retryTextVideo(source, size, part.bytes.byteLength) ?? undefined;
        if (!smaller) throw failure;
      }
      start = n + 1;
    }
  }
  throw failure ?? new VideoPartError('no-encoder');
}
