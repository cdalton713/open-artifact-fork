/**
 * The two things the command does with a source's settings: say what it can do (`describe`), and answer one request
 * (`run`), as `MEDIA_COMMAND` in the protocol package describes. The key comes from the environment
 * (`OPEN_ARTIFACTS_MEDIA_KEY`) and from nowhere else, and is taken out of every line written.
 */

import { mkdir } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import {
  isMediaKind,
  MEDIA_COMMAND,
  MEDIA_KEY_ENV,
  MEDIA_KINDS,
  mediaRequestProblem,
  mediaUnsupported,
  type MediaCommandInput,
  type MediaCommandLine,
  type MediaCommandResult,
  type MediaRequest,
  type MediaSourceDescription,
  type MediaSourceSettings,
} from '@openartifactsai/protocol';
import { cancelledFailure, MediaFailure, missingKey, scrubDeep, scrubKey, toMediaFailure } from './failure.ts';
import { baseUrlProblem, isLoopbackUrl, stopped, trimBase } from './http.ts';
import { MEDIA_PROVIDERS, providerNamed } from './providers/index.ts';
import type { Env, MediaProvider, RunContext } from './providers/types.ts';
import { runSpeech } from './speech.ts';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The key the command was given, or undefined. */
export function keyOf(env: Env): string | undefined {
  const key = env[MEDIA_KEY_ENV]?.trim();
  return key ? key : undefined;
}

/** What a run calls the source in its messages. */
const labelOf = (provider: MediaProvider, config: MediaSourceSettings): string => provider.caps(config).label;

/** The vendor's address for these settings, without trailing slashes. */
const baseUrlOf = (provider: MediaProvider, config: MediaSourceSettings): string => trimBase(typeof config.baseUrl === 'string' && config.baseUrl ? config.baseUrl : provider.defaultBaseUrl);

/** A source's settings as handed over, checked: an object, a known provider, a usable address. */
function settingsOf(raw: unknown): { config: MediaSourceSettings; provider: MediaProvider } {
  const config = (isRecord(raw) ? raw : {}) as MediaSourceSettings;
  const provider = providerNamed(config.provider);
  if (!provider) {
    const named = typeof config.provider === 'string' ? `"${config.provider}" is not a provider this package knows` : 'no provider';
    throw new MediaFailure('invalid_request', `config.provider: ${named} (one of ${Object.keys(MEDIA_PROVIDERS).join(', ')}).`);
  }
  const problem = baseUrlProblem(config.baseUrl);
  if (problem) throw new MediaFailure('invalid_request', problem);
  for (const kind of MEDIA_KINDS) {
    if (config[kind] !== undefined && !isRecord(config[kind])) throw new MediaFailure('invalid_request', `config.${kind}: an object of its settings (model, voice, …).`);
  }
  return { config, provider };
}

/** What every source of the package says when no provider is named: the kinds it can answer, nothing more. */
const PACKAGE_DESCRIPTION: MediaSourceDescription = {
  kinds: [...MEDIA_KINDS],
  label: 'Open Artifacts media providers',
  remote: true,
};

/**
 * What a source can do (`describe`). `config` is the source's settings (`{provider, baseUrl?, speech?, …}`); with no
 * provider named, the package's kinds. Rejects with a {@link MediaFailure} for settings it cannot use. Asks the vendor
 * only for what it alone knows (an account's voices), and only with a key; a vendor that cannot be asked changes
 * nothing but that.
 */
export async function describeSource(config: unknown, env: Env): Promise<MediaSourceDescription> {
  if (!isRecord(config) || config.provider === undefined) return structuredClone(PACKAGE_DESCRIPTION);
  const settings = settingsOf(config);
  const key = keyOf(env);
  const baseUrl = baseUrlOf(settings.provider, settings.config);
  const label = labelOf(settings.provider, settings.config);
  const description = settings.provider.describe
    ? await settings.provider.describe(settings.config, { key, baseUrl, label, env })
    : settings.provider.caps(settings.config);
  return scrubDeep({ ...description, remote: !isLoopbackUrl(settings.config.baseUrl || settings.provider.defaultBaseUrl || undefined) }, key);
}

/** The inputs handed over, checked. */
function inputsOf(raw: unknown): MediaCommandInput[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.some((input) => !isRecord(input) || typeof input.name !== 'string' || typeof input.path !== 'string' || (input.mime !== undefined && typeof input.mime !== 'string'))) {
    throw new MediaFailure('invalid_request', 'inputs: [{name, path, mime}, …].');
  }
  return raw.map((input) => ({ name: input.name, path: input.path, mime: typeof input.mime === 'string' ? input.mime : '' }));
}

