/**
 * ElevenLabs: speech with word times (`/v1/text-to-speech/{voice}/with-timestamps`, the times from its character
 * alignment), transcripts (`/v1/speech-to-text`, Scribe), music (`/v1/music`, for paid plans) and sound effects
 * (`/v1/sound-generation`). `describe` lists the account's voices.
 */

import {
  MEDIA_MAX_TRANSCRIPT_BYTES,
  type MediaCommandResult,
  type MediaSecondsRange,
  type MediaSourceDescription,
  type MediaSourceSettings,
  type MediaVoice,
  type MusicRequest,
  type SfxRequest,
  type SpeechRequest,
  type TranscriptRequest,
} from '@openartifactsai/protocol';
import { languageTag, pcmToWav, primaryLanguage, segmentsFromTokens, wordsFromCharacters, type TimedToken } from '../audio.ts';
import { runClips } from '../clips.ts';
import { MediaFailure } from '../failure.ts';
import { fromBase64, readInput, typeOf } from '../files.ts';
import { getJson, postForm, postJson, postJsonForBytes } from '../http.ts';
import { vendorOptions } from '../wait.ts';
import { blobOf, clampSeconds, formValue, modelOf, text, unique } from './shared.ts';
import type { DescribeContext, MediaProvider, RunContext, SpeechPlan } from './types.ts';

export const ELEVENLABS_BASE_URL = 'https://api.elevenlabs.io';
const LABEL = 'ElevenLabs';

/** The voice a request gets when neither it nor the source names one: "George", a premade voice every account has. */
export const ELEVENLABS_DEFAULT_VOICE = 'JBFqnCBsd6RMkjVDRZzb';
const SPEECH_MODELS = ['eleven_multilingual_v2', 'eleven_v3', 'eleven_flash_v2_5'];
const TRANSCRIPT_MODELS = ['scribe_v3', 'scribe_v2'];
/** `music_v1` is left out: it is removed on 2027-01-31 (the API still defaults to it, so a model is always sent). */
const MUSIC_MODELS = ['music_v2_5', 'music_v2'];
/** `eleven_text_to_sound_v2` is left out: it is removed on 2027-03-01. */
const SFX_MODELS = ['eleven_text_to_sound_v3'];
const MUSIC_SECONDS: MediaSecondsRange = { min: 3, max: 600 };
const SFX_SECONDS: MediaSecondsRange = { min: 0.5, max: 30 };
/** Clips one music or sound-effect call makes at most (one request each). */
const MAX_CLIPS = 4;
/** What music and sound effects come as. */
const CLIP_FORMAT = 'mp3_44100_128';
/** PCM sample rates it makes; 44.1 kHz needs a Pro plan, so WAV is 24 kHz unless `speech.sampleRate` says otherwise. */
const SAMPLE_RATES = [16000, 22050, 24000, 44100];
const DEFAULT_SAMPLE_RATE = 24000;

/** The Flash and Turbo v2.5 models take a language (the others refuse one). */
const takesLanguage = (model: string): boolean => /_v2_5$/.test(model);

const headersOf = (key: string | undefined): Record<string, string> => (key ? { 'xi-api-key': key } : {});

function sampleRateOf(config: MediaSourceSettings): number {
  const rate = Number(config.speech?.sampleRate);
  return SAMPLE_RATES.includes(rate) ? rate : DEFAULT_SAMPLE_RATE;
}

function caps(config: MediaSourceSettings): MediaSourceDescription {
  const speechModel = modelOf(config, 'speech', SPEECH_MODELS[0]!);
  const transcriptModel = modelOf(config, 'transcript', TRANSCRIPT_MODELS[0]!);
  const musicModel = modelOf(config, 'music', MUSIC_MODELS[0]!);
  const sfxModel = modelOf(config, 'sfx', SFX_MODELS[0]!);
  return {
    kinds: ['speech', 'transcript', 'music', 'sfx'],
    label: LABEL,
    speech: {
      defaultVoice: text(config.speech?.voice) ?? ELEVENLABS_DEFAULT_VOICE,
      timestamps: true,
      formats: ['wav', 'mp3'],
      instructions: false,
      models: unique([speechModel, ...SPEECH_MODELS]),
    },
    transcript: { words: true, models: unique([transcriptModel, ...TRANSCRIPT_MODELS]) },
    music: { instrumental: true, seconds: { ...MUSIC_SECONDS }, maxCount: MAX_CLIPS, models: unique([musicModel, ...MUSIC_MODELS]) },
    sfx: { loop: true, seconds: { ...SFX_SECONDS }, maxCount: MAX_CLIPS, models: unique([sfxModel, ...SFX_MODELS]) },
  };
}

