/**
 * The long tail of speech vendors through Speech SDK (`@speech-sdk/core`, https://github.com/Jellypod-Inc/speech-sdk):
 * Cartesia, Deepgram, Hume, MiniMax and a dozen more behind one call. The model is `speech.model` as `provider/model`
 * (`cartesia/sonic-2`), or a bare provider for its default model.
 *
 * The SDK is not bundled. It is looked for in `OPEN_ARTIFACTS_MEDIA_SPEECH_SDK` (a folder that has it installed), then
 * in the cache folder, where the first run installs the pinned version with npm (`--ignore-scripts`).
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MEDIA_KEY_ENV, type MediaSourceDescription, type MediaSourceSettings, type MediaWord, type SpeechRequest } from '@openartifactsai/protocol';
import { ms } from '../audio.ts';
import { failureFromStatus, MediaFailure, missingKey } from '../failure.ts';
import { text } from './shared.ts';
import type { DescribeContext, Env, MediaProvider, RunContext, SpeechPlan } from './types.ts';

export const SPEECH_SDK = '@speech-sdk/core';
export const SPEECH_SDK_VERSION = '0.38.0';
const LABEL = 'Speech SDK';

/** A vendor the SDK speaks to: its factory in `@speech-sdk/core/providers` and the variable its key is usually in. */
export interface SpeechSdkVendor {
  factory: string;
  keyEnv: string;
}

/** Provider prefix (`cartesia` in `cartesia/sonic-2`) → its factory and key variable. */
export const SPEECH_SDK_PROVIDERS: Readonly<Record<string, SpeechSdkVendor>> = Object.freeze({
  openai: { factory: 'createOpenAI', keyEnv: 'OPENAI_API_KEY' },
  elevenlabs: { factory: 'createElevenLabs', keyEnv: 'ELEVENLABS_API_KEY' },
  google: { factory: 'createGoogle', keyEnv: 'GOOGLE_API_KEY' },
  cartesia: { factory: 'createCartesia', keyEnv: 'CARTESIA_API_KEY' },
  deepgram: { factory: 'createDeepgram', keyEnv: 'DEEPGRAM_API_KEY' },
  heygen: { factory: 'createHeyGen', keyEnv: 'HEYGEN_API_KEY' },
  hume: { factory: 'createHume', keyEnv: 'HUME_API_KEY' },
  inworld: { factory: 'createInworld', keyEnv: 'INWORLD_API_KEY' },
  'fish-audio': { factory: 'createFishAudio', keyEnv: 'FISH_AUDIO_API_KEY' },
  gradium: { factory: 'createGradium', keyEnv: 'GRADIUM_API_KEY' },
  murf: { factory: 'createMurf', keyEnv: 'MURF_API_KEY' },
  resemble: { factory: 'createResemble', keyEnv: 'RESEMBLE_API_KEY' },
  'fal-ai': { factory: 'createFal', keyEnv: 'FAL_API_KEY' },
  mistral: { factory: 'createMistral', keyEnv: 'MISTRAL_API_KEY' },
  xai: { factory: 'createXai', keyEnv: 'XAI_API_KEY' },
  minimax: { factory: 'createMiniMax', keyEnv: 'MINIMAX_API_KEY' },
  speechify: { factory: 'createSpeechify', keyEnv: 'SPEECHIFY_API_KEY' },
  'smallest-ai': { factory: 'createSmallestAI', keyEnv: 'SMALLEST_API_KEY' },
});

/** The vendors whose models give word times of their own. */
const WORD_TIMES = new Set(['elevenlabs', 'cartesia', 'hume', 'inworld', 'murf', 'resemble']);
/** What the SDK throws when a model gives no word times. */
const NO_WORD_TIMES = new Set(['TimestampKeyMissingError', 'TimestampProviderRequiredError']);

/** `cartesia/sonic-2` → its vendor and model; a bare vendor has no model (its default). */
export function splitSdkModel(model: string): { prefix: string; modelId: string | undefined } {
  const slash = model.indexOf('/');
  return slash < 0 ? { prefix: model, modelId: undefined } : { prefix: model.slice(0, slash), modelId: model.slice(slash + 1) || undefined };
}

// ---- finding and installing the SDK ---------------------------------------------------------------------------------

