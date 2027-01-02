import { MAX_PAGE_VIDEO_BYTES } from '../clip-sound.ts';

/** What a video added on the page is converted to before it is stored. */
export interface VideoEncodePlan {
  width: number;
  height: number;
  /** Bits per second of the picture. */
  bitrate: number;
  fps: number;
  audioBitrate: number;
  textLevel?: number;
  textRetried?: boolean;
}

/** The size a conversion aims at, under the upload limit with room for the container. */
export const VIDEO_ENCODE_TARGET_BYTES = Math.floor(MAX_PAGE_VIDEO_BYTES * 0.92);
export const VIDEO_ENCODE_AUDIO_BITRATE = 128_000;
export const VIDEO_ENCODE_MAX_FPS = 30;
/** Tries before a part is called too long to store. */
export const VIDEO_ENCODE_ATTEMPTS = 3;

/** Short sides the picture is brought down to, each with the bitrates it is given. */
const SIZES: ReadonlyArray<{ side: number; low: number; high: number }> = [
  { side: 1080, low: 4_000_000, high: 6_000_000 },
  { side: 720, low: 2_000_000, high: 4_000_000 },
  { side: 480, low: 1_000_000, high: 2_000_000 },
];

const even = (value: number): number => Math.max(2, 2 * Math.round(value / 2));

export interface VideoCadence {
  fps: number | null;
  uneven?: boolean;
}

/** Slow and variable-rate sources need extra output slots so quick passages survive. */
export function outputCadence({ fps, uneven }: VideoCadence): number {
  const nearest = Math.round(fps ?? 0);
  return !uneven && nearest >= 12 && nearest < VIDEO_ENCODE_MAX_FPS ? nearest : VIDEO_ENCODE_MAX_FPS;
}

interface VideoSource extends VideoCadence {
  width: number;
  height: number;
  hasSound?: boolean;
  encodeShort?: number;
}

const soundOverhead = 132_000;
const minimum = (level: number, forText: boolean) => forText && level > 0 ? 500_000 : SIZES[level]!.low;

function dimensions(source: VideoSource, level: number) {
  const scale = Math.min(1, SIZES[level]!.side / Math.min(source.width, source.height));
  return { width: even(source.width * scale), height: even(source.height * scale) };
}

/** Keep the original frame up to the limit of the first affordable size. A text-heavy clip tolerates a lower rate. */
export function videoEncodePlan(source: VideoSource, seconds: number, attempt: number, forText = false): VideoEncodePlan | null {
  if (attempt < 0 || attempt >= VIDEO_ENCODE_ATTEMPTS || !(seconds > 0) || !(source.width > 0 && source.height > 0)) return null;
  const side = Math.min(source.width, source.height);
  const fit = SIZES.findLastIndex((size) => size.side >= side);
  const encoder = source.encodeShort === undefined ? 0 : SIZES.findIndex((size) => size.side <= source.encodeShort!);
  const budget = VIDEO_ENCODE_TARGET_BYTES * 8 / seconds;
  const first = SIZES.findIndex((_, i) => i >= Math.max(fit, encoder) && budget >= minimum(i, forText));
  if (first < 0) return null;
  const level = Math.min(first + attempt, SIZES.length - 1);
  const limit = SIZES[level]!.high;
  const spare = source.hasSound === false ? 0 : soundOverhead;
  return {
    ...dimensions(source, level),
    bitrate: Math.floor(Math.min(limit, budget - spare)),
    fps: outputCadence(source),
    audioBitrate: VIDEO_ENCODE_AUDIO_BITRATE,
    ...(forText && { textLevel: level }),
  };
}

/** For legibility try one lower bit rate at this size before shrinking text, then drop sound as a last resort. */
export function retryTextVideo(source: VideoSource, previous: VideoEncodePlan, actualBytes: number): VideoEncodePlan | null {
  const level = previous.textLevel;
  if (level === undefined || !(actualBytes > 0)) return null;
  const sound = source.hasSound && previous.audioBitrate ? soundOverhead : 0;
  const adjusted = Math.floor(previous.bitrate * (VIDEO_ENCODE_TARGET_BYTES / actualBytes) * 0.95);
  if (!previous.textRetried && adjusted >= minimum(level, true) - sound) {
    return { ...previous, bitrate: adjusted, textRetried: true };
  }
  for (let next = level + 1; next < SIZES.length; next++) {
    const size = dimensions(source, next);
    if (size.height >= previous.height) continue;
    const bitrate = Math.max(minimum(next, true) - sound, Math.min(adjusted, SIZES[next]!.high));
    return { ...size, bitrate, fps: previous.fps, audioBitrate: previous.audioBitrate, textLevel: next };
  }
  return sound ? { ...previous, audioBitrate: 0, bitrate: Math.min(previous.bitrate, minimum(level, true)) } : null;
}
