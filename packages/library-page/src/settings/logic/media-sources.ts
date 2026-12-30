/**
 * Settings → Models' media part without the DOM: who answers each kind (speech, transcription, image generation, music,
 * sound effects, video generation), the
 * add-a-media-source steps' draft and what is wrong with it, and the `media.*` calls the part makes, with their bodies.
 * A key typed into the steps leaves only in the bodies of `media.set`, `media.test` and `media.describe`, to the
 * daemon; a saved key never comes back (its last four characters, or the variable it is read from, at most).
 */

import {
  MEDIA_KINDS,
  MEDIA_LIBRARY_ROUTES,
  MEDIA_SOURCE_NAME,
  type MediaDescribeRequest,
  type MediaDescribeResult,
  type MediaInstallResult,
  type MediaKind,
  type MediaKindSettings,
  type MediaKindState,
  type MediaListResponse,
  type MediaPrefer,
  type MediaProviderInfo,
  type MediaSetRequest,
  type MediaSourceConfig,
  type MediaSourceView,
  type MediaSuggestion,
  type MediaTestRequest,
  type MediaTestResult,
  type SiteMediaKindState,
} from '@openartifactsai/protocol';
import type { SettingsApi } from '../../api.ts';
import type { SettingsKey } from '../words.ts';
import { isHttpAddress } from './model-sources.ts';
import { mediaToolBaseName, mediaToolDefaultLabel, mediaToolDraftOfView, mediaToolFields, mediaToolSameOrigin, mediaToolStepProblem } from './media-tool-sources.ts';

/** Each kind's words: its name in a list (`Speech`), and the noun a sentence takes (`speech`, `images`). */
export const MEDIA_KIND_WORDS: Readonly<Record<MediaKind, { label: SettingsKey; noun: SettingsKey }>> = Object.freeze({
  speech: { label: 'mediaKindSpeech', noun: 'mediaNounSpeech' },
  transcript: { label: 'mediaKindTranscript', noun: 'mediaNounTranscript' },
  image: { label: 'mediaKindImage', noun: 'mediaNounImage' },
  music: { label: 'mediaKindMusic', noun: 'mediaNounMusic' },
  sfx: { label: 'mediaKindSfx', noun: 'mediaNounSfx' },
  video: { label: 'mediaKindVideo', noun: 'mediaNounVideo' },
});

/**
 * Whether the media part is shown: media sources run on this computer, so a site's page (whose model keys are kept in
 * the browser, `browserKeys`) shows none of it, and never asks for `media.list`, unless the site's pages make media
 * with sources kept in the browser (`browserMedia`).
 */
export const mediaShown = (api: Pick<SettingsApi, 'browserKeys' | 'browserMedia'>): boolean => !api.browserKeys || !!api.browserMedia;

/** Where a provider's calls go, as a browser's key hint names it (`{host}`): the address given, else the provider's own. */
export function mediaKeyHost(draft: Pick<MediaDraft, 'baseUrl'>, info: Pick<MediaProviderInfo, 'baseUrl' | 'label'> | undefined): string {
  for (const address of [draft.baseUrl.trim(), info?.baseUrl ?? '']) {
    if (!address) continue;
    try {
      return new URL(address).host;
    } catch {
      /* not an address yet */
    }
  }
  return info?.label ?? '';
}

// ---- the calls ------------------------------------------------------------------------------------------------------

/** `media.set`'s body that sets who makes a kind first: the agent app's own tool (`app`) or always their source. */
export function mediaPreferRequest(kind: MediaKind, prefer: MediaPrefer): MediaSetRequest {
  return { prefer: { [kind]: prefer } };
}

/** `media.set`'s body that makes a saved source a kind's (`name`), or leaves the kind with none (`''`). */
export function mediaDefaultRequest(kind: MediaKind, name: string): MediaSetRequest {
  return name ? { name, makeDefault: [kind] } : { unsetDefault: [kind] };
}

/**
 * A name no saved source has: `base`, else `alternative` (when given), else `base-2`, `base-3`… A suggestion taken twice,
 * or a second source of one provider, gets a name of its own rather than replacing the first.
 */
export function freeMediaName(base: string, taken: readonly string[], alternative?: string): string {
  if (!taken.includes(base)) return base;
  if (alternative && !taken.includes(alternative)) return alternative;
  for (let n = 2; ; n++) if (!taken.includes(`${base}-${n}`)) return `${base}-${n}`;
}

