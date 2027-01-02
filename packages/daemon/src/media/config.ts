/**
 * The media part of `models.json` (`media`: the sources that make speech, transcripts, pictures, music, sound effects and video, each kind's default
 * source, the hourly limits, who makes each kind first): read and written with the rest of the file (mode 0600), so a
 * key here is kept like the model sources' keys. An `apiKey` is a literal or `${NAME}`, read from the environment when
 * a source runs, or a reference to this computer's key store, which the media service reads (key-keeper.ts); no view
 * built here carries a key.
 */

import {
  isKeyReference,
  isMediaPrefer,
  keyHintOf,
  MEDIA_KINDS,
  MEDIA_SOURCE_NAME,
  mediaConfigOf,
  mediaHarnessOf,
  mediaSourceProblem,
  cleanMediaSource,
  mediaToolResolve,
  OpenArtifactsError,
  type MediaConfig,
  type MediaKind,
  type MediaSetRequest,
  type MediaSourceConfig,
  type MediaSourceView,
  type ModelsFile,
} from '@openartifactsai/protocol';
import { ENV_KEY, KEY_REFERENCE_MESSAGE } from '@openartifactsai/model-gateway';
import { expandVariables, modelsFile, readModels, writeModels } from '../models/config.ts';

/** `models.json`'s `media`, as read (unusable entries left out). */
export function readMedia(file = modelsFile()): MediaConfig {
  return readModels(file).media ?? { sources: {} };
}

/** `models.json` with another `media`, the rest as it is. */
export function withMedia(models: ModelsFile, media: MediaConfig): ModelsFile {
  const empty = !Object.keys(media.sources).length && !media.limits && !media.dailyLimits && !media.default && !media.prefer;
  const { media: _was, ...rest } = models;
  return empty ? rest : { ...rest, media };
}

/** Writes `media` into `models.json`, its keys as given (the service writes through the key keeper). */
export function writeMedia(media: MediaConfig, file = modelsFile()): void {
  writeModels(withMedia(readModels(file), media), file);
}

/** The key a source runs with, read now; undefined when it has none (or its variable is unset, or it is only a reference). */
export function mediaKeyOf(config: MediaSourceConfig, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!config.apiKey || isKeyReference(config.apiKey)) return undefined;
  const value = expandVariables(config.apiKey, env);
  return value ? value : undefined;
}

/** The variable a `${NAME}` key names, or null for a literal key. */
export function keyVariableOf(apiKey: string | undefined): string | null {
  if (!apiKey) return null;
  const match = ENV_KEY.exec(apiKey);
  return match ? match[1]! : null;
}

const LOOPBACK = /^(127\.\d+\.\d+\.\d+|localhost|\[::1\]|::1)$/i;

/** Whether a source sends what it is given off this computer, as far as its entry says. */
export function remoteOf(config: MediaSourceConfig, described?: boolean): boolean {
  // A tool of a connector: what its mapping says (a shipped one says so; one of the person's own is taken to send).
  if (config.tool) {
    const resolved = mediaToolResolve(config);
    return described ?? ('problem' in resolved ? true : resolved.remote);
  }
  if (config.command) return described === true;
  if (!config.baseUrl) return true;
  try {
    return !LOOPBACK.test(new URL(config.baseUrl).hostname);
  } catch {
    return true;
  }
}

/** What lists call a source. */
export function mediaLabelOf(name: string, config: MediaSourceConfig, providerLabel?: string): string {
  if (config.label) return config.label;
  if (config.provider) return providerLabel ?? config.provider;
  // A tool of a connector: its shipped mapping's name, else the name the person gave it.
  if (config.tool) {
    const resolved = mediaToolResolve(config);
    return !('problem' in resolved) && resolved.label ? resolved.label : name;
  }
  // A program of the person's: the name they gave it (its program is often just `node`).
  return name;
}

/** A source as lists show it: never the key. */
export function mediaSourceView(name: string, config: MediaSourceConfig, env: NodeJS.ProcessEnv = process.env, providerLabel?: string): MediaSourceView {
  const variable = keyVariableOf(config.apiKey);
  const hint = config.apiKey && !variable ? keyHintOf(config.apiKey) : undefined;
  return {
    name,
    label: mediaLabelOf(name, config, providerLabel),
    ...(config.provider ? { provider: config.provider } : {}),
    ...(config.command ? { command: [...config.command] } : {}),
    kinds: [...config.kinds],
    ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}),
    hasKey: !!config.apiKey,
    ...(hint ? { keyHint: hint } : {}),
    ...(variable ? { keyEnv: { name: variable, set: !!env[variable] } } : {}),
    remote: remoteOf(config),
    ...(config.speech ? { speech: { ...config.speech } } : {}),
    ...(config.transcript ? { transcript: { ...config.transcript } } : {}),
    ...(config.image ? { image: { ...config.image } } : {}),
    ...(config.music ? { music: { ...config.music } } : {}),
    ...(config.sfx ? { sfx: { ...config.sfx } } : {}),
    ...(config.video ? { video: { ...config.video } } : {}),
    ...(config.tool ? { tool: { ...config.tool } } : {}),
    ...(config.preset ? { preset: config.preset } : {}),
    ...(config.map ? { map: JSON.parse(JSON.stringify(config.map)) as MediaSourceView['map'] } : {}),
  };
}