/** The SDK's entry files, as URLs to import. */
export interface SpeechSdkEntry {
  core: string;
  providers: string;
  dir: string;
}

const homeOf = (env: Env): string => env.HOME || env.USERPROFILE || homedir();

/** Where the SDK is looked for, in order, and where the first run installs it. */
export function speechSdkFolders(env: Env): { given?: string; cached: string[]; installInto: string } {
  const cache = env.XDG_CACHE_HOME || join(homeOf(env), '.cache');
  const installInto = join(cache, 'open-artifacts', 'media', 'speech-sdk', SPEECH_SDK_VERSION);
  // Where the motion type's voiceover tool installed it before.
  const earlier = join(cache, 'open-artifacts', 'tts', SPEECH_SDK_VERSION);
  const given = text(env.OPEN_ARTIFACTS_MEDIA_SPEECH_SDK);
  return { ...(given ? { given: resolve(given) } : {}), cached: [installInto, earlier], installInto };
}

/** The SDK installed in `dir`, or null. */
function entryIn(dir: string): SpeechSdkEntry | null {
  try {
    const require = createRequire(join(dir, 'noop.js'));
    return { core: pathToFileURL(require.resolve(SPEECH_SDK)).href, providers: pathToFileURL(require.resolve(`${SPEECH_SDK}/providers`)).href, dir };
  } catch {
    return null;
  }
}

/** The SDK where it is installed, or null (never installs it). */
export function locateSpeechSdk(env: Env): SpeechSdkEntry | null {
  const folders = speechSdkFolders(env);
  if (folders.given) return entryIn(folders.given);
  for (const dir of folders.cached) {
    const found = entryIn(dir);
    if (found) return found;
  }
  return null;
}

