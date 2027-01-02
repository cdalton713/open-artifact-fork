/**
 * Google Gemini: pictures from its image models ("Nano Banana", `/v1beta/models/{model}:generateContent`, one picture a
 * request, reference pictures sent with it); music from Lyria (the same call, one clip a request); video clips from
 * Gemini Omni Flash (the Interactions API, `/v1beta/interactions`).
 *
 * Veo is not offered: it is shut down on the Gemini API (Veo 3.1's preview on 2026-10-22, 3.0 and 2.0 on 2026-06-30);
 * nor is Lyria RealTime (shut down on 2026-12-15). Gemini has no sound-effect model.
 */

import {
  MEDIA_MAX_IMAGES,
  MEDIA_MAX_REFERENCE_BYTES,
  type ImageRequest,
  type MediaCommandFile,
  type MediaCommandResult,
  type MediaSecondsRange,
  type MediaSourceDescription,
  type MediaSourceSettings,
  type MusicRequest,
  type VideoRequest,
} from '@openartifactsai/protocol';
import { bytesToBase64 } from '../base64.ts';
import { runClips } from '../clips.ts';
import { failureFromTask, MediaFailure } from '../failure.ts';
import { extensionOf, fromBase64, readInput, sniffImage, typeOf, writeOut, type InputFile } from '../files.ts';
import { getBytes, download, getJson, postJson, sendQuietly } from '../http.ts';
import { CANCEL_MS, secondsSince, vendorOptions, waitForTask, withHeartbeat } from '../wait.ts';
import { aspectRatio, imageModelOf, modelOf, nearest, qualityModelOf, ratioOf, tierFor, unique, wholeSeconds } from './shared.ts';
import type { MediaProvider, RunContext } from './types.ts';

export const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com';
const LABEL = 'Google Gemini';
/** Nano Banana 3 first, Google's choice for new work; `gemini-2.5-flash-image` is left out (it shuts down on 2027-03-15). */
const IMAGE_MODELS = ['gemini-nano-banana-3', 'gemini-3.1-flash-image', 'gemini-3.1-flash-lite-image', 'gemini-3-pro-image'];
/** The aspect ratios it makes. */
const ASPECTS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];
/** Why an answer holds no picture that means the model declined. */
const DECLINED = /SAFETY|PROHIBITED|BLOCK|RECITATION|SPII/;

/** Lyria: `lyria-4` (about 45 s to 5 min), `lyria-3.5` (up to about 3 min), `lyria-3-clip-preview` (a 30 s clip). */
const MUSIC_MODELS = ['lyria-4', 'lyria-3.5', 'lyria-3-clip-preview'];
const MUSIC_SECONDS: Readonly<Record<string, MediaSecondsRange>> = {
  'lyria-4': { min: 45, max: 300 },
  'lyria-3.5': { min: 10, max: 180 },
  'lyria-3-clip-preview': { min: 30, max: 30 },
};
/** Clips one music call makes at most (one request each). */
const MAX_CLIPS = 4;

/** Gemini Omni Flash (`gemini-omni-1.1-flash` is deprecated and left out). */
const VIDEO_MODELS = ['gemini-omni-1.2-flash'];
const VIDEO_ASPECTS = ['16:9', '9:16'];
/** Lowest first. */
const VIDEO_RESOLUTIONS = ['360p', '720p', '1080p', '4k'];
const VIDEO_SECONDS: MediaSecondsRange = { min: 3, max: 15 };
/** The statuses of an interaction that is still going. */
const GOING = new Set(['in_progress']);

const headersOf = (key: string | undefined): Record<string, string> => (key ? { 'x-goog-api-key': key } : {});

function caps(config: MediaSourceSettings): MediaSourceDescription {
  const model = modelOf(config, 'image', IMAGE_MODELS[0]!);
  const musicModel = modelOf(config, 'music', MUSIC_MODELS[0]!);
  const musicSeconds = MUSIC_SECONDS[musicModel];
  const videoModel = modelOf(config, 'video', VIDEO_MODELS[0]!);
  return {
    kinds: ['image', 'music', 'video'],
    label: LABEL,
    image: { references: true, transparent: false, aspects: ASPECTS, maxCount: MEDIA_MAX_IMAGES, models: unique([model, ...IMAGE_MODELS]) },
    music: { instrumental: true, ...(musicSeconds ? { seconds: { ...musicSeconds } } : {}), maxCount: MAX_CLIPS, models: unique([musicModel, ...MUSIC_MODELS]) },
    video: {
      aspects: [...VIDEO_ASPECTS],
      resolutions: [...VIDEO_RESOLUTIONS],
      seconds: { ...VIDEO_SECONDS },
      firstFrame: false,
      // One picture in the input is a reference: the model decides how to use it.
      references: true,
      maxReferences: 1,
      // It always makes a sound track.
      audio: true,
      silent: false,
      models: unique([videoModel, ...VIDEO_MODELS]),
    },
  };
}