/**
 * `media.set`'s body for a key found in the environment, once the person chose it: the provider as a source of that
 * kind, its key read from the variable (`${NAME}`, never the value), made the kind's source. The daemon never uses such
 * a key by itself.
 */
export function mediaSuggestionRequest(suggestion: MediaSuggestion, sources: readonly Pick<MediaSourceView, 'name'>[]): MediaSetRequest {
  const name = freeMediaName(
    suggestion.provider,
    sources.map((s) => s.name),
    `${suggestion.provider}-${suggestion.kind}`,
  );
  return { name, source: { provider: suggestion.provider, kinds: [suggestion.kind], apiKey: `\${${suggestion.env}}` }, makeDefault: [suggestion.kind] };
}

/** The `media.*` routes the part calls, each with the body it sends. A refusal throws (the daemon's words as its message). */
export function mediaActions(api: Pick<SettingsApi, 'call'>) {
  const R = MEDIA_LIBRARY_ROUTES;
  return {
    list: () => api.call<MediaListResponse>(R.mediaList),
    setDefault: (kind: MediaKind, name: string) => api.call<MediaListResponse>(R.mediaSet, { body: mediaDefaultRequest(kind, name) }),
    setPrefer: (kind: MediaKind, prefer: MediaPrefer) => api.call<MediaListResponse>(R.mediaSet, { body: mediaPreferRequest(kind, prefer) }),
    useSuggestion: (suggestion: MediaSuggestion, sources: readonly Pick<MediaSourceView, 'name'>[]) =>
      api.call<MediaListResponse>(R.mediaSet, { body: mediaSuggestionRequest(suggestion, sources) }),
    save: (request: MediaSetRequest) => api.call<MediaListResponse>(R.mediaSet, { body: request }),
    remove: (name: string) => api.call<MediaListResponse>(R.mediaRemove, { body: { name } }),
    test: (request: MediaTestRequest) => api.call<MediaTestResult>(R.mediaTest, { body: request }),
    describe: (request: MediaDescribeRequest) => api.call<MediaDescribeResult>(R.mediaDescribe, { body: request }),
    install: () => api.call<MediaInstallResult>(R.mediaInstall),
  };
}

// ---- the kinds' rows ------------------------------------------------------------------------------------------------

/** One kind as its row shows it. */
export interface MediaKindRow {
  kind: MediaKind;
  /** The saved source that answers it, or null (not set up). */
  source: MediaSourceView | null;
  /** The saved sources that make it: the row's choices. */
  choices: MediaSourceView[];
  /** It answers now (a key read from a variable that is not set does not). */
  available: boolean;
  /** Why not, or what happens about it (the providers are downloaded on first use), in the daemon's words. */
  reason?: string;
  /** Keys found in the environment that could answer it: offered, never used until chosen. */
  suggestions: MediaSuggestion[];
  /** The artifact types whose manifest says they use it (their names as they are, not translated). */
  types: MediaKindType[];
  /** Who makes it first: the agent app's own tool (`app`, also from a daemon that does not say) or the source. */
  prefer: MediaPrefer;
  /** No site makes it (video, on a site): {@link reason} says why, with or without a source, and nothing is set up for it. */
  notOnSite?: true;
}

/** An artifact type that uses a kind, as `media.list` names it. */
export type MediaKindType = NonNullable<MediaKindState['types']>[number];

/** The types a kind's state names, without nameless ones (nothing to show); none from a daemon that does not say. */
const typesOf = (state: MediaKindState | undefined): MediaKindType[] => (state?.types ?? []).filter((t) => t.name !== '');

/** Every kind's row, in {@link MEDIA_KINDS}' order. */
export function mediaKindRows(media: MediaListResponse): MediaKindRow[] {
  return MEDIA_KINDS.map((kind) => {
    const state = media.kinds.find((k) => k.kind === kind) as SiteMediaKindState | undefined;
    const name = state?.source ?? media.default[kind] ?? null;
    const source = (name && media.sources.find((s) => s.name === name)) || null;
    return {
      kind,
      source,
      choices: media.sources.filter((s) => s.kinds.includes(kind)),
      available: state ? state.available : !!source,
      // Without a source the daemon's reason is where to set one up: this part is that place, so it says nothing
      // (unless no source could make it here: then why).
      ...((source || state?.notOnSite) && state?.reason ? { reason: state.reason } : {}),
      ...(state?.notOnSite ? { notOnSite: true as const } : {}),
      suggestions: media.suggestions.filter((s) => s.kind === kind),
      types: typesOf(state),
      prefer: media.prefer?.[kind] ?? 'app',
    };
  });
}

