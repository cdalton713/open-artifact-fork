/**
 * OpenAI, and servers that answer the same API (`baseUrl`): speech, transcripts (`/audio/transcriptions`) and pictures
 * (`/images/generations`, `/images/edits` with reference pictures).
 *
 * Speech on OpenAI itself goes through the Realtime API (`gpt-realtime-…`, see `openai-realtime.ts`): its
 * `/audio/speech` models shut down on 2027-01-06. Another server (`baseUrl`) is asked at `/audio/speech`, the API many
 * services and local servers copy; so is any model of OpenAI's that is not a realtime one, while it lasts.
 * Transcripts on OpenAI itself default to `gpt-transcribe`, which gives the text alone; `whisper-1` gives sentence and
 * word times until it shuts down on 2027-02-26.
 */

import {
  MEDIA_MAX_REFERENCE_BYTES,
  MEDIA_MAX_TRANSCRIPT_BYTES,
  type ImageRequest,
  type MediaCommandFile,
  type MediaCommandResult,
  type MediaKind,
  type MediaSourceDescription,
  type MediaSourceSettings,
  type MediaVoice,
  type MediaWord,
  type SpeechRequest,
  type TranscriptRequest,
  type TranscriptSegment,
} from '@openartifactsai/protocol';
import { assignWords, languageTag, ms, primaryLanguage } from '../audio.ts';
import { MediaFailure } from '../failure.ts';
import { extensionOf, fromBase64, readInput, sniffImage, writeOut, type InputFile } from '../files.ts';
import { download, hostOf, postForm, postJson, postJsonForBytes } from '../http.ts';
import { isRealtimeModel, OPENAI_REALTIME_VOICES, REALTIME_DEFAULT_VOICE, realtimeSpeech } from './openai-realtime.ts';
import { blobOf, formValue, imageModelOf, modelOf, nearest, ratioOf, sizeRatio, unique } from './shared.ts';
import type { MediaProvider, RunContext, SpeechPlan } from './types.ts';

export const OPENAI_BASE_URL = 'https://api.openai.com/v1';
const LABEL = 'OpenAI';

/** The voices of the `/audio/speech` models, and of the servers that copy that API. */
export const OPENAI_VOICES: readonly string[] = Object.freeze(['alloy', 'ash', 'ballad', 'cedar', 'coral', 'echo', 'fable', 'marin', 'nova', 'onyx', 'sage', 'shimmer', 'verse']);
/** Speech on OpenAI itself: the realtime models. */
const SPEECH_MODELS = ['gpt-realtime-2.1-mini', 'gpt-realtime-2.1'];
/** Speech on another server: the names a server that answers `/audio/speech` usually takes. */
const COMPATIBLE_SPEECH_MODELS = ['gpt-4o-mini-tts', 'tts-1', 'tts-1-hd'];
/** Transcripts on OpenAI itself: `gpt-transcribe` (the text alone), then `whisper-1` (with times, until 2027-02-26). */
const TRANSCRIPT_MODELS = ['gpt-transcribe', 'whisper-1'];
/** Transcripts on another server: the name a Whisper server usually takes. */
const COMPATIBLE_TRANSCRIPT_MODELS = ['whisper-1'];
/** Flare: fast everyday pictures; Sunburst: finer detail. */
const IMAGE_MODELS = ['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst'];
const DEFAULT_VOICE = 'alloy';

/** Both the advertised aspects and the size sent to the service must include the wide formats. */
const GPT_IMAGE_SIZES = ['1024x1024', '1536x1024', '1024x1536'];
const WIDE_SIZES = [...GPT_IMAGE_SIZES, '1536x864', '864x1536'];
const supportsWide = (model: string): boolean => /^gpt-image-2\.[5-9]/.test(model) || /^doubao-seedream-5-(?:0-(?:flash|pro)|5)(?:-\d{6})?$/.test(model);
const DALLE3_SIZES = ['1024x1024', '1792x1024', '1024x1792'];

