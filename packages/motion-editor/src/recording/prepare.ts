import { lighterScreen, recordingSlices, type RecordedFile, type RecordingSettings } from '@openartifactsai/motion-core';
import { VideoPartError, convertVideoPart, readVideoFile } from '@openartifactsai/motion-export';
import type { CapturedTake } from './capture.ts';

export interface MadeFile extends RecordedFile {
  bytes: Uint8Array<ArrayBuffer>;
  sound: boolean;
  url: string | null;
}

export interface Made {
  parts: Array<MadeFile & { at: number }>;
  face: MadeFile | null;
}

interface Destination {
  signal: AbortSignal;
  available: number;
  whole: boolean;
  progress: (value: number) => void;
}

const videoTools = { readVideoFile, convertVideoPart };

/** Finish a complete set before publishing it. A retry must not splice parts of two different sizes into one recording. */
export async function encodeTake(
  take: CapturedTake,
  settings: RecordingSettings,
  destination: Destination,
  tools = videoTools,
): Promise<Made> {
  const { signal, whole, available, progress } = destination;
  const inputs = take.parts.map<{ file: Blob; at: number; seconds: number; kind: CapturedTake['shows'] | 'face' }>(({ file, at }, index) => ({
    file, at, kind: take.shows, seconds: (take.parts[index + 1]?.at ?? take.seconds) - at,
  }));
  if (take.face) inputs.push({ file: take.face, at: 0, kind: 'face', seconds: take.seconds });
  const sources = await Promise.all(inputs.map((item) => tools.readVideoFile(item.file, { longest: true, signal })));
  signal.throwIfAborted();

  async function prepare(config: RecordingSettings): Promise<Made> {
    const result: Made = { parts: [], face: null };
    const slices = inputs.flatMap(({ file, at, seconds, kind }, index) => {
      const facts = sources[index]!;
      const room = available - inputs.length + 1;
      const segments = recordingSlices(facts, kind, seconds, config, { whole, room });
      if (!segments.length) throw new VideoPartError('too-large');
      const microphone = kind === 'face' ? take.voice === 'face' : take.voice === 'part' && index === 0;
      return segments.map((slice) => ({ file, kind, at, facts, microphone, slice }));
    });
    if (slices.length > available) throw new VideoPartError('too-large');
    for (const [index, { file, kind, at, facts, microphone, slice }] of slices.entries()) {
      signal.throwIfAborted();
      const { start, end, encoding } = slice;
      const part = await tools.convertVideoPart(file, {
        start, end, signal,
        facts: start === 0 ? facts : { ...facts, hasSound: false },
        recording: encoding,
        voiceCleanup: microphone && !take.screenSound && config.clean,
        voicePolish: config.polish,
        onProgress: (value) => progress((index + value) / slices.length),
      });
      signal.throwIfAborted();
      const made = { bytes: part.bytes, sound: part.sound, w: part.width, h: part.height, dur: Math.round(1000 * (end - start)) / 1000, url: null };
      if (kind === 'face') result.face = made;
      else result.parts.push({ ...made, at: at + start });
    }
    return result;
  }

  try {
    return await prepare(settings);
  } catch (error) {
    signal.throwIfAborted();
    if (take.shows !== 'screen' || !(error instanceof VideoPartError) || !['failed', 'too-large'].includes(error.problem)) throw error;
    const reduced = lighterScreen(settings);
    if (reduced.screenPx === settings.screenPx && reduced.screenKbps === settings.screenKbps && reduced.screenFps === settings.screenFps) throw error;
    return prepare(reduced);
  }
}