/** A source name a request gives, checked. */
export function mediaSourceName(value: unknown): string {
  if (typeof value !== 'string' || !MEDIA_SOURCE_NAME.test(value)) {
    throw new OpenArtifactsError('invalid_argument', 'name: the source\'s name, letters, digits, dot, dash or underscore (up to 64).');
  }
  return value;
}

/** A source entry a request gives, checked and cleaned. */
export function mediaSourceFrom(value: unknown): MediaSourceConfig {
  const problem = mediaSourceProblem(value);
  if (problem) throw new OpenArtifactsError('invalid_argument', `source.${problem}`);
  const source = cleanMediaSource(value as Record<string, unknown>);
  if (source.apiKey && isKeyReference(source.apiKey)) throw new OpenArtifactsError('invalid_argument', `source.apiKey: ${KEY_REFERENCE_MESSAGE}`);
  return source;
}

const kindsOf = (value: unknown, field: string): MediaKind[] => {
  if (!Array.isArray(value) || value.some((k) => !MEDIA_KINDS.includes(k as MediaKind))) {
    throw new OpenArtifactsError('invalid_argument', `${field}: a list of ${MEDIA_KINDS.join(', ')}.`);
  }
  return [...new Set(value as MediaKind[])];
};

/** The limits a request changes, over the ones there are. */
function limitsFrom(value: unknown, before: Partial<Record<MediaKind, number>> | undefined, field: 'limits' | 'dailyLimits'): Partial<Record<MediaKind, number>> {
  const [counted, none] = field === 'limits' ? ['calls per artifact per hour', 'no hourly cap'] : ['calls per source with a key per day', 'no daily cap'];
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new OpenArtifactsError('invalid_argument', `${field}: {${MEDIA_KINDS.map((k) => `${k}?`).join(', ')}}, ${counted}.`);
  const set: Partial<Record<MediaKind, number>> = { ...before };
  for (const [kind, n] of Object.entries(value)) {
    if (!MEDIA_KINDS.includes(kind as MediaKind)) throw new OpenArtifactsError('invalid_argument', `${field}.${kind}: not a media kind.`);
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) throw new OpenArtifactsError('invalid_argument', `${field}.${kind}: a whole number, 0 for ${none}.`);
    set[kind as MediaKind] = n;
  }
  return set;
}

/** What {@link applyMediaSet} answers: the new `media`, and what it did in words (for the audit line). */
export interface MediaSetChange {
  media: MediaConfig;
  said: string[];
}

/**
 * `media.set` applied: a source added or changed (one sent without `apiKey` keeps the key it had while its provider and
 * address stay), kinds made its default (the first source of a kind becomes its default by itself), a kind's default
 * forgotten, the limits changed, who makes a kind first (`prefer`: `app`, the default, is written as no entry). Throws
 * `invalid_argument` or `not_found` on a request it cannot apply.
 */