/** The providers that make a kind. */
export const mediaProvidersFor = (kind: MediaKind, providers: readonly MediaProviderInfo[]): MediaProviderInfo[] => providers.filter((p) => p.kinds.includes(kind));

/** What lists call a source when it has no label of its own: its provider's name, or its program's. */
export function mediaDefaultLabel(view: Pick<MediaSourceView, 'name' | 'provider' | 'command'> & Partial<Pick<MediaSourceView, 'tool' | 'preset'>>, providers: readonly MediaProviderInfo[]): string {
  if (view.tool) return mediaToolDefaultLabel(view);
  if (view.provider) return providers.find((p) => p.provider === view.provider)?.label ?? view.provider;
  const program = view.command?.[0] ?? view.name;
  return program.split(/[\\/]/).pop() || view.name;
}

/** How a saved source's key reads in its row: the variable it comes from (and whether it is set), its last four characters, or none. */
export function mediaKeyWords(view: Pick<MediaSourceView, 'hasKey' | 'keyHint' | 'keyEnv'>): { key: SettingsKey; params?: Record<string, string>; warning?: boolean } {
  if (view.keyEnv) return { key: view.keyEnv.set ? 'mediaKeyFromEnv' : 'mediaKeyFromEnvUnset', params: { name: view.keyEnv.name }, ...(view.keyEnv.set ? {} : { warning: true }) };
  // A short key's last characters are not shown.
  if (view.hasKey) return view.keyHint ? { key: 'mediaKeyEnding', params: { last: view.keyHint.slice(-4) } } : { key: 'sendSecretSaved' };
  return { key: 'modelsNoKey' };
}

/** A saved key as the steps show it while it is kept: `${NAME}` or `…abcd`; '' when there is none. */
export function mediaSavedKeyText(view: Pick<MediaSourceView, 'hasKey' | 'keyHint' | 'keyEnv'>): string {
  if (view.keyEnv) return `\${${view.keyEnv.name}}`;
  if (view.hasKey) return view.keyHint ? `…${view.keyHint.slice(-4)}` : '••••';
  return '';
}

// ---- command lines --------------------------------------------------------------------------------------------------

/**
 * A command line as typed, split into the program and its arguments: at spaces, except inside single or double quotes
 * (which are dropped). No escapes, so a Windows path keeps its backslashes. The daemon runs the list without a shell.
 */
export function splitCommandLine(line: string): string[] {
  const parts: string[] = [];
  let current = '';
  let started = false;
  let quote: '"' | "'" | null = null;
  for (const ch of line) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started) parts.push(current);
      current = '';
      started = false;
    } else {
      current += ch;
      started = true;
    }
  }
  if (started) parts.push(current);
  return parts;
}