interface VoicesAnswer {
  voices?: {
    voice_id?: string;
    name?: string;
    labels?: Record<string, unknown>;
    verified_languages?: { language?: string; locale?: string }[];
  }[];
}

/** The account's voices; none when there is no key or the vendor cannot be asked. */
async function accountVoices(ctx: DescribeContext): Promise<MediaVoice[]> {
  try {
    const answer = await getJson<VoicesAnswer>(`${ctx.baseUrl}/v1/voices`, headersOf(ctx.key), ctx.label, AbortSignal.timeout(10_000));
    const out: MediaVoice[] = [];
    for (const voice of Array.isArray(answer.voices) ? answer.voices : []) {
      if (typeof voice.voice_id !== 'string' || !voice.voice_id) continue;
      const traits = Object.values(voice.labels ?? {}).filter((label): label is string => typeof label === 'string' && !!label.trim());
      const languages = unique((voice.verified_languages ?? []).map((entry) => languageTag(entry.locale) ?? languageTag(entry.language)));
      out.push({ id: voice.voice_id, ...(voice.name ? { name: voice.name } : {}), ...(languages.length ? { languages } : {}), ...(traits.length ? { traits } : {}) });
    }
    return out;
  } catch {
    return [];
  }
}

async function describe(config: MediaSourceSettings, ctx: DescribeContext): Promise<MediaSourceDescription> {
  const description = caps(config);
  if (!ctx.key) return description;
  const voices = await accountVoices(ctx);
  if (voices.length) description.speech = { ...description.speech, voices };
  return description;
}

interface SpeechAnswer {
  audio_base64?: string;
  alignment?: Alignment | null;
  normalized_alignment?: Alignment | null;
}
interface Alignment {
  characters?: string[];
  character_start_times_seconds?: number[];
  character_end_times_seconds?: number[];
}

async function speech(request: SpeechRequest, ctx: RunContext): Promise<SpeechPlan> {
  const model = modelOf(ctx.config, 'speech', SPEECH_MODELS[0]!);
  const voice = request.voice ?? text(ctx.config.speech?.voice) ?? ELEVENLABS_DEFAULT_VOICE;
  const format = request.format ?? 'wav';
  const rate = sampleRateOf(ctx.config);
  const outputFormat = format === 'wav' ? `pcm_${rate}` : 'mp3_44100_128';
  const url = `${ctx.baseUrl}/v1/text-to-speech/${encodeURIComponent(voice)}/with-timestamps?output_format=${outputFormat}`;
  return {
    model,
    voice,
    async say(line) {
      const body = {
        ...ctx.options,
        text: line,
        model_id: model,
        ...(request.language && takesLanguage(model) ? { language_code: primaryLanguage(request.language) } : {}),
      };
      const answer = await postJson<SpeechAnswer>(url, headersOf(ctx.key), body, ctx.label);
      const raw = fromBase64(answer.audio_base64, ctx.label, 'audio');
      const bytes = format === 'wav' ? pcmToWav(raw, rate) : raw;
      const alignment = answer.alignment ?? answer.normalized_alignment;
      const words =
        alignment && Array.isArray(alignment.characters)
          ? wordsFromCharacters(alignment.characters, alignment.character_start_times_seconds ?? [], alignment.character_end_times_seconds ?? [])
          : undefined;
      return { bytes, format, ...(words?.length ? { words } : {}) };
    },
  };
}

interface ScribeAnswer {
  text?: string;
  language_code?: string;
  words?: { text?: string; start?: number; end?: number; type?: string }[];
}