/** OpenAI itself (no `baseUrl`, or OpenAI's own), not a server that copies its API. */
const isOpenAI = (baseUrl: string | undefined): boolean => !baseUrl || hostOf(baseUrl) === 'api.openai.com';
const speechModels = (baseUrl: string | undefined): string[] => (isOpenAI(baseUrl) ? SPEECH_MODELS : COMPATIBLE_SPEECH_MODELS);
const transcriptModels = (baseUrl: string | undefined): string[] => (isOpenAI(baseUrl) ? TRANSCRIPT_MODELS : COMPATIBLE_TRANSCRIPT_MODELS);

const voicesOf = (ids: readonly string[]): MediaVoice[] => ids.map((id) => ({ id, name: id[0]!.toUpperCase() + id.slice(1) }));
/** `tts-1` and `tts-1-hd` take no `instructions`. */
const takesInstructions = (model: string): boolean => !/^tts-1(?:-|$)/.test(model);
/** Only `whisper-1` answers segments and words (`verbose_json`); `gpt-transcribe` answers the text alone. */
const givesTimes = (model: string): boolean => /^whisper/.test(model);
const isDalle = (model: string): boolean => /^dall-e/.test(model);

const authOf = (key: string | undefined): Record<string, string> => (key ? { authorization: `Bearer ${key}` } : {});

function caps(config: MediaSourceSettings): MediaSourceDescription {
  const speechModel = modelOf(config, 'speech', speechModels(config.baseUrl)[0]!);
  const transcriptModel = modelOf(config, 'transcript', transcriptModels(config.baseUrl)[0]!);
  const imageModel = modelOf(config, 'image', IMAGE_MODELS[0]!);
  const dalle = isDalle(imageModel);
  const realtime = isRealtimeModel(speechModel);
  const timed = givesTimes(transcriptModel);
  return {
    kinds: ['speech', 'transcript', 'image'],
    label: LABEL,
    speech: {
      voices: voicesOf(realtime ? OPENAI_REALTIME_VOICES : OPENAI_VOICES),
      defaultVoice: config.speech?.voice ?? (realtime ? REALTIME_DEFAULT_VOICE : DEFAULT_VOICE),
      timestamps: false,
      // The Realtime API answers 24 kHz PCM, made into WAV.
      formats: realtime ? ['wav'] : ['wav', 'mp3'],
      instructions: realtime || takesInstructions(speechModel),
      models: unique([speechModel, ...speechModels(config.baseUrl)]),
    },
    transcript: { words: timed, segments: timed, models: unique([transcriptModel, ...transcriptModels(config.baseUrl)]) },
    image: {
      references: !dalle,
      transparent: !dalle,
      aspects: dalle ? ['1:1', '7:4', '4:7'] : supportsWide(imageModel) ? ['1:1', '3:2', '2:3', '16:9', '9:16'] : ['1:1', '3:2', '2:3'],
      maxCount: 4,
      models: unique([imageModel, ...IMAGE_MODELS]),
    },
  };
}

async function speech(request: SpeechRequest, ctx: RunContext): Promise<SpeechPlan> {
  const model = modelOf(ctx.config, 'speech', speechModels(ctx.config.baseUrl)[0]!);
  const realtime = isRealtimeModel(model);
  const voice = request.voice ?? (typeof ctx.config.speech?.voice === 'string' ? ctx.config.speech.voice : realtime ? REALTIME_DEFAULT_VOICE : DEFAULT_VOICE);
  if (realtime) return realtimeSpeech(request, ctx, model, voice);
  const format = request.format ?? 'wav';
  return {
    model,
    voice,
    async say(text) {
      const body = {
        ...ctx.options,
        model,
        input: text,
        voice,
        response_format: format,
        ...(request.instructions && takesInstructions(model) ? { instructions: request.instructions } : {}),
      };
      const { bytes } = await postJsonForBytes(`${ctx.baseUrl}/audio/speech`, authOf(ctx.key), body, ctx.label);
      if (!bytes.length) throw new MediaFailure('upstream_error', `${ctx.label} answered no audio.`);
      return { bytes, format };
    },
  };
}

interface WhisperAnswer {
  text?: string;
  language?: string;
  /** `gpt-transcribe`: the languages it heard (`[{code: "fr"}]`). */
  languages?: { code?: string }[];
  segments?: { start?: number; end?: number; text?: string }[];
  words?: { word?: string; start?: number; end?: number }[];
}

