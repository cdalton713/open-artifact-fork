/**
 * The person's key sources as `models.json` keeps them (OpenAI-, Anthropic- and Gemini-compatible endpoints, the default
 * one, the limits), without the file: checking an entry, the view lists show (never a key), `models.set` applied, the
 * source an entry stands for, and the connection test. The daemon reads and writes the file around these; a browser
 * keeps the same object in its own storage. An `apiKey` is a literal or `${NAME}` (`${NAME:-default}`), read from the
 * environment handed in (a browser hands in none). On a computer it may also name a key in the key store
 * (`isKeyReference`): the daemon puts the key in its place first, and one that is still a reference here is never sent.
 */

import {
  DEFAULT_MODEL_BASE_URLS,
  HARNESS_NAME,
  isKeyReference,
  keyHintOf,
  mediaConfigOf,
  MODEL_EFFORTS,
  MODEL_PROVIDER_KINDS,
  OpenArtifactsError,
  SAMPLE_DEFAULT_MAX_OUTPUT_TOKENS,
  SAMPLE_DEFAULT_PER_ARTIFACT_PER_HOUR,
  SAMPLE_DEFAULT_PER_SOURCE_PER_DAY,
  SAMPLE_EFFORTS,
  type HarnessModelChoice,
  type ModelEffort,
  type ModelLimitsConfig,
  type ModelProviderConfig,
  type ModelProviderKind,
  type ModelProviderView,
  type ModelsFile,
  type ModelsSetRequest,
  type ModelsTestResult,
  type TierModels,
} from '@openartifactsai/protocol';
import { errorMessageOf, failureFromStatus, isRedirect, KEY_STORE_MESSAGE, NO_REDIRECT, REDIRECT_MESSAGE, SampleFailure, scrubFailure, scrubKey, toSampleFailure } from './failure.ts';
import type { ResolvedSource } from './gateway.ts';
import { AnthropicProvider } from './providers/anthropic.ts';
import { GeminiProvider } from './providers/gemini.ts';
import type { KeySourceOptions } from './providers/http.ts';
import { OpenAIProvider } from './providers/openai.ts';
import type { FetchLike, ModelProvider } from './types.ts';

/** Environment variables as a key's `${NAME}` reads them. */
export type SourceEnv = Readonly<Record<string, string | undefined>>;

/** The name a source may have: what a `ProviderRef` says, so never `harness:…`. */
export const SOURCE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** A key written as one environment variable (`${NAME}` or `${NAME:-default}`). */
export const ENV_KEY = /^\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-[^}]*)?\}$/;