interface Part {
  text?: string;
  inlineData?: { mimeType?: string; data?: string };
  inline_data?: { mime_type?: string; data?: string };
}
interface GenerateAnswer {
  candidates?: { content?: { parts?: Part[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
}

/** The aspect ratio to ask for: the request's, else the nearest it makes; none when the request names none. */
function aspectFor(request: ImageRequest): string | undefined {
  if (request.aspect && ASPECTS.includes(request.aspect)) return request.aspect;
  const ratio = ratioOf(request);
  return ratio === null ? undefined : nearest(ratio, ASPECTS, aspectRatio);
}

async function image(request: ImageRequest, ctx: RunContext): Promise<MediaCommandResult> {
  const model = imageModelOf(ctx.config, request.quality, IMAGE_MODELS[0]!);
  if (request.background === 'transparent') throw new MediaFailure('unsupported', `${ctx.label} cannot make a transparent background.`);
  const references: InputFile[] = [];
  for (const name of request.references ?? []) references.push(await readInput(ctx.inputs, name, MEDIA_MAX_REFERENCE_BYTES, 'references'));
  const count = Math.min(request.count ?? 1, MEDIA_MAX_IMAGES);
  const aspect = aspectFor(request);
  const { imageConfig: ownImageConfig, ...ownConfig } = ctx.options as { imageConfig?: Record<string, unknown> } & Record<string, unknown>;
  const imageConfig = { ...(ownImageConfig && typeof ownImageConfig === 'object' ? ownImageConfig : {}), ...(aspect ? { aspectRatio: aspect } : {}) };
  const body = {
    contents: [
      {
        role: 'user',
        parts: [{ text: request.prompt }, ...references.map((r) => ({ inline_data: { mime_type: r.mime, data: bytesToBase64(r.bytes) } }))],
      },
    ],
    generationConfig: { ...ownConfig, responseModalities: ['IMAGE'], ...(Object.keys(imageConfig).length ? { imageConfig } : {}) },
  };
  const url = `${ctx.baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const headers: Record<string, string> = ctx.key ? { 'x-goog-api-key': ctx.key } : {};
  const files: MediaCommandFile[] = [];
  // One picture a request: as many requests as pictures asked for.
  while (files.length < count) {
    const answer = await postJson<GenerateAnswer>(url, headers, body, ctx.label);
    const candidate = answer.candidates?.[0];
    const pictures = (candidate?.content?.parts ?? [])
      .map((part) => (part.inlineData ? { mime: part.inlineData.mimeType, data: part.inlineData.data } : part.inline_data ? { mime: part.inline_data.mime_type, data: part.inline_data.data } : null))
      .filter((p): p is { mime: string | undefined; data: string | undefined } => !!p && typeof p.data === 'string' && !!p.data);
    if (!pictures.length) {
      const reason = answer.promptFeedback?.blockReason ?? candidate?.finishReason ?? '';
      if (DECLINED.test(reason)) throw new MediaFailure('refused', `${ctx.label} declined to make the picture (${reason}).`);
      throw new MediaFailure('upstream_error', `${ctx.label} answered no picture${reason ? ` (${reason})` : ''}.`);
    }
    for (const picture of pictures) {
      if (files.length >= count) break;
      const bytes = fromBase64(picture.data, ctx.label, 'picture');
      const mime = sniffImage(bytes) ?? (picture.mime?.startsWith('image/') ? picture.mime : 'image/png');
      files.push({ path: await writeOut(ctx.outDir, `image-${files.length + 1}.${extensionOf(mime, 'png')}`, bytes), mime });
    }
    if (count > 1) ctx.progress({ done: files.length, total: count });
  }
  return { files, model };
}

/** The first part of an answer that holds inline data. */
function inlineOf(parts: readonly Part[] | undefined): { mime: string | undefined; data: string } | null {
  for (const part of parts ?? []) {
    const inline = part.inlineData ? { mime: part.inlineData.mimeType, data: part.inlineData.data } : part.inline_data ? { mime: part.inline_data.mime_type, data: part.inline_data.data } : null;
    if (inline && typeof inline.data === 'string' && inline.data) return { mime: inline.mime, data: inline.data };
  }
  return null;
}

/**
 * The music prompt as Lyria is sent it: it takes no length and no "instrumental" field, so both are said in the
 * prompt's own words.
 */
function musicPrompt(request: MusicRequest, model: string): string {
  const range = MUSIC_SECONDS[model];
  const parts = [request.prompt.trim()];
  if (request.seconds !== undefined && !(range && range.min === range.max)) {
    const seconds = range ? wholeSeconds(request.seconds, range) : Math.max(1, Math.round(request.seconds));
    parts.push(`About ${seconds} seconds long.`);
  }
  if (request.instrumental === true) parts.push('Instrumental only, no vocals.');
  return parts.join(' ');
}

/** Music from Lyria: one request a clip; the audio in the answer's inline data (its type read from its bytes). */
async function music(request: MusicRequest, ctx: RunContext): Promise<MediaCommandResult> {
  const model = modelOf(ctx.config, 'music', MUSIC_MODELS[0]!);
  const own = vendorOptions(ctx.options);
  const body = { contents: [{ parts: [{ text: musicPrompt(request, model) }] }], ...(Object.keys(own).length ? { generationConfig: own } : {}) };
  const url = `${ctx.baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  return runClips(
    'music',
    request.count ?? 1,
    model,
    async () => {
      const answer = await postJson<GenerateAnswer>(url, headersOf(ctx.key), body, ctx.label, ctx.signal);
      const candidate = answer.candidates?.[0];
      // Lyrics may come as text parts: only the audio is kept.
      const audio = inlineOf(candidate?.content?.parts);
      if (!audio) {
        const reason = answer.promptFeedback?.blockReason ?? candidate?.finishReason ?? '';
        if (DECLINED.test(reason)) throw new MediaFailure('refused', `${ctx.label} declined to make the music (${reason}).`);
        throw new MediaFailure('upstream_error', `${ctx.label} answered no audio${reason ? ` (${reason})` : ''}.`);
      }
      const bytes = fromBase64(audio.data, ctx.label, 'audio');
      return { bytes, mime: typeOf(bytes, audio.mime, 'audio', 'audio/mpeg') };
    },
    ctx,
  );
}

interface ContentItem {
  type?: string;
  mime_type?: string;
  data?: string;
  uri?: string;
}
interface Interaction {
  id?: string;
  status?: string;
  steps?: { type?: string; content?: ContentItem | ContentItem[] }[];
  errors?: ({ code?: string | number; message?: string } | string)[];
}

/** The video an interaction made: in a `model_output` step, a content item of type `video`. */
function videoOf(interaction: Interaction): ContentItem | null {
  for (const step of [...(interaction.steps ?? [])].reverse()) {
    if (step?.type !== 'model_output') continue;
    const items = Array.isArray(step.content) ? step.content : step.content ? [step.content] : [];
    const video = items.find((item) => item?.type === 'video' && ((typeof item.data === 'string' && item.data) || (typeof item.uri === 'string' && item.uri)));
    if (video) return video;
  }
  return null;
}

/** An interaction that ended without a video, as a failure: its errors' code and message. */
function interactionFailure(interaction: Interaction, label: string): MediaFailure {
  const first = interaction.errors?.[0];
  const code = typeof first === 'object' && first && first.code !== undefined ? String(first.code) : undefined;
  const message = typeof first === 'string' ? first : typeof first === 'object' && first && typeof first.message === 'string' ? first.message : undefined;
  const status = interaction.status ?? 'no status';
  return failureFromTask(code, message, label, status === 'completed' ? 'the interaction answered no video.' : `the interaction ended ${status}, without a video.`);
}

/** A clip from Gemini Omni Flash: one interaction, answered at once or asked after until it is done. */
async function video(request: VideoRequest, ctx: RunContext): Promise<MediaCommandResult> {
  const start = Date.now();
  const model = qualityModelOf(ctx.config, 'video', request.quality, VIDEO_MODELS[0]!);
  const reference = request.references?.[0] ? await readInput(ctx.inputs, request.references[0], MEDIA_MAX_REFERENCE_BYTES, 'references') : null;
  const ratio = ratioOf(request);
  const format: Record<string, string> = { type: 'video' };
  if (request.seconds !== undefined) format.duration = `${wholeSeconds(request.seconds, VIDEO_SECONDS)}s`;
  if (ratio !== null) format.aspect_ratio = nearest(ratio, VIDEO_ASPECTS, aspectRatio);
  format.resolution = tierFor(request.size, request.quality, VIDEO_RESOLUTIONS);
  const input = reference
    ? [
        { type: 'text', text: request.prompt },
        { type: 'image', data: bytesToBase64(reference.bytes), mime_type: sniffImage(reference.bytes) ?? reference.mime },
      ]
    : request.prompt;
  const body = { ...vendorOptions(ctx.options), model, input, response_format: format };
  // Pin the Interactions response shape read by videoOf across creation, polling and cancellation.
  const headers = { ...headersOf(ctx.key), 'Api-Revision': '2026-05-20' };
  const base = `${ctx.baseUrl}/v1beta/interactions`;
  const note = (): string => `waiting for ${ctx.label} (${model})`;
  return withHeartbeat(
    ctx,
    () => ({ done: secondsSince(start), note: note() }),
    async () => {
      let interaction = await postJson<Interaction>(base, headers, body, ctx.label, ctx.signal);
      if (interaction.status && GOING.has(interaction.status)) {
        const id = interaction.id;
        if (typeof id !== 'string' || !id) throw new MediaFailure('upstream_error', `${ctx.label} answered an interaction without an id.`);
        const at = `${base}/${encodeURIComponent(id)}`;
        interaction = await waitForTask<Interaction>(
          ctx,
          {
            async check(signal) {
              const now = await getJson<Interaction>(at, headers, ctx.label, signal);
              return now.status && GOING.has(now.status) ? { note: now.status } : { done: now };
            },
            cancel: () => sendQuietly(`${at}/cancel`, { method: 'POST', headers }, CANCEL_MS),
          },
          start,
          'the clip',
        );
      }
      const item = interaction.status === 'completed' || !interaction.status ? videoOf(interaction) : null;
      if (!item) throw interactionFailure(interaction, ctx.label);
      let bytes: Uint8Array;
      let said = item.mime_type;
      if (typeof item.data === 'string' && item.data) bytes = fromBase64(item.data, ctx.label, 'video');
      else {
        // A file the vendor keeps: asked for with the key only at the vendor's own address.
        const uri = absoluteUrl(item.uri!, ctx.baseUrl);
        const own = sameOrigin(uri, ctx.baseUrl);
        const got = own ? await getBytes(uri, headersOf(ctx.key), ctx.label, ctx.signal) : await download(uri, ctx.label, ctx.signal);
        bytes = got.bytes;
        said ??= got.type;
      }
      if (!bytes.length) throw new MediaFailure('upstream_error', `${ctx.label} answered no video.`);
      const mime = typeOf(bytes, said, 'video', 'video/mp4');
      const path = await writeOut(ctx.outDir, `video-1.${extensionOf(mime, 'mp4')}`, bytes);
      const file: MediaCommandFile = { path, mime };
      return { files: [file], model };
    },
  );
}

/** `url` made absolute against `base` (a vendor may answer a path). */
function absoluteUrl(url: string, base: string): string {
  try {
    return new URL(url, `${base}/`).href;
  } catch {
    return url;
  }
}

/** Whether `url` is at the same scheme, host and port as `base`. */
function sameOrigin(url: string, base: string): boolean {
  try {
    return new URL(url).origin === new URL(base).origin;
  } catch {
    return false;
  }
}

export const gemini: MediaProvider = {
  info: {
    provider: 'gemini',
    label: LABEL,
    kinds: ['image', 'music', 'video'],
    key: true,
    keyEnv: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    baseUrl: GEMINI_BASE_URL,
    keyUrl: 'https://aistudio.google.com/apikey',
    models: { image: IMAGE_MODELS, music: MUSIC_MODELS, video: VIDEO_MODELS },
  },
  defaultBaseUrl: GEMINI_BASE_URL,
  needsKey: true,
  caps,
  image,
  music,
  video,
};