async function transcript(request: TranscriptRequest, ctx: RunContext): Promise<MediaCommandResult> {
  const model = modelOf(ctx.config, 'transcript', transcriptModels(ctx.config.baseUrl)[0]!);
  const audio = await readInput(ctx.inputs, request.audio, MEDIA_MAX_TRANSCRIPT_BYTES, 'audio');
  const verbose = givesTimes(model);
  const words = verbose && request.granularity === 'word';
  const form = new FormData();
  const own = new Set(['file', 'model', 'language', 'prompt', 'response_format', 'timestamp_granularities[]']);
  for (const [name, value] of Object.entries(ctx.options)) if (!own.has(name) && value !== undefined && value !== null) form.append(name, formValue(value));
  form.append('file', blobOf(audio.bytes, audio.mime), audio.fileName);
  form.append('model', model);
  if (request.language) form.append('language', primaryLanguage(request.language));
  if (request.hints?.length) form.append('prompt', request.hints.join(', '));
  form.append('response_format', verbose ? 'verbose_json' : 'json');
  if (verbose) {
    form.append('timestamp_granularities[]', 'segment');
    if (words) form.append('timestamp_granularities[]', 'word');
  }
  const answer = await postForm<WhisperAnswer>(`${ctx.baseUrl}/audio/transcriptions`, authOf(ctx.key), form, ctx.label);
  const text = typeof answer.text === 'string' ? answer.text.trim() : '';
  let segments: TranscriptSegment[] = (Array.isArray(answer.segments) ? answer.segments : [])
    .filter((s) => typeof s.start === 'number' && typeof s.end === 'number' && typeof s.text === 'string' && s.text.trim())
    .map((s) => ({ start: ms(s.start!), end: ms(s.end!), text: s.text!.trim() }));
  if (words) {
    const timed: MediaWord[] = (Array.isArray(answer.words) ? answer.words : [])
      .filter((w) => typeof w.word === 'string' && w.word.trim() && typeof w.start === 'number' && typeof w.end === 'number')
      .map((w) => ({ text: w.word!.trim(), start: ms(w.start!), end: ms(w.end!) }));
    segments = assignWords(segments, timed);
  }
  const heard = typeof answer.language === 'string' ? answer.language : Array.isArray(answer.languages) ? answer.languages.find((l) => typeof l?.code === 'string')?.code : undefined;
  const language = request.language ?? languageTag(heard);
  return { text, ...(language ? { language } : {}), segments, model };
}

interface ImagesAnswer {
  data?: { b64_json?: string; url?: string; revised_prompt?: string }[];
}

/** The size to ask for: the nearest the model makes to what the request asks. */
function sizeFor(request: ImageRequest, model: string): string | undefined {
  const sizes = model === 'dall-e-3' ? DALLE3_SIZES : isDalle(model) ? ['1024x1024'] : supportsWide(model) ? WIDE_SIZES : GPT_IMAGE_SIZES;
  const ratio = ratioOf(request);
  return ratio === null ? sizes[0] : nearest(ratio, sizes, sizeRatio);
}

/** The model's own word for a quality. */
function qualityFor(quality: ImageRequest['quality'], model: string): string | undefined {
  const q = quality ?? 'standard';
  if (model === 'dall-e-3') return q === 'high' ? 'hd' : 'standard';
  if (isDalle(model)) return undefined;
  return q === 'draft' ? 'low' : q === 'high' ? 'high' : 'medium';
}