/** A request whose files are named by input name, checked with the protocol's own checks (each name standing for a file). */
function requestProblem(request: MediaRequest, inputs: readonly MediaCommandInput[]): string | null {
  const stand = `/_blob/${'0'.repeat(32)}`;
  const named = (name: unknown): boolean => typeof name === 'string' && inputs.some((input) => input.name === name);
  if (request.kind === 'transcript') {
    if (!named(request.audio)) return `audio: the name of an input (one of: ${inputs.map((input) => input.name).join(', ') || 'none handed over'}).`;
    return mediaRequestProblem({ ...request, audio: stand });
  }
  if (request.kind === 'image' && request.references !== undefined) {
    if (!Array.isArray(request.references) || request.references.some((name) => !named(name))) return 'references: the names of inputs (reference-1, …).';
    return mediaRequestProblem({ ...request, references: request.references.map(() => stand) });
  }
  if (request.kind === 'video' && (request.firstFrame !== undefined || request.references !== undefined)) {
    if (request.firstFrame !== undefined && !named(request.firstFrame)) return 'firstFrame: the name of an input (first-frame).';
    if (request.references !== undefined && (!Array.isArray(request.references) || request.references.some((name) => !named(name)))) return 'references: the names of inputs (reference-1, …).';
    return mediaRequestProblem({
      ...request,
      ...(request.firstFrame !== undefined ? { firstFrame: stand } : {}),
      ...(request.references !== undefined ? { references: request.references.map(() => stand) } : {}),
    });
  }
  return mediaRequestProblem(request);
}

/** Answers one request; the lines it writes before the last go to `progress`. */
async function execute(
  input: unknown,
  env: Env,
  key: string | undefined,
  progress: RunContext['progress'],
  log: (text: string) => void,
  signal: AbortSignal,
): Promise<MediaCommandResult> {
  if (!isRecord(input)) throw new MediaFailure('invalid_request', 'The request is a JSON object: {v, kind, request, options, inputs, outDir, config}.');
  if (input.v !== MEDIA_COMMAND.version) throw new MediaFailure('invalid_request', `v: ${MEDIA_COMMAND.version}, the version of the command protocol this program speaks.`);
  const kind = input.kind;
  if (!isMediaKind(kind)) throw new MediaFailure('invalid_request', `kind: one of ${MEDIA_KINDS.join(', ')}.`);
  const request = input.request;
  if (!isRecord(request) || request.kind !== kind) throw new MediaFailure('invalid_request', `request: the ${kind} request, its kind "${kind}".`);
  if (typeof input.outDir !== 'string' || !isAbsolute(input.outDir)) throw new MediaFailure('invalid_request', 'outDir: the absolute path of the folder for the files it makes.');
  if (input.options !== undefined && !isRecord(input.options)) throw new MediaFailure('invalid_request', 'options: an object.');
  const inputs = inputsOf(input.inputs);
  const { config, provider } = settingsOf(input.config);
  const typed = request as unknown as MediaRequest;
  const problem = requestProblem(typed, inputs);
  if (problem) throw new MediaFailure('invalid_request', problem);

  const label = labelOf(provider, config);
  const caps = provider.caps(config);
  const handler = provider[kind];
  if (!handler || !caps.kinds.includes(kind)) throw new MediaFailure('unsupported', `${label} does not answer ${kind}.`);
  const unsupported = mediaUnsupported(typed, caps);
  if (unsupported) throw new MediaFailure('unsupported', unsupported);
  if (provider.needsKey && !key && !isLoopbackUrl(config.baseUrl)) throw missingKey(label);

  await mkdir(input.outDir, { recursive: true });
  const ctx: RunContext = {
    key,
    config,
    baseUrl: baseUrlOf(provider, config),
    label,
    options: (input.options as Record<string, unknown> | undefined) ?? {},
    inputs,
    outDir: input.outDir,
    env,
    progress,
    log,
    signal,
  };
  try {
    switch (typed.kind) {
      case 'speech':
        return await runSpeech(typed, await provider.speech!(typed, ctx), ctx);
      case 'transcript':
        return await provider.transcript!(typed, ctx);
      case 'image':
        return await provider.image!(typed, ctx);
      case 'music':
        return await provider.music!(typed, ctx);
      case 'sfx':
        return await provider.sfx!(typed, ctx);
      case 'video':
        return await provider.video!(typed, ctx);
    }
  } catch (error) {
    // Whatever broke off when the run was stopped, it was stopped.
    if (stopped(signal) && !(error instanceof MediaFailure && error.code === 'cancelled')) throw cancelledFailure(label);
    throw error;
  }
}

/**
 * Answers one `run` request (a `MediaCommandRequest`, as parsed from standard input). Every line goes to `onLine`,
 * progress first and then one `{result}` or `{error}`, which it also resolves with; nothing it writes holds the key.
 * `log` gets lines for the daemon's log (standard error). `signal` stops the run: a vendor's task it waits for is
 * cancelled, and it answers `cancelled`.
 */
export async function runRequest(
  input: unknown,
  env: Env,
  onLine: (line: MediaCommandLine) => void,
  log: (text: string) => void = () => {},
  signal: AbortSignal = new AbortController().signal,
): Promise<MediaCommandLine> {
  const key = keyOf(env);
  const emit = (line: MediaCommandLine): MediaCommandLine => {
    const clean = scrubDeep(line, key);
    onLine(clean);
    return clean;
  };
  const say = (text: string): void => log(scrubKey(text, key));
  try {
    const result = await execute(input, env, key, (progress) => void emit({ progress }), say, signal);
    return emit({ result });
  } catch (error) {
    const failure = toMediaFailure(error, 'The media source');
    if (!(error instanceof MediaFailure)) say(`unexpected: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    return emit({ error: { code: failure.code, message: failure.message } });
  }
}
