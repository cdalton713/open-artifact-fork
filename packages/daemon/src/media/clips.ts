/**
 * The gateway's part for music, sound effects and video clips: what a source may leave out, the pictures a video call
 * takes, the files that come back and what a call is counted in. The media service calls these for those kinds and
 * keeps everything else (the source, the limits, the run) shared.
 */

import {
  MEDIA_MAX_REFERENCE_BYTES,
  mediaExtension,
  videoInfo,
  type MediaClip,
  type MediaCommandFile,
  type MediaCommandInput,
  type MediaCommandResult,
  type MediaRequest,
  type MediaSourceDescription,
  type MediaUnits,
  type MediaVideo,
  type MusicRequest,
  type MusicResult,
  type SfxRequest,
  type SfxResult,
  type VideoRequest,
  type VideoResult,
} from '@openartifactsai/protocol';
import { MediaFailure } from './command.ts';
import type { MediaInputFile } from './service.ts';

/** A music, sound-effect or video request. */
export type ClipRequest = MusicRequest | SfxRequest | VideoRequest;
/** Its answer. */
export type ClipResult = MusicResult | SfxResult | VideoResult;

/** Whether a request is one of the kinds this file answers for. */
export const isClipRequest = (request: MediaRequest): request is ClipRequest => request.kind === 'music' || request.kind === 'sfx' || request.kind === 'video';

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** The request without what it only wishes and the source cannot do: a silent clip from a source that always makes sound. */
export function degradeClip(request: ClipRequest, description: MediaSourceDescription): ClipRequest {
  if (request.kind !== 'video') return { ...request };
  const out: VideoRequest = { ...request };
  if (out.audio === false && description.video?.silent !== true) delete out.audio;
  if (out.aspect && description.video?.aspects?.length && !description.video.aspects.includes(out.aspect)) {
    // The nearest aspect it makes, by the ratio's distance.
    const ratio = (aspect: string): number => {
      const [w, h] = aspect.split(':').map(Number);
      return w && h ? Math.log(w / h) : 0;
    };
    const want = ratio(out.aspect);
    out.aspect = [...description.video.aspects].sort((a, b) => Math.abs(ratio(a) - want) - Math.abs(ratio(b) - want))[0]!;
  }
  return out;
}

/** The pictures a video call names, found and checked, named as the command is told them (`first-frame`, `reference-1`, …). */
export async function clipInputs(request: ClipRequest, input: (ref: string) => Promise<MediaInputFile>): Promise<MediaCommandInput[]> {
  if (request.kind !== 'video') return [];
  const list: MediaCommandInput[] = [];
  const picture = async (ref: string, field: string, name: string): Promise<void> => {
    const file = await input(ref);
    if (!file.mime.startsWith('image/')) throw new MediaFailure('invalid_request', `${field}: ${ref} is ${file.mime}, not a picture.`);
    if (file.bytes > MEDIA_MAX_REFERENCE_BYTES) throw new MediaFailure('invalid_request', `${field}: the picture is more than ${MEDIA_MAX_REFERENCE_BYTES / 1e6} MB.`);
    list.push({ name, path: file.path, mime: file.mime });
  };
  if (request.firstFrame) await picture(request.firstFrame, 'firstFrame', 'first-frame');
  for (const [i, ref] of (request.references ?? []).entries()) await picture(ref, `references[${i}]`, `reference-${i + 1}`);
  return list;
}

/** The request as the command gets it: its pictures by their input names. */
export function namedClip(request: ClipRequest): ClipRequest {
  if (request.kind !== 'video') return request;
  const out: VideoRequest = { ...request };
  if (out.firstFrame) out.firstFrame = 'first-frame';
  if (out.references?.length) out.references = out.references.map((_, i) => `reference-${i + 1}`);
  return out;
}

/** A file the command made, read and measured by the service. */
export interface MadeFile {
  path: string;
  mime: string;
  bytes: Buffer;
  dur?: number;
  w?: number;
  h?: number;
}

/** What {@link finishClips} needs of the service. */
export interface ClipFinish {
  label: string;
  model: string;
  /** Reads and measures one file the command made, as `audio` or `video`. */
  made(file: MediaCommandFile, want: 'audio' | 'video'): MadeFile;
  /** Keeps it as one of the artifact's uploads; answers its reference. */
  store(file: { path: string; mime: string; name: string }): Promise<string>;
  /** Keeps how it was made. */
  keep(ref: string): void;
}

/** The answer to a music, sound-effect or video call: its files stored in the artifact and measured. */
export async function finishClips(request: ClipRequest, result: MediaCommandResult, o: ClipFinish): Promise<ClipResult> {
  const files = Array.isArray(result.files) ? result.files : [];
  if (request.kind === 'video') {
    const videos: MediaVideo[] = [];
    for (const [i, file] of files.entries()) {
      const made = o.made(file, 'video');
      const ref = await o.store({ path: made.path, mime: made.mime, name: `video-${i + 1}.${mediaExtension(made.mime, 'mp4')}` });
      const info = videoInfo(made.bytes);
      videos.push({ ref, mime: made.mime, w: made.w ?? 0, h: made.h ?? 0, dur: made.dur ?? 0, bytes: made.bytes.length, ...(info ? { audio: info.audio } : {}) });
      o.keep(ref);
    }
    if (!videos.length) throw new MediaFailure('upstream_error', `${o.label} made no video.`);
    return { videos, model: o.model, ...(typeof result.revisedPrompt === 'string' && result.revisedPrompt ? { revisedPrompt: result.revisedPrompt.slice(0, 4000) } : {}) };
  }
  const count = request.count ?? 1;
  const stem = request.kind === 'music' ? 'music' : 'sound';
  const clips: MediaClip[] = [];
  for (const file of files) {
    const made = o.made(file, 'audio');
    const n = typeof file.n === 'number' && Number.isInteger(file.n) && file.n >= 1 && file.n <= count && !clips.some((c) => c.n === file.n) ? file.n : clips.length + 1;
    const ref = await o.store({ path: made.path, mime: made.mime, name: `${stem}-${n}.${mediaExtension(made.mime)}` });
    clips.push({ n, ref, mime: made.mime, dur: made.dur ?? 0, bytes: made.bytes.length });
    o.keep(ref);
  }
  clips.sort((a, b) => a.n - b.n);
  const failed = Array.isArray(result.failed)
    ? result.failed.filter((f) => isRecord(f) && typeof f.n === 'number').map((f) => ({ n: f.n, code: String(f.code ?? 'upstream_error').slice(0, 40), message: String(f.message ?? '').slice(0, 500) }))
    : [];
  if (!clips.length) throw new MediaFailure('upstream_error', failed[0]?.message ? `${o.label}: ${failed[0].message}` : `${o.label} made no ${request.kind === 'music' ? 'music' : 'sound'}.`);
  return { clips, model: o.model, ...(failed.length ? { failed } : {}) };
}

/** What a music, sound-effect or video call is counted in: seconds made, and a video's frame pixels. */
export function clipUnits(result: ClipResult): MediaUnits {
  const round = (n: number): number => Math.round(n * 100) / 100;
  if ('videos' in result) {
    return { seconds: round(result.videos.reduce((sum, v) => sum + v.dur, 0)), pixels: result.videos.reduce((sum, v) => sum + v.w * v.h, 0) };
  }
  return { seconds: round(result.clips.reduce((sum, c) => sum + c.dur, 0)) };
}