async function image(request: ImageRequest, ctx: RunContext): Promise<MediaCommandResult> {
  const model = imageModelOf(ctx.config, request.quality, IMAGE_MODELS[0]!);
  const dalle = isDalle(model);
  const count = request.count ?? 1;
  if (dalle && request.background === 'transparent') throw new MediaFailure('unsupported', `${ctx.label} cannot make a transparent background with ${model}.`);
  if (dalle && request.references?.length) throw new MediaFailure('unsupported', `${ctx.label} does not take reference pictures with ${model}.`);
  const references: InputFile[] = [];
  for (const name of request.references ?? []) references.push(await readInput(ctx.inputs, name, MEDIA_MAX_REFERENCE_BYTES, 'references'));
  const size = sizeFor(request, model);
  const quality = qualityFor(request.quality, model);
  const fields: Record<string, unknown> = {
    ...ctx.options,
    model,
    prompt: request.prompt,
    ...(size ? { size } : {}),
    ...(quality ? { quality } : {}),
    ...(dalle ? { response_format: 'b64_json' } : { output_format: 'png', ...(request.background ? { background: request.background } : {}) }),
  };
  // DALL·E 3 makes one picture a request.
  const perCall = model === 'dall-e-3' ? 1 : count;
  const data: NonNullable<ImagesAnswer['data']> = [];
  while (data.length < count) {
    const n = Math.min(perCall, count - data.length);
    let answer: ImagesAnswer;
    if (references.length) {
      const form = new FormData();
      for (const [name, value] of Object.entries({ ...fields, n })) if (value !== undefined && value !== null) form.append(name, formValue(value));
      for (const reference of references) form.append('image[]', blobOf(reference.bytes, reference.mime), reference.fileName);
      answer = await postForm<ImagesAnswer>(`${ctx.baseUrl}/images/edits`, authOf(ctx.key), form, ctx.label);
    } else {
      answer = await postJson<ImagesAnswer>(`${ctx.baseUrl}/images/generations`, authOf(ctx.key), { ...fields, n }, ctx.label);
    }
    const got = Array.isArray(answer.data) ? answer.data : [];
    if (!got.length) throw new MediaFailure('upstream_error', `${ctx.label} answered no picture.`);
    data.push(...got.slice(0, n));
    if (count > 1) ctx.progress({ done: Math.min(data.length, count), total: count });
  }
  const files: MediaCommandFile[] = [];
  for (const [i, item] of data.entries()) {
    let bytes: Uint8Array;
    let type = '';
    if (item.b64_json) bytes = fromBase64(item.b64_json, ctx.label, 'picture');
    else if (item.url) ({ bytes, type } = await download(item.url, ctx.label));
    else throw new MediaFailure('upstream_error', `${ctx.label} answered no picture.`);
    const mime = sniffImage(bytes) ?? (type.startsWith('image/') ? type.split(';')[0]! : 'image/png');
    files.push({ path: await writeOut(ctx.outDir, `image-${i + 1}.${extensionOf(mime, 'png')}`, bytes), mime });
  }
  const revisedPrompt = data.find((item) => typeof item.revised_prompt === 'string' && item.revised_prompt)?.revised_prompt;
  return { files, model, ...(revisedPrompt ? { revisedPrompt } : {}) };
}

/**
 * In a web page: OpenAI's own speech is its realtime models, over a WebSocket that takes the key in a header, which a
 * page cannot send (OpenAI gives browsers short-lived keys minted by a server instead). `/audio/speech`, transcripts and
 * pictures are plain HTTPS requests that OpenAI answers from any origin.
 */
function browser(config: MediaSourceSettings, kind: MediaKind): string | null {
  if (kind !== 'speech' || !isRealtimeModel(modelOf(config, 'speech', speechModels(config.baseUrl)[0]!))) return null;
  return `${LABEL}'s speech is made by its realtime models, over a connection a web page cannot open with a key. Make speech with a source on a computer, or with a server that answers /audio/speech.`;
}

export const openai: MediaProvider = {
  info: {
    provider: 'openai',
    label: LABEL,
    kinds: ['speech', 'transcript', 'image'],
    key: true,
    keyEnv: ['OPENAI_API_KEY'],
    baseUrl: OPENAI_BASE_URL,
    keyUrl: 'https://platform.openai.com/api-keys',
    models: { speech: SPEECH_MODELS, transcript: TRANSCRIPT_MODELS, image: IMAGE_MODELS },
    voices: voicesOf(OPENAI_REALTIME_VOICES),
  },
  defaultBaseUrl: OPENAI_BASE_URL,
  needsKey: true,
  caps,
  browser,
  speech,
  transcript,
  image,
};