/** A command's parts as one line {@link splitCommandLine} reads back the same: a part with a space or a quote in quotes. */
export function joinCommandLine(parts: readonly string[]): string {
  return parts.map((part) => (part === '' || /[\s"']/.test(part) ? (part.includes('"') ? `'${part}'` : `"${part}"`) : part)).join(' ');
}

// ---- the add-a-source steps -----------------------------------------------------------------------------------------

/** Who makes it: a vendor the provider package knows, or a program of the person's own. */
export type MediaOrigin = 'provider' | 'command' | 'tool';
/** Where the key comes from: a variable read when the source runs, a key pasted (saved in `models.json`), or none. */
export type MediaKeyMode = 'env' | 'paste' | 'none';

/** The steps' fields as typed. */
export interface MediaDraft {
  origin: MediaOrigin;
  /** The provider's id (origin `provider`). */
  provider: string;
  /** The command line as typed (origin `command`). */
  command: string;
  kinds: MediaKind[];
  /** Its name in `models.json` (what the defaults and the usage records say). */
  name: string;
  keyMode: MediaKeyMode;
  /** The variable's name (`env`). */
  keyEnv: string;
  /** The key as pasted (`paste`); empty while changing a saved source keeps its key. */
  apiKey: string;
  /** Another address for the provider's service; empty: its own. */
  baseUrl: string;
  /** Each kind's model; empty: the source's default. */
  models: Partial<Record<MediaKind, string>>;
  /** Speech: the voice a request without one gets; empty: the source's default. */
  voice: string;
  /** "Make it the source for <kind>", when that kind has a source already. */
  makeDefault: boolean;
  /** The connector (origin `tool`): its name in `connectors.json`, or `host:<name>`. */
  server?: string;
  /** The tool of it (origin `tool`). */
  tool?: string;
  /** The shipped mapping (origin `tool`); empty: the person's own. */
  preset?: string;
  /** The person's own mapping as typed, JSON (origin `tool`). */
  mapText?: string;
}

/** A variable's name as a key's `${NAME}` takes it. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The kinds in {@link MEDIA_KINDS}' order. */
const ordered = (kinds: Iterable<MediaKind>): MediaKind[] => {
  const set = new Set(kinds);
  return MEDIA_KINDS.filter((kind) => set.has(kind));
};

/** The name a new source gets for what it is: the provider's id, or `my-<kind>`, made free of the saved ones. */
export function mediaDefaultName(draft: Pick<MediaDraft, 'origin' | 'provider' | 'kinds'> & Partial<Pick<MediaDraft, 'tool' | 'preset'>>, kind: MediaKind, taken: readonly string[]): string {
  if (draft.origin === 'provider' && draft.provider) return freeMediaName(draft.provider, taken, `${draft.provider}-${kind}`);
  if (draft.origin === 'tool' && (draft.tool || draft.preset)) return freeMediaName(mediaToolBaseName(draft), taken, `${mediaToolBaseName(draft)}-${kind}`);
  return freeMediaName(`my-${kind}`, taken);
}

/**
 * The draft with another provider: the kinds it makes of those chosen (else the first it makes), its key from the
 * variable the environment has (a suggestion's) or else pasted, and the address, models and voice of the last one
 * forgotten (they were that provider's).
 */
export function withMediaProvider(draft: MediaDraft, info: MediaProviderInfo | undefined, suggestions: readonly MediaSuggestion[] = []): MediaDraft {
  const kinds = info ? draft.kinds.filter((k) => info.kinds.includes(k)) : draft.kinds;
  const found = info ? suggestions.find((s) => s.provider === info.provider) : undefined;
  return {
    ...draft,
    origin: 'provider',
    provider: info?.provider ?? '',
    kinds: kinds.length || !info?.kinds[0] ? kinds : [info.kinds[0]],
    keyMode: info && !info.key ? 'none' : found ? 'env' : 'paste',
    keyEnv: found?.env ?? info?.keyEnv[0] ?? '',
    apiKey: '',
    baseUrl: '',
    models: {},
    voice: '',
  };
}

/** The draft as a program of the person's own: no key unless they choose one. */
export function withMediaCommand(draft: MediaDraft): MediaDraft {
  return { ...draft, origin: 'command', keyMode: 'none', keyEnv: '', apiKey: '', baseUrl: '', models: {}, voice: '' };
}

/**
 * A new draft for a kind: the provider whose key the environment has first (it answers at once), else the first that
 * makes the kind; with no provider here (the package is not downloaded yet), none chosen.
 */
export function newMediaDraft(kind: MediaKind, media: Pick<MediaListResponse, 'providers' | 'suggestions' | 'sources'>): MediaDraft {
  const offered = mediaProvidersFor(kind, media.providers);
  const suggested = media.suggestions.find((s) => s.kind === kind && offered.some((p) => p.provider === s.provider));
  const info = offered.find((p) => p.provider === suggested?.provider) ?? offered[0];
  const blank: MediaDraft = { origin: 'provider', provider: '', command: '', kinds: [kind], name: '', keyMode: 'paste', keyEnv: '', apiKey: '', baseUrl: '', models: {}, voice: '', makeDefault: false };
  const draft = withMediaProvider(blank, info, media.suggestions.filter((s) => s.kind === kind));
  return { ...draft, name: mediaDefaultName(draft, kind, media.sources.map((s) => s.name)) };
}

/** The draft of a saved source, to change it: the key field starts empty (left so, the saved key stays). */
export function mediaDraftOfView(view: MediaSourceView, providers: readonly MediaProviderInfo[]): MediaDraft {
  if (view.tool) return mediaToolDraftOfView(view);
  const info = view.provider ? providers.find((p) => p.provider === view.provider) : undefined;
  const keyMode: MediaKeyMode = view.keyEnv ? 'env' : view.hasKey ? 'paste' : info?.key === false || view.command ? 'none' : 'paste';
  const models: Partial<Record<MediaKind, string>> = {};
  for (const kind of view.kinds) if (typeof view[kind]?.model === 'string') models[kind] = view[kind]!.model!;
  return {
    origin: view.command ? 'command' : 'provider',
    provider: view.provider ?? '',
    command: view.command ? joinCommandLine(view.command) : '',
    kinds: ordered(view.kinds),
    name: view.name,
    keyMode,
    keyEnv: view.keyEnv?.name ?? info?.keyEnv[0] ?? '',
    apiKey: '',
    baseUrl: view.baseUrl ?? '',
    models,
    voice: typeof view.speech?.voice === 'string' ? view.speech.voice : '',
    makeDefault: false,
  };
}

/** The draft with a kind added or taken away. */
export const withMediaKind = (draft: MediaDraft, kind: MediaKind, on: boolean): MediaDraft => ({
  ...draft,
  kinds: ordered(on ? [...draft.kinds, kind] : draft.kinds.filter((k) => k !== kind)),
});

/** The draft is still the saved source's provider or program, so what was saved for it (its models, a voice) applies. */
const sameOrigin = (draft: MediaDraft, editing: MediaSourceView): boolean =>
  draft.origin === 'tool' || editing.tool
    ? mediaToolSameOrigin(draft, editing)
    : draft.origin === 'provider' ? !editing.command && editing.provider === draft.provider : !editing.provider && JSON.stringify(editing.command ?? []) === JSON.stringify(splitCommandLine(draft.command));

/** The address the source is saved with: the one typed for a provider; a program's stays what it was. */
const baseUrlOf = (draft: MediaDraft, editing: MediaSourceView | null): string | undefined =>
  (draft.origin === 'provider' ? draft.baseUrl.trim() : (editing?.baseUrl ?? '')) || undefined;

/**
 * Whether a saved source sent without a key keeps it: the daemon keeps it only while the provider, the address and the
 * program stay, so a key never goes somewhere it was not saved for.
 */
export function mediaKeyStays(draft: MediaDraft, editing: MediaSourceView): boolean {
  return sameOrigin(draft, editing) && (editing.baseUrl || undefined) === baseUrlOf(draft, editing);
}

/** The `apiKey` the source is sent with: `${NAME}`, the key pasted, `''` to forget a saved one, or none (the saved one stays). */
function apiKeyOf(draft: MediaDraft, editing: MediaSourceView | null): string | undefined {
  if (draft.keyMode === 'env') return `\${${draft.keyEnv.trim()}}`;
  if (draft.keyMode === 'paste') return draft.apiKey.trim() || undefined;
  return editing?.hasKey ? '' : undefined;
}

/**
 * The source the draft is, as `models.json` takes it. Changing a saved source keeps a label of its own and the settings
 * it had for each kind (model tiers, anything else written there) while its provider or program stays; only the model
 * and the voice are the draft's. Left empty, the key field sends no `apiKey` at all: the daemon keeps the saved key.
 */
export function mediaSourceOf(draft: MediaDraft, editing: MediaSourceView | null, providers: readonly MediaProviderInfo[]): MediaSourceConfig {
  const kinds = ordered(draft.kinds);
  const source: MediaSourceConfig = { kinds };
  if (draft.origin === 'provider') source.provider = draft.provider;
  else if (draft.origin === 'tool') Object.assign(source, mediaToolFields(draft));
  else source.command = splitCommandLine(draft.command);
  if (editing && editing.label !== mediaDefaultLabel(editing, providers)) source.label = editing.label;
  const baseUrl = baseUrlOf(draft, editing);
  // A tool of a connector has no address or key of its own here: the connector keeps them.
  if (baseUrl && draft.origin !== 'tool') source.baseUrl = baseUrl;
  const apiKey = apiKeyOf(draft, editing);
  if (apiKey !== undefined && draft.origin !== 'tool') source.apiKey = apiKey;
  const carried = editing && sameOrigin(draft, editing) ? editing : null;
  for (const kind of kinds) {
    const settings: MediaKindSettings = { ...(carried?.[kind] ?? {}) };
    const model = draft.models[kind]?.trim() ?? '';
    if (model) settings.model = model;
    else delete settings.model;
    if (kind === 'speech') {
      const voice = draft.voice.trim();
      if (voice) settings.voice = voice;
      else delete settings.voice;
    }
    if (Object.keys(settings).length) source[kind] = settings;
  }
  return source;
}

/** What the first step lacks: the provider, or the program and what it makes. */
export function mediaStepOneProblem(draft: MediaDraft): SettingsKey | null {
  if (draft.origin === 'provider' && !draft.provider) return 'mediaProviderMissing';
  if (draft.origin === 'command' && !splitCommandLine(draft.command).length) return 'mediaCommandMissing';
  if (!draft.kinds.length) return 'mediaKindsMissing';
  if (draft.origin === 'tool') return mediaToolStepProblem(draft);
  return null;
}

/**
 * What is wrong with a draft, the first problem only, or null. `taken`: the saved sources' names (a saved source being
 * changed keeps its own). `forTest`: a test runs without a name, so the name is not checked.
 */
export function mediaDraftProblem(draft: MediaDraft, options: { taken: readonly string[]; editing?: MediaSourceView | null; forTest?: boolean }): SettingsKey | null {
  const { taken, editing = null, forTest = false } = options;
  if (!forTest) {
    const name = draft.name.trim();
    if (!name) return 'sourceNameMissing';
    if (!MEDIA_SOURCE_NAME.test(name)) return 'mediaNameBad';
    if (!editing && taken.includes(name)) return 'sourceNameTaken';
  }
  const first = mediaStepOneProblem(draft);
  if (first) return first;
  if (draft.keyMode === 'env' && !ENV_NAME.test(draft.keyEnv.trim())) return 'mediaKeyEnvBad';
  if (draft.keyMode === 'paste' && !draft.apiKey.trim() && !(editing?.hasKey && mediaKeyStays(draft, editing))) return 'mediaKeyMissing';
  if (draft.origin === 'provider' && draft.baseUrl.trim() && !isHttpAddress(draft.baseUrl)) return 'mediaBaseUrlBad';
  return null;
}

/** The name a test or a description is asked with: the saved source's (its key is used when none is typed), else a valid one typed, else none. */
const askedName = (draft: MediaDraft, editing: MediaSourceView | null): { name?: string } => {
  const name = editing?.name ?? draft.name.trim();
  return name && MEDIA_SOURCE_NAME.test(name) ? { name } : {};
};

/**
 * `media.set`'s body for the draft: the source, and `makeDefault` with the kind the steps were opened for when that kind
 * has no source yet, or the person asked for it ("Make it the source for <kind>").
 */
export function mediaSaveRequest(
  draft: MediaDraft,
  context: { kind: MediaKind | null; editing: MediaSourceView | null; media: Pick<MediaListResponse, 'providers' | 'sources' | 'kinds' | 'default'> },
): MediaSetRequest {
  const { kind, editing, media } = context;
  const name = editing?.name ?? draft.name.trim();
  const source = mediaSourceOf(draft, editing, media.providers);
  const current = kind ? (media.kinds.find((k) => k.kind === kind)?.source ?? media.default[kind] ?? null) : null;
  const make = !!kind && source.kinds.includes(kind) && current !== name && (!current || draft.makeDefault);
  return { name, source, ...(make && kind ? { makeDefault: [kind] } : {}) };
}

/** `media.test`'s body for the draft, unsaved: one short real call for one kind. */
export function mediaTestRequestOf(draft: MediaDraft, kind: MediaKind, editing: MediaSourceView | null, providers: readonly MediaProviderInfo[]): MediaTestRequest {
  return { ...askedName(draft, editing), source: mediaSourceOf(draft, editing, providers), kind };
}

/** `media.describe`'s body for the draft, unsaved: what it can do (the voices of a speech source). */
export function mediaDescribeRequestOf(draft: MediaDraft, editing: MediaSourceView | null, providers: readonly MediaProviderInfo[]): MediaDescribeRequest {
  return { ...askedName(draft, editing), source: mediaSourceOf(draft, editing, providers) };
}

/** Whether the draft's source would send what it is given off this computer: a provider unless its address is this computer's. */
export function mediaDraftRemote(draft: Pick<MediaDraft, 'origin' | 'baseUrl'>): boolean {
  if (draft.origin === 'command') return false;
  const address = draft.baseUrl.trim();
  if (!address) return true;
  try {
    return !/^(127\.\d+\.\d+\.\d+|localhost|\[::1\]|::1)$/i.test(new URL(address).hostname);
  } catch {
    return true;
  }
}