export function applyMediaSet(current: MediaConfig, request: Partial<MediaSetRequest>, harnessKinds?: (harness: string) => MediaKind[] | null): MediaSetChange {
  const next: MediaConfig = mediaConfigOf(JSON.parse(JSON.stringify(current)));
  const defaults: Partial<Record<MediaKind, string>> = { ...next.default };
  const said: string[] = [];
  if (request.source !== undefined) {
    const name = mediaSourceName(request.name);
    const source = mediaSourceFrom(request.source);
    // A tool of a connector: its shipped mapping is this version's, for that tool, and the mapping makes its kinds.
    if (source.tool) {
      const resolved = mediaToolResolve(source);
      if ('problem' in resolved) throw new OpenArtifactsError('invalid_argument', `source: ${resolved.problem}`);
    }
    const before = next.sources[name];
    const sent = request.source as unknown as Record<string, unknown>;
    // A form that leaves the key empty keeps the key, unless the key would now go somewhere else.
    if (!('apiKey' in sent) && before?.apiKey && before.provider === source.provider && before.baseUrl === source.baseUrl && JSON.stringify(before.command) === JSON.stringify(source.command)) {
      source.apiKey = before.apiKey;
    }
    // Lists never show a source's options or timeout (Settings edits what it sees): a change that leaves them out keeps
    // them.
    if (before && !('options' in sent) && before.options !== undefined) source.options = before.options;
    if (before && !('timeoutMs' in sent) && before.timeoutMs !== undefined) source.timeoutMs = before.timeoutMs;
    next.sources[name] = source;
    const keyNote = source.apiKey ? (keyVariableOf(source.apiKey) ? ', key from the environment' : ', with a key') : ', no key';
    const what = source.provider ? `provider ${source.provider}` : source.tool ? `tool ${source.tool.name} of ${source.tool.server}` : `command ${source.command?.[0] ?? ''}`;
    said.push(`${before ? 'changed' : 'added'} the media source ${name} (${what}, ${source.kinds.join('/')}${keyNote})`);
    // A kind it no longer answers stops being its default.
    for (const kind of MEDIA_KINDS) if (defaults[kind] === name && !source.kinds.includes(kind)) delete defaults[kind];
    // The first source of a kind answers it.
    for (const kind of source.kinds) {
      if (!defaults[kind]) {
        defaults[kind] = name;
        said.push(`made ${name} the ${kind} source`);
      }
    }
  }
  if (request.makeDefault !== undefined) {
    const harness = typeof request.name === 'string' ? mediaHarnessOf(request.name) : null;
    const name = harness ? (request.name as string) : mediaSourceName(request.name);
    // An agent app's adapter: one connected (or seen) with `caps.media`.
    const kinds = harness ? harnessKinds?.(harness) : next.sources[name]?.kinds;
    if (!kinds) throw new OpenArtifactsError('not_found', harness ? `No agent app ${harness} makes media here (its adapter declares no caps.media).` : `No media source ${name}.`);
    for (const kind of kindsOf(request.makeDefault, 'makeDefault')) {
      if (!kinds.includes(kind)) throw new OpenArtifactsError('invalid_argument', `${name} does not answer ${kind}.`);
      if (defaults[kind] !== name) said.push(`made ${name} the ${kind} source`);
      defaults[kind] = name;
    }
  }
  if (request.unsetDefault !== undefined) {
    for (const kind of kindsOf(request.unsetDefault, 'unsetDefault')) {
      if (defaults[kind]) said.push(`forgot the ${kind} source (${defaults[kind]})`);
      delete defaults[kind];
    }
  }
  if (request.limits !== undefined) {
    next.limits = limitsFrom(request.limits, next.limits, 'limits');
    said.push(`set the media limits to ${JSON.stringify(next.limits)}`);
  }
  if (request.dailyLimits !== undefined) {
    next.dailyLimits = limitsFrom(request.dailyLimits, next.dailyLimits, 'dailyLimits');
    said.push(`set the daily media limits to ${JSON.stringify(next.dailyLimits)}`);
  }
  if (request.prefer !== undefined) {
    const prefer = request.prefer as unknown;
    if (!prefer || typeof prefer !== 'object' || Array.isArray(prefer)) throw new OpenArtifactsError('invalid_argument', `prefer: {${MEDIA_KINDS.map((k) => `${k}?`).join(', ')}}, each "app" or "source".`);
    const set: Partial<Record<MediaKind, 'source'>> = { ...next.prefer } as Partial<Record<MediaKind, 'source'>>;
    for (const [kind, value] of Object.entries(prefer as Record<string, unknown>)) {
      if (!MEDIA_KINDS.includes(kind as MediaKind)) throw new OpenArtifactsError('invalid_argument', `prefer.${kind}: not a media kind.`);
      if (!isMediaPrefer(value)) throw new OpenArtifactsError('invalid_argument', `prefer.${kind}: "app" (the agent app's own first, the default) or "source" (always the person's source).`);
      const was = set[kind as MediaKind] ?? 'app';
      if (value === 'source') set[kind as MediaKind] = 'source';
      else delete set[kind as MediaKind];
      if (was !== value) said.push(value === 'source' ? `made ${kind} always come from the person's source` : `let the agent app's own ${kind} come first again`);
    }
    if (Object.keys(set).length) next.prefer = set;
    else delete next.prefer;
    if (!said.length) said.push(`left the media preferences as they were (${JSON.stringify(prefer)})`);
  }
  if (!said.length && request.source === undefined && request.makeDefault === undefined && request.unsetDefault === undefined && request.limits === undefined && request.dailyLimits === undefined && request.prefer === undefined) {
    throw new OpenArtifactsError('invalid_argument', 'media.set needs a source (with its name), makeDefault, unsetDefault, limits, dailyLimits or prefer.');
  }
  if (Object.keys(defaults).length) next.default = defaults;
  else delete next.default;
  return { media: next, said };
}

/** `media.remove` applied: the source gone, and no longer a default. Null when there was no such source. */
export function removeMediaSource(current: MediaConfig, name: string): MediaConfig | null {
  if (!current.sources[name]) return null;
  const sources = { ...current.sources };
  delete sources[name];
  const defaults: Partial<Record<MediaKind, string>> = {};
  for (const kind of MEDIA_KINDS) {
    const was = current.default?.[kind];
    if (was && was !== name) defaults[kind] = was;
  }
  return {
    sources,
    ...(Object.keys(defaults).length ? { default: defaults } : {}),
    ...(current.limits ? { limits: current.limits } : {}),
    ...(current.dailyLimits ? { dailyLimits: current.dailyLimits } : {}),
    ...(current.prefer ? { prefer: current.prefer } : {}),
  };
}
