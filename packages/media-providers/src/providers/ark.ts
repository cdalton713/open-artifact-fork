/**
 * Volcengine Ark: video clips from Seedance (`/contents/generations/tasks`). A clip is a task: created, asked after
 * until it succeeds, then downloaded from the link it answers (without the key). Pictures go as data URLs: the first
 * frame (`role: "first_frame"`) and one picture to follow (`role: "reference_image"`). Ark has no music or
 * sound-effect API here.
 */

import { MEDIA_MAX_REFERENCE_BYTES, type MediaCommandResult, type MediaSecondsRange, type MediaSourceDescription, type MediaSourceSettings, type VideoRequest } from '@openartifactsai/protocol';
import { bytesToBase64 } from '../base64.ts';
import { failureFromTask, MediaFailure } from '../failure.ts';
import { extensionOf, readInput, sniffImage, typeOf, writeOut, type InputFile } from '../files.ts';
import { download, getJson, postJson, sendQuietly } from '../http.ts';
import { CANCEL_MS, secondsSince, vendorOptions, waitForTask, withHeartbeat } from '../wait.ts';
import { aspectRatio, modelOf, nearest, qualityModelOf, ratioOf, tierFor, unique, wholeSeconds } from './shared.ts';
import type { MediaProvider, RunContext } from './types.ts';

export const ARK_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3';
const LABEL = 'Volcengine Ark';

/** Seedance 2.0 first (the default), then 2.5 and 2.6. An endpoint id (`ep-…`) is a model too. */
const VIDEO_MODELS = ['doubao-seedance-2-0-260128', 'doubao-seedance-2-5-260628', 'doubao-seedance-2-6-261215'];
/** The ratios it makes (besides `adaptive`). */
const ASPECTS = ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9'];

/** What a model makes: its resolutions (lowest first) and seconds. */
interface ModelCaps {
  resolutions: string[];
  seconds: MediaSecondsRange;
}
const MODEL_CAPS: Readonly<Record<string, ModelCaps>> = {
  'doubao-seedance-2-0-260128': { resolutions: ['480p', '720p', '1080p'], seconds: { min: 4, max: 15 } },
  'doubao-seedance-2-5-260628': { resolutions: ['480p', '720p', '1080p'], seconds: { min: 4, max: 30 } },
  'doubao-seedance-2-6-261215': { resolutions: ['720p', '1080p'], seconds: { min: 4, max: 30 } },
};
/** A model it does not know (an endpoint id): what every model above makes. */
const ANY_MODEL: ModelCaps = { resolutions: ['720p', '1080p'], seconds: { min: 4, max: 15 } };
const capsOfModel = (model: string): ModelCaps => MODEL_CAPS[model] ?? ANY_MODEL;

/** The picture types a data URL may carry. */
const PICTURE_TYPES: Readonly<Record<string, string>> = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/jpg': 'jpeg', 'image/webp': 'webp' };

const authOf = (key: string | undefined): Record<string, string> => (key ? { authorization: `Bearer ${key}` } : {});

function caps(config: MediaSourceSettings): MediaSourceDescription {
  const model = modelOf(config, 'video', VIDEO_MODELS[0]!);
  const own = capsOfModel(model);
  return {
    kinds: ['video'],
    label: LABEL,
    video: {
      aspects: [...ASPECTS],
      resolutions: [...own.resolutions],
      seconds: { ...own.seconds },
      firstFrame: true,
      references: true,
      // How many it takes is not documented: one is safe.
      maxReferences: 1,
      audio: true,
      silent: true,
      models: unique([model, ...VIDEO_MODELS]),
    },
  };
}

/** A picture as a data URL (`data:image/png;base64,…`): PNG, JPEG or WebP. */
function dataUrlOf(picture: InputFile, what: string): string {
  const type = sniffImage(picture.bytes) ?? picture.mime.split(';')[0]!.trim().toLowerCase();
  const format = PICTURE_TYPES[type];
  if (!format) throw new MediaFailure('invalid_request', `${what}: a PNG, JPEG or WebP picture (this one is ${type || 'of no known type'}).`);
  return `data:image/${format};base64,${bytesToBase64(picture.bytes)}`;
}