async function transcript(request: TranscriptRequest, ctx: RunContext): Promise<MediaCommandResult> {
  const model = modelOf(ctx.config, 'transcript', TRANSCRIPT_MODELS[0]!);
  const audio = await readInput(ctx.inputs, request.audio, MEDIA_MAX_TRANSCRIPT_BYTES, 'audio');
  const form = new FormData();
  const own = new Set(['file', 'model_id', 'language_code', 'timestamps_granularity']);
  for (const [name, value] of Object.entries(ctx.options)) if (!own.has(name) && value !== undefined && value !== null) form.append(name, formValue(value));
  form.append('file', blobOf(audio.bytes, audio.mime), audio.fileName);
  form.append('model_id', model);
  if (request.language) form.append('language_code', primaryLanguage(request.language));
  form.append('timestamps_granularity', 'word');
  const answer = await postForm<ScribeAnswer>(`${ctx.baseUrl}/v1/speech-to-text`, headersOf(ctx.key), form, ctx.label);
  const tokens: TimedToken[] = (Array.isArray(answer.words) ? answer.words : [])
    .filter((w) => typeof w.text === 'string' && typeof w.start === 'number' && typeof w.end === 'number')
    .map((w) => ({ text: w.text!, start: w.start!, end: w.end!, ...(w.type ? { type: w.type } : {}) }));
  const segments = segmentsFromTokens(tokens, request.granularity === 'word');
  const said = typeof answer.text === 'string' ? answer.text.trim() : segments.map((s) => s.text).join(' ');
  if (typeof answer.text !== 'string' && !tokens.length) throw new MediaFailure('upstream_error', `${ctx.label} answered no transcript.`);
  const language = request.language ?? languageTag(answer.language_code);
  return { text: said, ...(language ? { language } : {}), segments, model };
}

/** Music: one request a clip, its length in ms when asked (3 s to 10 min), the model always named. */
async function music(request: MusicRequest, ctx: RunContext): Promise<MediaCommandResult> {
  const model = modelOf(ctx.config, 'music', MUSIC_MODELS[0]!);
  const body = {
    ...vendorOptions(ctx.options),
    prompt: request.prompt,
    model_id: model,
    ...(request.seconds !== undefined ? { music_length_ms: Math.round(clampSeconds(request.seconds, MUSIC_SECONDS) * 1000) } : {}),
    ...(request.instrumental === true ? { force_instrumental: true } : {}),
  };
  const url = `${ctx.baseUrl}/v1/music?output_format=${CLIP_FORMAT}`;
  return runClips(
    'music',
    request.count ?? 1,
    model,
    async () => {
      const { bytes, type } = await postJsonForBytes(url, headersOf(ctx.key), body, ctx.label, ctx.signal);
      return { bytes, mime: typeOf(bytes, type, 'audio', 'audio/mpeg') };
    },
    ctx,
  );
}

/** A sound effect: one request a clip, its length when asked (0.5 to 30 s; else the model chooses), a seamless loop. */
async function sfx(request: SfxRequest, ctx: RunContext): Promise<MediaCommandResult> {
  const model = modelOf(ctx.config, 'sfx', SFX_MODELS[0]!);
  const body = {
    ...vendorOptions(ctx.options),
    text: request.prompt,
    model_id: model,
    ...(request.seconds !== undefined ? { duration_seconds: Math.round(clampSeconds(request.seconds, SFX_SECONDS) * 100) / 100 } : {}),
    ...(request.loop === true ? { loop: true } : {}),
  };
  const url = `${ctx.baseUrl}/v1/sound-generation?output_format=${CLIP_FORMAT}`;
  return runClips(
    'sfx',
    request.count ?? 1,
    model,
    async () => {
      const { bytes, type } = await postJsonForBytes(url, headersOf(ctx.key), body, ctx.label, ctx.signal);
      return { bytes, mime: typeOf(bytes, type, 'audio', 'audio/mpeg') };
    },
    ctx,
  );
}

export const elevenlabs: MediaProvider = {
  info: {
    provider: 'elevenlabs',
    label: LABEL,
    kinds: ['speech', 'transcript', 'music', 'sfx'],
    key: true,
    keyEnv: ['ELEVENLABS_API_KEY'],
    baseUrl: ELEVENLABS_BASE_URL,
    keyUrl: 'https://elevenlabs.io/app/settings/api-keys',
    models: { speech: SPEECH_MODELS, transcript: TRANSCRIPT_MODELS, music: MUSIC_MODELS, sfx: SFX_MODELS },
  },
  defaultBaseUrl: ELEVENLABS_BASE_URL,
  needsKey: true,
  caps,
  describe,
  speech,
  transcript,
  music,
  sfx,
};