/** Replaces `${NAME}` and `${NAME:-default}` with the environment's values (as `connectors.json` reads its strings). */
export function expandVariables(text: string, env: SourceEnv = {}): string {
  return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_match, name: string, fallback: string | undefined) => env[name] ?? fallback ?? '');
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Why a source's entry is unusable, or null. `modelsOptional`: a test of an endpoint before its models are chosen. */
export function providerProblem(value: unknown, modelsOptional = false): string | null {
  if (!isRecord(value)) return 'a source is an object.';
  if (!MODEL_PROVIDER_KINDS.includes(value.kind as ModelProviderKind)) return `kind: one of ${MODEL_PROVIDER_KINDS.join(', ')}.`;
  if (value.label !== undefined && (typeof value.label !== 'string' || value.label.length > 100)) return 'label: a short string.';
  if (value.baseUrl !== undefined) {
    if (typeof value.baseUrl !== 'string') return 'baseUrl: an http or https address.';
    let url: URL;
    try {
      url = new URL(value.baseUrl);
    } catch {
      return `baseUrl: ${value.baseUrl} is not an address.`;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'baseUrl: an http or https address.';
  }
  if (value.apiKey !== undefined && (typeof value.apiKey !== 'string' || value.apiKey.length > 4096 || /[\r\n]/.test(value.apiKey))) return 'apiKey: one line of text.';
  const models: unknown = value.models === undefined && modelsOptional ? {} : value.models;
  if (!isRecord(models)) return 'models: {default, quick?, complex?}.';
  const named = (model: unknown): boolean => typeof model === 'string' && !!model.trim();
  // Before a model is chosen (the form's "Fetch models"), the default may be absent or empty.
  if (!named(models.default) && !(modelsOptional && (models.default === undefined || models.default === ''))) return 'models.default: the model of the default tier.';
  for (const tier of ['quick', 'complex'] as const) {
    const model = models[tier];
    if (model !== undefined && (typeof model !== 'string' || !model.trim())) return `models.${tier}: a model name, or leave it out.`;
  }
  if (value.allowModels !== undefined && (!Array.isArray(value.allowModels) || value.allowModels.some((m) => typeof m !== 'string' || !m.trim()))) {
    return 'allowModels: a list of model names.';
  }
  if (value.effort !== undefined && !(SAMPLE_EFFORTS as readonly unknown[]).includes(value.effort)) return `effort: one of ${SAMPLE_EFFORTS.join(', ')}, or leave it out.`;
  return null;
}

/** A source's entry with only the known fields (anything else is dropped on the next write). */
export function cleanProvider(value: Record<string, unknown>): ModelProviderConfig {
  const models = (value.models ?? {}) as Record<string, string | undefined>;
  const tiers: TierModels = { default: models.default?.trim() ?? '' };
  if (models.quick?.trim()) tiers.quick = models.quick.trim();
  if (models.complex?.trim()) tiers.complex = models.complex.trim();
  return {
    kind: value.kind as ModelProviderKind,
    ...(typeof value.label === 'string' && value.label.trim() ? { label: value.label.trim() } : {}),
    ...(typeof value.baseUrl === 'string' && value.baseUrl ? { baseUrl: value.baseUrl } : {}),
    ...(typeof value.apiKey === 'string' && value.apiKey ? { apiKey: value.apiKey } : {}),
    models: tiers,
    ...(Array.isArray(value.allowModels) && value.allowModels.length ? { allowModels: (value.allowModels as string[]).map((m) => m.trim()) } : {}),
    ...((SAMPLE_EFFORTS as readonly unknown[]).includes(value.effort) ? { effort: value.effort as ModelProviderConfig['effort'] } : {}),
  };
}

/**
 * A model name an agent app's command line is given: no control characters, and never one its argument parser could
 * take for an option (it is passed as its own argument after `--model`).
 */
export const HARNESS_MODEL = /^[^\s\x00-\x1f\x7f-][^\x00-\x1f\x7f]{0,127}$/;

/** Why an agent app's command-line choice is unusable, or null (its profile's own checks are the host's). */
export function harnessChoiceProblem(value: unknown): string | null {
  if (!isRecord(value)) return 'a choice is {models?, effort?}.';
  if (value.models !== undefined) {
    if (!isRecord(value.models)) return 'models: {default?, quick?, complex?}.';
    for (const [tier, model] of Object.entries(value.models)) {
      if (tier !== 'default' && tier !== 'quick' && tier !== 'complex') return `models.${tier}: only default, quick and complex.`;
      // Empty: the tier is left out.
      if (model !== undefined && (typeof model !== 'string' || (model.trim() !== '' && !HARNESS_MODEL.test(model.trim())))) {
        return `models.${tier}: a model name (no spaces at the start, no leading -), or leave it out.`;
      }
    }
  }
  if (value.effort !== undefined && !(MODEL_EFFORTS as readonly unknown[]).includes(value.effort)) return `effort: one of ${MODEL_EFFORTS.join(', ')}, or leave it out.`;
  return null;
}

/** A checked choice with only the known fields; empty tiers left out. */
export function cleanHarnessChoice(value: Record<string, unknown>): HarnessModelChoice {
  const raw = (isRecord(value.models) ? value.models : {}) as Record<string, string | undefined>;
  const models: NonNullable<HarnessModelChoice['models']> = {};
  for (const tier of ['default', 'quick', 'complex'] as const) if (raw[tier]?.trim()) models[tier] = raw[tier]!.trim();
  return {
    ...(Object.keys(models).length ? { models } : {}),
    ...((MODEL_EFFORTS as readonly unknown[]).includes(value.effort) ? { effort: value.effort as ModelEffort } : {}),
  };
}

const chose = (choice: HarnessModelChoice): boolean => !!choice.effort || !!choice.models;

function cleanLimits(value: unknown): ModelLimitsConfig | undefined {
  if (!isRecord(value)) return undefined;
  const out: ModelLimitsConfig = {};
  const count = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;
  if (count(value.perArtifactPerHour)) out.perArtifactPerHour = value.perArtifactPerHour;
  if (count(value.maxOutputTokens) && value.maxOutputTokens > 0) out.maxOutputTokens = value.maxOutputTokens;
  if (count(value.perSourcePerDay)) out.perSourcePerDay = value.perSourcePerDay;
  return Object.keys(out).length ? out : undefined;
}

/** A `models.json` object as read (from a file, or a browser's storage): unusable entries are left out. */
export function modelsFileOf(raw: unknown): ModelsFile {
  const providers: Record<string, ModelProviderConfig> = {};
  if (!isRecord(raw)) return { providers };
  if (isRecord(raw.providers)) {
    for (const [name, value] of Object.entries(raw.providers)) {
      if (SOURCE_NAME.test(name) && !providerProblem(value)) providers[name] = cleanProvider(value as Record<string, unknown>);
    }
  }
  const limits = cleanLimits(raw.limits);
  const harness: Record<string, HarnessModelChoice> = {};
  if (isRecord(raw.harness)) {
    for (const [name, value] of Object.entries(raw.harness)) {
      if (!HARNESS_NAME.test(name) || harnessChoiceProblem(value)) continue;
      const choice = cleanHarnessChoice(value as Record<string, unknown>);
      if (chose(choice)) harness[name] = choice;
    }
  }
  // The media sources (media.ts) share the file: kept as read, their own checks drop what is unusable.
  const media = raw.media === undefined ? undefined : mediaConfigOf(raw.media);
  return {
    ...(typeof raw.default === 'string' && raw.default ? { default: raw.default } : {}),
    providers,
    ...(limits ? { limits } : {}),
    ...(Object.keys(harness).length ? { harness } : {}),
    ...(media && (Object.keys(media.sources).length || media.limits || media.dailyLimits || media.default || media.prefer) ? { media } : {}),
  };
}

/** `limits` with the defaults filled in. */
export function limitsOf(models: ModelsFile): Required<ModelLimitsConfig> {
  return {
    perArtifactPerHour: models.limits?.perArtifactPerHour ?? SAMPLE_DEFAULT_PER_ARTIFACT_PER_HOUR,
    maxOutputTokens: models.limits?.maxOutputTokens ?? SAMPLE_DEFAULT_MAX_OUTPUT_TOKENS,
    perSourcePerDay: models.limits?.perSourcePerDay ?? SAMPLE_DEFAULT_PER_SOURCE_PER_DAY,
  };
}

/** The base URL a source uses. */
export const baseUrlOf = (config: ModelProviderConfig): string => config.baseUrl ?? DEFAULT_MODEL_BASE_URLS[config.kind];

/** The name lists give a kind when a source has no label. */
export const KIND_LABELS: Readonly<Record<ModelProviderKind, string>> = Object.freeze({ openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Gemini' });

/** What a source is called in lists, dialogs and the usage mark. */
export const labelOf = (config: ModelProviderConfig): string => config.label ?? KIND_LABELS[config.kind];

/** A URL's host name, or `''`. */
export const hostOfUrl = (url: string): string => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

/** The key a source sends, read now (`${NAME}` from the environment); undefined when there is none, or only a reference to the key store. */
export function keyOf(config: ModelProviderConfig, env: SourceEnv = {}): string | undefined {
  if (!config.apiKey || isKeyReference(config.apiKey)) return undefined;
  const key = expandVariables(config.apiKey, env).trim();
  return key || undefined;
}

/** A source as lists show it: never the key. */
export function providerView(name: string, config: ModelProviderConfig, env: SourceEnv = {}): ModelProviderView {
  const baseUrl = baseUrlOf(config);
  const view: ModelProviderView = {
    name,
    kind: config.kind,
    label: labelOf(config),
    baseUrl,
    host: hostOfUrl(baseUrl),
    hasKey: !!config.apiKey,
    models: { ...config.models },
    allowModels: [...(config.allowModels ?? [])],
    ...(config.effort ? { effort: config.effort } : {}),
  };
  if (config.apiKey) {
    const variable = ENV_KEY.exec(config.apiKey);
    if (variable) view.keyEnv = { name: variable[1]!, set: !!env[variable[1]!] };
    else {
      const hint = keyHintOf(config.apiKey);
      if (hint) view.keyHint = hint;
    }
  }
  return view;
}

/** The source of a `models.json` provider kind. */
export function createKeyProvider(kind: ModelProviderKind, options: KeySourceOptions): ModelProvider {
  const provider = kind === 'anthropic' ? new AnthropicProvider(options) : kind === 'gemini' ? new GeminiProvider(options) : new OpenAIProvider(options);
  return keyScrubbed(provider, options.apiKey);
}

/** A source whose failures never carry its key, whole or in part ({@link scrubKey}): every message leaving it is clean. */
function keyScrubbed(provider: ModelProvider, key: string | undefined): ModelProvider {
  if (!key) return provider;
  return {
    describe: () => provider.describe(),
    round: async (request, onDelta, signal) => {
      try {
        return await provider.round(request, onDelta, signal);
      } catch (error) {
        throw scrubFailure(toSampleFailure(error), key);
      }
    },
  };
}

/** Why a source whose key is still a reference cannot answer: the key store gave no key, and the reference is never sent. */
const keyStoreFailure = (config: ModelProviderConfig): SampleFailure => new SampleFailure('session_expired', `${labelOf(config)}: ${KEY_STORE_MESSAGE}`);

/** The source a `models.json` entry stands for, ready for the gateway. */
export function keySource(name: string, config: ModelProviderConfig, options: { fetch?: FetchLike; env?: SourceEnv } = {}): ResolvedSource {
  const apiKey = keyOf(config, options.env);
  const provider = createKeyProvider(config.kind, {
    baseUrl: baseUrlOf(config),
    ...(apiKey ? { apiKey } : {}),
    models: config.models,
    label: labelOf(config),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  return {
    ref: name,
    provider,
    models: config.models,
    // Only a source with a key of the person's own can be drained: one without is not counted by the day.
    ...(config.apiKey ? { keyed: true } : {}),
    ...(config.apiKey && isKeyReference(config.apiKey) ? { problem: keyStoreFailure(config) } : {}),
    ...(config.allowModels?.length ? { allowModels: config.allowModels } : {}),
    ...(config.effort ? { effort: config.effort } : {}),
  };
}

/** A checked source entry from a request (a `provider` of `models.set` or `models.test`); throws `invalid_argument`. */
export function providerFrom(value: unknown, options: { modelsOptional?: boolean } = {}): ModelProviderConfig {
  const problem = providerProblem(value, options.modelsOptional);
  if (problem) throw new OpenArtifactsError('invalid_argument', `provider.${problem}`);
  const config = cleanProvider(value as Record<string, unknown>);
  if (config.apiKey && isKeyReference(config.apiKey)) throw new OpenArtifactsError('invalid_argument', `provider.apiKey: ${KEY_REFERENCE_MESSAGE}`);
  return config;
}

/** Checks a source name; throws `invalid_argument`. */
export function sourceName(value: unknown): string {
  if (typeof value !== 'string' || !SOURCE_NAME.test(value)) {
    throw new OpenArtifactsError('invalid_argument', 'name: 1-64 of A-Z a-z 0-9 . _ - (starting with a letter or digit).');
  }
  return value;
}

/** A URL's origin, or `''`. */
const originOfUrl = (url: string): string => {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
};

/**
 * What a request is told whose key is a reference to the key store: only the file has those. Taken from a request, one
 * would point a new address at the key of another source.
 */
export const KEY_REFERENCE_MESSAGE = 'this names a key in the key store. Enter the key itself.';

/** What a request that carries no key is told when its saved key may not follow it. */
export const KEY_REENTER_MESSAGE = 'apiKey: the kind or the address of this source changed, so its saved key is not sent there. Enter the key again.';

/** Whether a saved source's key may go to `next` (same kind, same endpoint origin): a key never follows a source elsewhere. */
export function keyMayFollow(before: ModelProviderConfig, next: Pick<ModelProviderConfig, 'kind' | 'baseUrl'>): boolean {
  return before.kind === next.kind && originOfUrl(baseUrlOf(before)) === originOfUrl(baseUrlOf(next as ModelProviderConfig));
}

/**
 * The saved key carried over to a request that sent none (`models.set`, `models.test`): only when the kind and the
 * endpoint origin are unchanged; otherwise `invalid_argument` ({@link KEY_REENTER_MESSAGE}). A request that sends
 * `apiKey` (even empty) says what it wants and is left alone.
 */
export function carryKey(config: ModelProviderConfig, before: ModelProviderConfig | undefined, provider: unknown): void {
  if (config.apiKey || !before?.apiKey || (typeof provider === 'object' && provider !== null && 'apiKey' in provider)) return;
  if (!keyMayFollow(before, config)) throw new OpenArtifactsError('invalid_argument', KEY_REENTER_MESSAGE);
  config.apiKey = before.apiKey;
}

/** What {@link applyModelsSet} changed, for the audit line (never a key). */
export interface ModelsSetChange {
  models: ModelsFile;
  said: string[];
}

/**
 * What the host says of an agent app's command-line choice: why it cannot take it (an app without a command line, an
 * effort its profile does not list), or null. A host without agent apps (a browser) leaves it out, and refuses them.
 */
export type HarnessChoiceCheck = (name: string, choice: HarnessModelChoice) => string | null;

/**
 * `models.set` applied to `models.json`: a source added or changed (one without `apiKey` keeps the key it had), made
 * the default, the limits changed, and an agent app's command-line choice set or forgotten ({@link HarnessChoiceCheck}).
 * Throws `invalid_argument` on a request it cannot apply.
 */
export function applyModelsSet(current: ModelsFile, request: Partial<ModelsSetRequest>, checkHarness?: HarnessChoiceCheck): ModelsSetChange {
  const next: ModelsFile = { ...current, providers: { ...current.providers } };
  const said: string[] = [];
  if (request.provider !== undefined) {
    const name = sourceName(request.name);
    const provider = providerFrom(request.provider);
    const before = current.providers[name];
    // A form that leaves the key field empty keeps the key (it never had it to send back), while the source stays where it was.
    carryKey(provider, before, request.provider);
    next.providers[name] = provider;
    const keyNote = provider.apiKey ? (ENV_KEY.test(provider.apiKey) ? ', key from the environment' : ', with a key') : ', no key';
    said.push(`${before ? 'changed' : 'added'} the model source ${name} (${provider.kind}, ${hostOfUrl(baseUrlOf(provider))}${keyNote})`);
  }
  if (request.makeDefault === true) {
    const name = sourceName(request.name);
    if (!next.providers[name]) throw new OpenArtifactsError('not_found', `No model source ${name}.`);
    next.default = name;
    said.push(`made ${name} the default model source`);
  }
  if (request.limits !== undefined) {
    if (!isRecord(request.limits)) throw new OpenArtifactsError('invalid_argument', 'limits: {perArtifactPerHour?, maxOutputTokens?, perSourcePerDay?}.');
    const { perArtifactPerHour, maxOutputTokens, perSourcePerDay } = request.limits;
    if (perArtifactPerHour !== undefined && (typeof perArtifactPerHour !== 'number' || !Number.isInteger(perArtifactPerHour) || perArtifactPerHour < 0)) {
      throw new OpenArtifactsError('invalid_argument', 'limits.perArtifactPerHour: a whole number, 0 for no hourly cap.');
    }
    if (maxOutputTokens !== undefined && (typeof maxOutputTokens !== 'number' || !Number.isInteger(maxOutputTokens) || maxOutputTokens <= 0)) {
      throw new OpenArtifactsError('invalid_argument', 'limits.maxOutputTokens: a whole number above 0.');
    }
    if (perSourcePerDay !== undefined && (typeof perSourcePerDay !== 'number' || !Number.isInteger(perSourcePerDay) || perSourcePerDay < 0)) {
      throw new OpenArtifactsError('invalid_argument', 'limits.perSourcePerDay: a whole number, 0 for no daily cap.');
    }
    const limits = {
      ...current.limits,
      ...(perArtifactPerHour !== undefined ? { perArtifactPerHour } : {}),
      ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
      ...(perSourcePerDay !== undefined ? { perSourcePerDay } : {}),
    };
    next.limits = limits;
    said.push(`set the model limits to ${JSON.stringify(limitsOf(next))}`);
  }
  if (request.harness !== undefined) {
    const asked = request.harness as unknown;
    if (!isRecord(asked) || typeof asked.name !== 'string' || !HARNESS_NAME.test(asked.name)) {
      throw new OpenArtifactsError('invalid_argument', 'harness: {name, choice}, name an agent app.');
    }
    const name = asked.name;
    const problem = harnessChoiceProblem(asked.choice);
    if (problem) throw new OpenArtifactsError('invalid_argument', `harness.choice.${problem}`);
    const choice = cleanHarnessChoice(asked.choice as Record<string, unknown>);
    const harness = { ...current.harness };
    if (chose(choice)) {
      const refused = checkHarness ? checkHarness(name, choice) : 'there are no agent apps here.';
      if (refused) throw new OpenArtifactsError('invalid_argument', `harness: ${refused}`);
      harness[name] = choice;
      said.push(`set the model of ${name}'s command line to ${JSON.stringify(choice)}`);
    } else {
      delete harness[name];
      said.push(`forgot the model chosen for ${name}'s command line`);
    }
    if (Object.keys(harness).length) next.harness = harness;
    else delete next.harness;
  }
  if (!said.length) throw new OpenArtifactsError('invalid_argument', 'models.set needs a provider (with its name), makeDefault, limits, or harness.');
  return { models: next, said };
}

/** `models.remove` applied: the source gone, and no longer the default. Null when there was no such source. */
export function removeSource(current: ModelsFile, name: string): ModelsFile | null {
  if (!current.providers[name]) return null;
  const providers = { ...current.providers };
  delete providers[name];
  const { default: was, ...rest } = current;
  return { ...rest, providers, ...(was && was !== name ? { default: was } : {}) };
}

/** How long a connection test may take, ms. */
export const SOURCE_TEST_MS = 30_000;

/**
 * Why a request the browser made never got an answer, when it can tell: `fetch` rejects with a bare `TypeError` both
 * for a refused CORS check and for a host it cannot reach, so the words name both (and, for an http endpoint seen from
 * an https page, that the browser blocks it). Null outside a browser, where the error says it itself.
 */
export type ReachProblem = (url: string, error: unknown) => string | null;

/** The endpoint's model list (ids), or the failure in the provider's words. */
export async function listModels(
  config: ModelProviderConfig,
  doFetch: FetchLike,
  signal: AbortSignal,
  env?: SourceEnv,
  reach?: ReachProblem,
): Promise<{ models: string[] } | { message: string; status?: number }> {
  if (config.apiKey && isKeyReference(config.apiKey)) return { message: keyStoreFailure(config).message };
  const base = baseUrlOf(config).replace(/\/+$/, '');
  const key = keyOf(config, env);
  const label = labelOf(config);
  let url: string;
  const headers: Record<string, string> = { accept: 'application/json' };
  if (config.kind === 'anthropic') {
    url = `${base}/v1/models?limit=1000`;
    headers['anthropic-version'] = '2023-06-01';
    // A browser call to Anthropic says so (its API asks for it on direct browser access).
    if (reach) headers['anthropic-dangerous-direct-browser-access'] = 'true';
    if (key) headers['x-api-key'] = key;
  } else if (config.kind === 'gemini') {
    url = `${base}/v1beta/models?pageSize=1000`;
    if (key) headers['x-goog-api-key'] = key;
  } else {
    url = `${base}/models`;
    if (key) headers.authorization = `Bearer ${key}`;
  }
  let response: Response;
  try {
    // A redirect is never followed (the key would go along): the person enters the final address.
    response = await doFetch(url, { method: 'GET', headers, signal, ...NO_REDIRECT });
  } catch (error) {
    if (signal.aborted) return { message: `${label} did not answer within ${SOURCE_TEST_MS / 1000} seconds.` };
    const why = reach?.(url, error);
    return { message: scrubKey(why ? `${label} could not be reached: ${why}` : `${label} could not be reached: ${error instanceof Error ? error.message : String(error)}`, key) };
  }
  if (isRedirect(response)) return { message: `${label} ${REDIRECT_MESSAGE}`, status: response.status || 302 };
  let text = '';
  try {
    text = await response.text();
  } catch {
    /* the status says enough */
  }
  if (!response.ok) return { message: scrubKey(failureFromStatus(response.status, errorMessageOf(text), label).message, key), status: response.status };
  try {
    const parsed = JSON.parse(text) as { data?: Array<{ id?: unknown }>; models?: Array<{ name?: unknown }> };
    const ids =
      config.kind === 'gemini'
        ? (parsed.models ?? []).map((m) => (typeof m.name === 'string' ? m.name.replace(/^models\//, '') : '')).filter(Boolean)
        : (parsed.data ?? []).map((m) => (typeof m.id === 'string' ? m.id : '')).filter(Boolean);
    return { models: [...new Set(ids)].sort() };
  } catch {
    return { message: `${label} answered with something that is not a model list.` };
  }
}

/**
 * `models.test` for one source entry: the endpoint's model list, then (with a default model) the shortest real
 * request. `name`: what the source is saved as, if it is.
 */
export async function testSource(
  config: ModelProviderConfig,
  options: { name?: string | null; fetch: FetchLike; env?: SourceEnv; reach?: ReachProblem; timeoutMs?: number },
): Promise<ModelsTestResult> {
  const timeout = options.timeoutMs ?? SOURCE_TEST_MS;
  const signal = AbortSignal.timeout(timeout);
  const listed = await listModels(config, options.fetch, signal, options.env, options.reach);
  const label = labelOf(config);
  if (!config.models.default) {
    // Nothing to ask yet: the list is the test.
    if ('models' in listed) return { ok: true, message: `${label} answered with ${listed.models.length} model(s).`, models: listed.models };
    return { ok: false, message: listed.message, ...(listed.status ? { status: listed.status } : {}) };
  }
  // A list that could not even be fetched (refused, unreachable): the request fails the same way, and says less.
  if (!('models' in listed) && listed.status === undefined && options.reach) return { ok: false, message: listed.message };
  const source = keySource(options.name ?? 'test', config, { fetch: options.fetch, ...(options.env ? { env: options.env } : {}) });
  if (source.problem) return { ok: false, message: source.problem.message };
  try {
    const round = await source.provider.round(
      { system: 'This is a connection test. Answer with the single word OK.', turns: [{ role: 'user', content: 'OK?' }], model: config.models.default, maxOutputTokens: 16 },
      () => {},
      signal,
    );
    return { ok: true, message: `${label} answered.`, model: round.model || config.models.default, ...('models' in listed ? { models: listed.models } : {}) };
  } catch (error) {
    const failure = signal.aborted ? null : toSampleFailure(error);
    return {
      ok: false,
      message: failure ? failure.message : `${label} did not answer within ${timeout / 1000} seconds.`,
      ...(failure?.status ? { status: failure.status } : {}),
      ...('models' in listed ? { models: listed.models } : {}),
    };
  }
}