interface Task {
  id?: string;
  status?: string;
  content?: { video_url?: string };
  error?: { code?: string; message?: string } | null;
  usage?: { completion_tokens?: number };
}

/** The statuses of a task that is still going. */
const GOING = new Set(['queued', 'running']);

async function video(request: VideoRequest, ctx: RunContext): Promise<MediaCommandResult> {
  const start = Date.now();
  const model = qualityModelOf(ctx.config, 'video', request.quality, VIDEO_MODELS[0]!);
  const own = capsOfModel(model);
  const content: Record<string, unknown>[] = [{ type: 'text', text: request.prompt }];
  if (request.firstFrame) {
    const picture = await readInput(ctx.inputs, request.firstFrame, MEDIA_MAX_REFERENCE_BYTES, 'firstFrame');
    content.push({ type: 'image_url', image_url: { url: dataUrlOf(picture, 'firstFrame') }, role: 'first_frame' });
  }
  for (const name of request.references ?? []) {
    const picture = await readInput(ctx.inputs, name, MEDIA_MAX_REFERENCE_BYTES, 'references');
    content.push({ type: 'image_url', image_url: { url: dataUrlOf(picture, 'references') }, role: 'reference_image' });
  }
  const ratio = ratioOf(request);
  const body = {
    ...vendorOptions(ctx.options),
    model,
    content,
    resolution: tierFor(request.size, request.quality, own.resolutions),
    ...(ratio !== null ? { ratio: nearest(ratio, ASPECTS, aspectRatio) } : {}),
    ...(request.seconds !== undefined ? { duration: wholeSeconds(request.seconds, own.seconds) } : {}),
    // It makes a sound track unless told not to.
    ...(request.audio === false ? { generate_audio: false } : {}),
    watermark: false,
  };
  const headers = authOf(ctx.key);
  const tasks = `${ctx.baseUrl}/contents/generations/tasks`;
  return withHeartbeat(
    ctx,
    () => ({ done: secondsSince(start), note: `waiting for ${ctx.label} (${model})` }),
    async () => {
      const created = await postJson<Task>(tasks, headers, body, ctx.label, ctx.signal);
      const id = created.id;
      if (typeof id !== 'string' || !id) throw new MediaFailure('upstream_error', `${ctx.label} answered a task without an id.`);
      const at = `${tasks}/${encodeURIComponent(id)}`;
      const task = await waitForTask<Task>(
        ctx,
        {
          async check(signal) {
            const now = await getJson<Task>(at, headers, ctx.label, signal);
            return now.status && GOING.has(now.status) ? { note: now.status } : { done: now };
          },
          // A queued task is cancelled; a running one cannot be, which is asked all the same.
          cancel: () => sendQuietly(at, { method: 'DELETE', headers }, CANCEL_MS),
        },
        start,
        'the clip',
      );
      if (task.status !== 'succeeded') {
        const why = task.status === 'expired' ? 'the task expired before it was made.' : task.status === 'cancelled' ? 'the task was cancelled.' : `the task ended ${task.status ?? 'without a status'}.`;
        throw failureFromTask(task.error?.code, task.error?.message, ctx.label, why);
      }
      const link = task.content?.video_url;
      if (typeof link !== 'string' || !link) throw new MediaFailure('upstream_error', `${ctx.label} answered no video.`);
      if (typeof task.usage?.completion_tokens === 'number') ctx.log(`task ${id}: ${task.usage.completion_tokens} tokens`);
      // The link is another host's: downloaded without the key.
      const { bytes, type } = await download(link, ctx.label, ctx.signal);
      if (!bytes.length) throw new MediaFailure('upstream_error', `${ctx.label} answered an empty video.`);
      const mime = typeOf(bytes, type, 'video', 'video/mp4');
      const path = await writeOut(ctx.outDir, `video-1.${extensionOf(mime, 'mp4')}`, bytes);
      return { files: [{ path, mime }], model };
    },
  );
}

export const ark: MediaProvider = {
  info: {
    provider: 'ark',
    label: LABEL,
    kinds: ['video'],
    key: true,
    keyEnv: ['ARK_API_KEY'],
    baseUrl: ARK_BASE_URL,
    models: { video: VIDEO_MODELS },
  },
  defaultBaseUrl: ARK_BASE_URL,
  needsKey: true,
  caps,
  video,
};
