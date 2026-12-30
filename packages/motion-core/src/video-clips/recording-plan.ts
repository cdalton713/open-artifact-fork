import { readRecordInput } from '../json.ts';
import { VIDEO_ENCODE_TARGET_BYTES, type VideoEncodePlan } from './encode-plan.ts';
import { MAX_RECORDING_FILES, RECORDING_SETTINGS, type RecordingSettings } from './recording.ts';

const ranges = {
  screenFps: [5, 60], screenKbps: [200, 16_000], screenPx: [480, 2304], screenMb: [16, 300],
  cameraKbps: [200, 6000], cameraPx: [240, 1080], faceKbps: [50, 2000], facePx: [120, 720], voiceKbps: [32, 192],
} as const;

export function readRecordingSettings(preferences: unknown): RecordingSettings {
  const values = readRecordInput(preferences);
  const result = { ...RECORDING_SETTINGS };
  if (values) {
    for (const key of Object.keys(ranges) as Array<keyof typeof ranges>) {
      const value = values[key];
      if (typeof value !== 'number' || !Number.isFinite(value)) continue;
      const [low, high] = ranges[key];
      result[key] = Math.max(low, Math.min(high, Math.round(value)));
    }
    result.clean = values.clean === 'on';
    result.polish = values.polish === 'on';
  }
  return result;
}

/** The reduced screen setting leaves the microphone and face untouched. */
export function lighterScreen(settings: RecordingSettings): RecordingSettings {
  return {
    ...settings,
    screenFps: Math.min(15, settings.screenFps),
    screenKbps: Math.min(1200, settings.screenKbps),
    screenPx: Math.min(1080, settings.screenPx),
  };
}

interface SourceSize {
  width: number;
  height: number;
  encodeShort?: number;
}

export function recordingSize(source: SourceSize, limit: number) {
  const { width, height } = source;
  const target = Math.min(source.encodeShort ?? limit, limit);
  const size = Math.max(Math.min(width, height), Math.max(width, height) * 9 / 16);
  const scale = Math.min(1, target / size);
  const measure = (n: number) => Math.max(2, 2 * Math.round(scale * n / 2));
  return { width: measure(width), height: measure(height) };
}

/** A native-rate recording can include a long pause on a single frame. */
export interface RecordingEncoding extends VideoEncodePlan {
  keyFrameSeconds?: number;
  singleCodec?: boolean;
  /** The first part carries the sound for the following ones as well. */
  voiceEnd?: number;
}

export interface RecordingSlice {
  start: number;
  end: number;
  encoding: RecordingEncoding;
}

interface RecordingSource extends SourceSize {
  fps: number | null;
  hasSound: boolean;
}

/** Divide the screen evenly, budget all the voice on the first file, and keep a take laid on a row in one file. */
export function recordingSlices(
  source: RecordingSource,
  kind: 'camera' | 'face' | 'screen' | 'voiceover',
  seconds: number,
  settings: RecordingSettings,
  { whole = false, room = MAX_RECORDING_FILES - 1, bytes = VIDEO_ENCODE_TARGET_BYTES } = {},
): RecordingSlice[] {
  if (!(seconds > 0 && source.width > 0 && source.height > 0 && room >= 1)) return [];
  const audioBitrate = 1000 * settings.voiceKbps;
  const available = bytes * 8 / seconds - (source.hasSound || kind === 'voiceover' ? audioBitrate : 0);
  if (!(available > 0)) return [];
  if (kind !== 'screen') {
    const camera = kind === 'camera';
    // A voiceover can be recorded separately and joined later. Leave a quarter of the picture budget free.
    const picture = kind === 'voiceover' ? available * 0.75 : available;
    const bitrate = Math.floor(Math.min(picture, 1000 * (camera ? settings.cameraKbps : settings.faceKbps)));
    if (bitrate < (camera ? 100_000 : 50_000)) return [];
    const maxSide = bitrate < 500_000 ? 360 : bitrate < 1_000_000 ? 480 : settings.cameraPx;
    const size = recordingSize(source, camera ? Math.min(maxSide, settings.cameraPx) : settings.facePx);
    const fps = Math.max(10, Math.min(30, Math.round(source.fps ?? 0) || 30));
    return [{ start: 0, end: seconds, encoding: { ...size, bitrate, audioBitrate, fps } }];
  }

  const { screenKbps, screenFps, screenPx, screenMb } = settings;
  const rate = Math.min(screenKbps * 1000, screenMb * 8 * 1024 ** 2 / seconds, whole ? Math.floor(available) : Infinity);
  const count = Math.max(1, Math.ceil(rate / available));
  if (count > Math.min(MAX_RECORDING_FILES - 1, room)) return [];
  const fps = rate < 1_500_000 ? Math.min(30, screenFps) : screenFps;
  const encoding: RecordingEncoding = {
    ...recordingSize(source, screenPx),
    bitrate: Math.floor(rate),
    fps,
    audioBitrate,
    ...(fps === 60 && { keyFrameSeconds: 2 }),
    ...(screenPx > 1080 && { singleCodec: true }),
  };
  const boundary = (at: number) => Math.round(1000 * seconds * at / count) / 1000;
  return Array.from({ length: count }, (_, index) => ({
    start: boundary(index),
    end: boundary(index + 1),
    encoding: index === 0 && count > 1 && source.hasSound ? { ...encoding, voiceEnd: seconds } : encoding,
  }));
}