/** How to run npm: its own script with this Node where it sits beside it, else the `npm` on the PATH. */
function npmCommand(): { command: string; prefix: string[]; shell: boolean } {
  const here = dirname(process.execPath);
  const cli = process.platform === 'win32' ? join(here, 'node_modules', 'npm', 'bin', 'npm-cli.js') : join(here, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (existsSync(cli)) return { command: process.execPath, prefix: [cli], shell: false };
  return process.platform === 'win32' ? { command: 'npm.cmd', prefix: [], shell: true } : { command: 'npm', prefix: [], shell: false };
}

/** Installs the pinned SDK into `dir` with npm (its scripts not run; the key never in its environment). */
function installSpeechSdk(dir: string, env: Env, log: (text: string) => void): Promise<boolean> {
  mkdirSync(dir, { recursive: true });
  const npm = npmCommand();
  const quote = (arg: string): string => (npm.shell && /[\s"]/.test(arg) ? `"${arg.replace(/"/g, '')}"` : arg);
  const args = [...npm.prefix, 'install', '--prefix', dir, `${SPEECH_SDK}@${SPEECH_SDK_VERSION}`, '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'];
  const childEnv: Env = { ...env };
  delete childEnv[MEDIA_KEY_ENV];
  log(`installing ${SPEECH_SDK}@${SPEECH_SDK_VERSION} into ${dir} (once)`);
  return new Promise((done) => {
    const child = spawn(npm.command, args.map(quote), { stdio: ['ignore', 'ignore', 'pipe'], shell: npm.shell, env: childEnv as NodeJS.ProcessEnv, windowsHide: true });
    child.stderr?.on('data', (chunk: Buffer) => log(chunk.toString('utf8').trimEnd()));
    child.on('error', () => done(false));
    child.on('close', (code) => done(code === 0));
  });
}

/** The SDK, installed into the cache on the first run. */
export async function findSpeechSdk(env: Env, onInstall: () => void, log: (text: string) => void): Promise<SpeechSdkEntry> {
  const folders = speechSdkFolders(env);
  if (folders.given) {
    const found = entryIn(folders.given);
    if (!found) throw new MediaFailure('upstream_error', `${LABEL}: ${SPEECH_SDK} is not installed in ${folders.given} (OPEN_ARTIFACTS_MEDIA_SPEECH_SDK).`);
    return found;
  }
  const found = locateSpeechSdk(env);
  if (found) return found;
  onInstall();
  const installed = (await installSpeechSdk(folders.installInto, env, log)) ? entryIn(folders.installInto) : null;
  if (installed) return installed;
  throw new MediaFailure(
    'upstream_error',
    `${LABEL}: could not install ${SPEECH_SDK} (no network, or npm is missing). Install it once: npm install --prefix "${folders.installInto}" ${SPEECH_SDK}@${SPEECH_SDK_VERSION} --ignore-scripts`,
  );
}

// ---- the provider ---------------------------------------------------------------------------------------------------

type Factory = (settings: Record<string, unknown>) => (modelId?: string) => unknown;
interface SdkModelInfo {
  id?: string;
  features?: unknown;
}
interface SpeechResultLike {
  audio?: { uint8Array?: unknown };
  timestamps?: { text?: unknown; start?: unknown; end?: unknown }[];
}

/** A thrown SDK error as a {@link MediaFailure}. */
function sdkFailure(error: unknown, label: string): MediaFailure {
  if (error instanceof MediaFailure) return error;
  const e = (error ?? {}) as { name?: unknown; message?: unknown; status?: unknown; statusCode?: unknown };
  const name = typeof e.name === 'string' ? e.name : '';
  const message = typeof e.message === 'string' ? e.message : String(error);
  if (name === 'MissingApiKeyError') return missingKey(label);
  const status = typeof e.status === 'number' ? e.status : typeof e.statusCode === 'number' ? e.statusCode : undefined;
  if (status !== undefined && status >= 400) return failureFromStatus(status, message, label);
  return new MediaFailure('upstream_error', `${label}: ${name && name !== 'Error' ? `${name}: ` : ''}${message}`.slice(0, 600));
}

function labelOf(config: MediaSourceSettings): string {
  const model = text(config.speech?.model);
  return model ? `${LABEL} (${splitSdkModel(model).prefix})` : LABEL;
}

function caps(config: MediaSourceSettings): MediaSourceDescription {
  const model = text(config.speech?.model);
  const prefix = model ? splitSdkModel(model).prefix : '';
  const voice = text(config.speech?.voice);
  return {
    kinds: ['speech'],
    label: labelOf(config),
    speech: {
      timestamps: WORD_TIMES.has(prefix),
      formats: ['wav', 'mp3'],
      instructions: prefix === 'openai',
      ...(model ? { models: [model] } : {}),
      ...(voice ? { defaultVoice: voice } : {}),
    },
  };
}

/** What the installed SDK says of the vendor's models (never installs it, never calls the vendor). */
async function describe(config: MediaSourceSettings, ctx: DescribeContext): Promise<MediaSourceDescription> {
  const description = caps(config);
  const model = text(config.speech?.model);
  const vendor = model ? SPEECH_SDK_PROVIDERS[splitSdkModel(model).prefix] : undefined;
  const sdk = vendor ? locateSpeechSdk(ctx.env) : null;
  if (!model || !vendor || !sdk) return description;
  try {
    const { prefix, modelId } = splitSdkModel(model);
    const providers = (await import(sdk.providers)) as Record<string, unknown>;
    const make = providers[vendor.factory];
    if (typeof make !== 'function') return description;
    const made = (make as Factory)({ apiKey: '-' })() as { modelId?: string; provider?: { models?: SdkModelInfo[] } };
    const list = Array.isArray(made.provider?.models) ? made.provider.models : [];
    const chosen = list.find((m) => m.id === (modelId ?? made.modelId));
    const features = Array.isArray(chosen?.features) ? (chosen.features as unknown[]).filter((f): f is string => typeof f === 'string') : null;
    description.speech = {
      ...description.speech,
      ...(features ? { timestamps: features.includes('timestamps'), instructions: features.includes('instructions') } : {}),
      models: [model, ...list.map((m) => (typeof m.id === 'string' ? `${prefix}/${m.id}` : '')).filter((id) => id && id !== model)],
    };
  } catch {
    // The SDK could not say: what the settings say stands.
  }
  return description;
}

async function speech(request: SpeechRequest, ctx: RunContext): Promise<SpeechPlan> {
  const modelName = text(ctx.config.speech?.model);
  if (!modelName) throw new MediaFailure('invalid_request', `${ctx.label}: speech.model: the model as provider/model, such as cartesia/sonic-2.`);
  const { prefix, modelId } = splitSdkModel(modelName);
  const vendor = SPEECH_SDK_PROVIDERS[prefix];
  if (!vendor) throw new MediaFailure('invalid_request', `${ctx.label}: no provider "${prefix}" (one of ${Object.keys(SPEECH_SDK_PROVIDERS).join(', ')}).`);
  const voice = request.voice ?? text(ctx.config.speech?.voice);
  if (!voice) throw new MediaFailure('invalid_request', `${ctx.label}: a voice id is needed (the request's voice, or speech.voice of the source).`);
  const format = request.format ?? 'wav';
  const total = request.lines.length;
  const sdk = await findSpeechSdk(ctx.env, () => ctx.progress({ done: 0, total, note: `installing ${SPEECH_SDK}@${SPEECH_SDK_VERSION} (once)` }), ctx.log);
  const core = (await import(sdk.core)) as { generateSpeech?: (request: Record<string, unknown>) => Promise<SpeechResultLike> };
  const providers = (await import(sdk.providers)) as Record<string, unknown>;
  const generateSpeech = core.generateSpeech;
  const make = providers[vendor.factory];
  if (typeof generateSpeech !== 'function' || typeof make !== 'function') throw new MediaFailure('upstream_error', `${ctx.label}: the installed ${SPEECH_SDK} has no ${vendor.factory}.`);
  let model: unknown;
  try {
    model = (make as Factory)({ ...(ctx.key ? { apiKey: ctx.key } : {}), ...(ctx.config.baseUrl ? { baseURL: ctx.config.baseUrl } : {}) })(modelId);
  } catch (error) {
    throw sdkFailure(error, ctx.label);
  }
  let askTimes = request.timestamps === 'require' || request.timestamps === 'prefer';
  const hasOptions = Object.keys(ctx.options).length > 0;
  return {
    model: modelName,
    voice,
    async say(line) {
      const base: Record<string, unknown> = {
        model,
        voice,
        text: line,
        output: { format },
        ...(request.instructions ? { instructions: request.instructions } : {}),
        ...(hasOptions ? { providerOptions: ctx.options } : {}),
      };
      let result: SpeechResultLike;
      try {
        result = await generateSpeech({ ...base, ...(askTimes ? { timestamps: true } : {}) });
      } catch (error) {
        const name = (error as { name?: unknown } | null)?.name;
        if (!askTimes || typeof name !== 'string' || !NO_WORD_TIMES.has(name)) throw sdkFailure(error, ctx.label);
        if (request.timestamps === 'require') throw new MediaFailure('unsupported', `${ctx.label}: ${modelName} gives no word times.`);
        // A model with no word times of its own: record without, and stop asking.
        askTimes = false;
        ctx.log(`no word times: ${modelName} gives none of its own`);
        try {
          result = await generateSpeech(base);
        } catch (again) {
          throw sdkFailure(again, ctx.label);
        }
      }
      const bytes = result?.audio?.uint8Array;
      if (!(bytes instanceof Uint8Array) || !bytes.length) throw new MediaFailure('upstream_error', `${ctx.label} answered no audio.`);
      const words: MediaWord[] = (Array.isArray(result.timestamps) ? result.timestamps : [])
        .filter((w) => typeof w.text === 'string' && typeof w.start === 'number' && typeof w.end === 'number')
        .map((w) => ({ text: w.text as string, start: ms(w.start as number), end: ms(w.end as number) }));
      return { bytes, format, ...(words.length ? { words } : {}) };
    },
  };
}

export const speechSdk: MediaProvider = {
  info: {
    provider: 'speech-sdk',
    label: LABEL,
    kinds: ['speech'],
    key: true,
    keyEnv: ['TTS_API_KEY', ...new Set(Object.values(SPEECH_SDK_PROVIDERS).map((vendor) => vendor.keyEnv))],
    keyUrl: 'https://github.com/Jellypod-Inc/speech-sdk',
    models: { speech: ['cartesia/sonic-2', ...Object.keys(SPEECH_SDK_PROVIDERS)] },
  },
  defaultBaseUrl: '',
  needsKey: true,
  caps,
  // A program installed on a computer (npm, then Node): nothing a web page can run.
  browser: () => `${LABEL} runs as a program on a computer; a web page cannot run it.`,
  describe,
  speech,
};

