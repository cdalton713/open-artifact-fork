/**
 * Media on a site, in the viewer's browser: what a page's (or an editor's) `media` call is made by, and Settings →
 * Models' media part. Loaded on first use (`media-backend.ts`).
 *
 * - The site's own source (a host plugin's `media` hook) makes the kinds it says, before anything of the viewer's: the
 *   browser asks the site (`SITE_MEDIA_ROUTE`) with the request and the uploads it names, and never sends it a key.
 * - The other kinds, where the site lets viewers use their own keys (`OA_MEDIA=viewer-key`), are made here by the
 *   viewer's sources: this window runs the providers' browser build (`__OA_MEDIA_PROVIDERS__`, the vendor code of
 *   `packages/media-providers`) and calls the vendor itself, from the app origin. The key is kept in this origin's
 *   storage (or this tab), goes to the source's address only, and never reaches the page, the inner shell or the site.
 * - What a page cannot do is said: a provider that needs a program, or a connection a page cannot open with a key,
 *   makes its kinds unavailable here.
 *
 * - Video is not made on a site (`SITE_MEDIA_VIDEO_REASON`): Settings and `limits()` say why, and a call is refused
 *   with what to do instead.
 *
 * As on a computer: the person allows each kind for an artifact with a source in the same dialog (`browser-media-
 * consent.ts`), each kind has an hourly limit per artifact (`MEDIA_KIND_DEFAULT_LIMITS` by default: music 10, the
 * others 30; `limits`), and each call leaves a usage record (no prompt, text or audio in it). Only someone who may
 * edit the artifact makes media for it.
 */

import {
  MEDIA_KINDS,
  MEDIA_MAX_RUNNING,
  MEDIA_MAX_WAITING,
  MEDIA_SOURCE_NAME,
  OpenArtifactsError,
  SITE_MEDIA_EDITORS_ONLY,
  SITE_MEDIA_ROUTE,
  SITE_MEDIA_SETUP,
  SITE_MEDIA_SOURCE_NAME,
  audioSeconds,
  cleanMediaSource,
  mediaConfigOf,
  mediaInputRefs,
  keyHintOf,
  mediaDailyLimitsOf,
  mediaLimitsOf,
  mediaSettingsOf,
  mediaSourceProblem,
  mediaUnsupported,
  namedMediaRequest,
  pageMediaRequestProblem,
  siteMediaDegrade,
  siteMediaInputProblem,
  siteMediaKindFix,
  siteMediaKindProblem,
  siteMediaUnits,
  splitOptions,
  type GrantAnsweredEvent,
  type GrantAskEvent,
  type GrantsFile,
  type MediaArtifactGrants,
  type MediaArtifactRequest,
  type MediaConfig,
  type MediaDescribeRequest,
  type MediaDescribeResult,
  type MediaErrorCode,
  type MediaKind,
  type MediaKindOffer,
  type MediaKindState,
  type MediaListResponse,
  type MediaMade,
  type SiteMediaMaker,
  type MediaOffers,
  type MediaProviderInfo,
  type MediaRequest,
  type MediaResult,
  type MediaSetRequest,
  type MediaSourceConfig,
  type MediaSourceDescription,
  type MediaSourceSettings,
  type MediaSourceView,
  type MediaTestRequest,
  type MediaTestResult,
  type MediaUnits,
  type SampleUsageRecord,
  type SiteMediaConfig,
  type SiteMediaHourResponse,
  type SiteMediaInput,
  type SiteMediaKindState,
  type SiteMediaMakeResponse,
  type SiteMediaWireFile,
  type UsageSummaryResponse,
  isKeyReference,
  isMediaErrorCode,
  siteMediaBase64,
  siteMediaBytes,
} from '@openartifactsai/protocol';
import { KEY_REFERENCE_MESSAGE, SampleLimiter, UsageBook } from '@openartifactsai/model-gateway';
import { BrowserMediaConsent, MediaConsentFailure } from './browser-media-consent.ts';
import { JsonStore, mergeUsage, type StorageEvents } from './browser-storage.ts';
import { SITE_MEDIA_KEY } from './site-media.ts';
import { SITE_KEYS, siteEndpointProblem, type KeyValueStorage } from './site-models.ts';

// ---- the providers' browser build -----------------------------------------------------------------------------------

/** One call the providers make in this window (`packages/media-providers/src/browser.ts`). */
export interface ProvidersCall {
  config: MediaSourceSettings;
  key?: string;
  request: MediaRequest;
  options?: Record<string, unknown>;
  inputs?: SiteMediaInput[];
  onProgress?(progress: { done: number; total?: number; note?: string }): void;
  signal?: AbortSignal;
}

/** What this needs of the providers' browser build. */
export interface MediaProvidersModule {
  providerCatalog(): MediaProviderInfo[];
  browserProblem(config: MediaSourceSettings, kind: MediaKind): string | null;
  describeInBrowser(config: MediaSourceSettings, key?: string): Promise<MediaSourceDescription>;
  makeInBrowser(call: ProvidersCall): Promise<MediaMade>;
}

/** A failure of a call, as the page or the editor hears it. */
export class BrowserMediaFailure extends Error {
  readonly code: MediaErrorCode;
  readonly fix?: string;
  constructor(code: MediaErrorCode, message: string, fix?: string) {
    super(message);
    this.code = code;
    if (fix) this.fix = fix;
  }
}

const failureOf = (error: unknown): BrowserMediaFailure => {
  if (error instanceof BrowserMediaFailure) return error;
  const code = (error as { code?: unknown })?.code;
  const message = error instanceof Error ? error.message : String(error);
  return new BrowserMediaFailure(typeof code === 'string' ? (code as MediaErrorCode) : 'upstream_error', message);
};

// ---- the site's own source ------------------------------------------------------------------------------------------

/** The site's own source, on the app origin (the session cookie says who asks). */
export interface SiteMediaClient {
  make(artifactId: string, request: MediaRequest, inputs: readonly SiteMediaInput[], signal?: AbortSignal): Promise<MediaMade>;
  hour(artifactId: string): Promise<SiteMediaHourResponse['hour']>;
}

/** The site's route ({@link SITE_MEDIA_ROUTE}), through `fetch`. */
export function siteMediaClient(fetchImpl: typeof fetch = (input, init) => fetch(input, init)): SiteMediaClient {
  const failed = async (response: Response): Promise<never> => {
    // The site answers `{code, message, fix?}`; its codes are told in the media ones.
    const body = (await response.json().catch(() => null)) as { code?: string; message?: string; fix?: string } | null;
    const said = body?.code ?? '';
    const code: MediaErrorCode = isMediaErrorCode(said)
      ? said
      : said === 'invalid_argument'
        ? 'invalid_request'
        : said === 'unauthorized' || response.status === 401 || response.status === 403
          ? 'not_granted'
          : response.status === 429
            ? 'rate_limited'
            : 'upstream_error';
    throw new BrowserMediaFailure(code, body?.message || `The site answered ${response.status}.`, body?.fix);
  };
  return {
    async make(artifactId, request, inputs, signal) {
      const body = { artifact: artifactId, request, inputs: inputs.map((input) => ({ name: input.name, mime: input.mime, data: siteMediaBase64(input.bytes) })) };
      let response: Response;
      try {
        response = await fetchImpl(SITE_MEDIA_ROUTE, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), ...(signal ? { signal } : {}) });
      } catch (error) {
        if (signal?.aborted) throw new BrowserMediaFailure('cancelled', 'The call was cancelled.');
        throw new BrowserMediaFailure('upstream_error', `The site could not be reached (${error instanceof Error ? error.message : String(error)}).`);
      }
      if (!response.ok) return failed(response);
      const answer = (await response.json()) as SiteMediaMakeResponse;
      const files = (answer?.made?.files ?? []).map(({ data, ...file }: SiteMediaWireFile) => ({ ...file, bytes: siteMediaBytes(data) }));
      return { ...answer.made, files };
    },
    async hour(artifactId) {
      const response = await fetchImpl(`${SITE_MEDIA_ROUTE}?artifact=${encodeURIComponent(artifactId)}`, { credentials: 'same-origin' });
      if (!response.ok) return failed(response);
      return ((await response.json()) as SiteMediaHourResponse).hour ?? {};
    },
  };
}

// ---- storage ----------------------------------------------------------------------------------------------------------

/** The usage records (shared with `sample`'s, the same key): media calls are told apart by their `kind`. */
class MediaUsage extends UsageBook {
  readonly #store: JsonStore<SampleUsageRecord[]>;
  constructor(store: JsonStore<SampleUsageRecord[]>, now: () => number) {
    super({ now });
    this.#store = store;
  }
  protected override load(): SampleUsageRecord[] {
    return this.#store.read();
  }
  protected override keep(): void {
    this.#store.write(mergeUsage(this.#store.read(), this.records(), this.now()));
  }
  protected override keepOpen(): void {
    this.keep();
  }
}

/** A source as the site's lists show it: also whether it lives in this tab only. */
export type BrowserMediaSourceView = MediaSourceView & { tabOnly?: boolean };

/** `media.set` here: also "this tab only" (the source is kept in memory, never saved). */
export type BrowserMediaSetRequest = MediaSetRequest & { tabOnly?: boolean };

/** The artifact a call is about, as this Shell knows it. */
export interface MediaArtifact {
  id: string;
  title: string;
  /** The viewer may edit it (only then is media made for it). */
  edits: boolean;
}

/** One call. */
export interface BrowserMediaCall {
  artifact: MediaArtifact;
  /** As the page or the editor asked it (uploads as `/_blob/<id>`). */
  request: MediaRequest;
  /** Reads the uploads the request names, by name ({@link mediaInputRefs}). */
  inputs(): Promise<SiteMediaInput[]>;
  signal?: AbortSignal;
  /** The person is asked (`wait`), what was done (`progress`). */
  onEvent?(event: { t: 'wait'; for: 'consent' } | { t: 'progress'; done: number; total?: number; note?: string }): void;
}

/** {@link BrowserMedia}'s options. */
export interface BrowserMediaOptions {
  account: string;
  config: SiteMediaConfig;
  origin: string;
  storage: KeyValueStorage | null;
  events?: StorageEvents | null;
  /** The providers' browser build, loaded on first use. */
  providers(): Promise<MediaProvidersModule>;
  site?: SiteMediaClient;
  /** The consent dialog's events (`grant/ask`, `grant/answered`). */
  emit?(event: GrantAskEvent | GrantAnsweredEvent): void;
  /** A call ended (the AI mark and panel read usage again). */
  ended?(artifactId: string): void;
  now?: () => number;
}

/** Who answers a kind. */
type Choice =
  | { site: true; name: string; label: string; remote: true }
  | { site: false; name: string; label: string; remote: boolean; source: MediaSourceConfig; via?: 'artifact' };

const DESCRIBE_KEPT_MS = 10 * 60_000;
const TEST_TIMEOUT_MS = 60_000;
const KIND_CALLS = (kind: MediaKind): string => `${kind} calls`;
const LOOPBACK = /^(127\.\d+\.\d+\.\d+|localhost|\[::1\]|::1)$/i;

/** Whether a source sends what it is given off this computer. */
function remoteOf(config: MediaSourceConfig): boolean {
  if (!config.baseUrl) return true;
  try {
    return !LOOPBACK.test(new URL(config.baseUrl).hostname);
  } catch {
    return true;
  }
}

/** One second of silence, as a WAV file (16 kHz, mono): what a transcript source is tested with. */
export function silentWav(seconds = 1, rate = 16_000): Uint8Array {
  const samples = Math.round(seconds * rate);
  const bytes = new Uint8Array(44 + samples * 2);
  const view = new DataView(bytes.buffer);
  const text = (at: number, value: string): void => {
    for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i);
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples * 2, true);
  return bytes;
}

export class BrowserMedia {
  readonly account: string;
  readonly config: SiteMediaConfig;
  readonly origin: string;
  readonly consent: BrowserMediaConsent;
  readonly #sources: JsonStore<MediaConfig>;
  readonly #grants: JsonStore<GrantsFile>;
  readonly #usage: MediaUsage;
  readonly #tabOnly: Record<string, MediaSourceConfig> = {};
  readonly #limiters = new Map<MediaKind, SampleLimiter>();
  readonly #described = new Map<string, { at: number; description: Promise<MediaSourceDescription> }>();
  readonly #o: BrowserMediaOptions;
  readonly #now: () => number;
  #providers: Promise<MediaProvidersModule> | null = null;

  constructor(options: BrowserMediaOptions) {
    this.#o = options;
    this.account = options.account;
    this.config = options.config;
    this.origin = options.origin;
    this.#now = options.now ?? Date.now;
    const { storage } = options;
    const events = options.events ?? null;
    this.#sources = new JsonStore(SITE_MEDIA_KEY + this.account, { storage, events, parse: (d) => mediaConfigOf(d), empty: () => ({ sources: {} }) });
    this.#grants = new JsonStore(SITE_KEYS.grants + this.account, { storage, events, parse: (d) => (d && typeof d === 'object' && !Array.isArray(d) ? (d as GrantsFile) : {}), empty: () => ({}) });
    const usage = new JsonStore<SampleUsageRecord[]>(SITE_KEYS.usage + this.account, { storage, events, parse: (d) => (Array.isArray(d) ? (d as SampleUsageRecord[]) : []), empty: () => [] });
    this.#usage = new MediaUsage(usage, this.#now);
    this.consent = new BrowserMediaConsent({ grants: { read: () => this.#grants.read(), write: (file) => this.#grants.write(file) }, emit: (event) => this.#o.emit?.(event), now: this.#now });
  }

  #providersModule(): Promise<MediaProvidersModule> {
    this.#providers ??= this.#o.providers().catch((error: unknown) => {
      this.#providers = null;
      throw new BrowserMediaFailure('upstream_error', `The media providers could not be loaded (${error instanceof Error ? error.message : String(error)}).`);
    });
    return this.#providers;
  }

  // ---- the sources ----------------------------------------------------------------------------------------------

  /** The saved sources with this tab's, and the defaults and limits. */
  media(): MediaConfig {
    const saved = this.#sources.read();
    return { ...saved, sources: { ...saved.sources, ...this.#tabOnly } };
  }

  #write(change: (config: MediaConfig) => MediaConfig): void {
    const saved = this.#sources.read();
    const next = change({ ...saved, sources: { ...saved.sources } });
    for (const name of Object.keys(this.#tabOnly)) delete next.sources[name];
    this.#sources.write(next);
  }

  /** The source of `name`, saved or this tab's. */
  #source(name: string): MediaSourceConfig | undefined {
    return this.#tabOnly[name] ?? this.#sources.read().sources[name];
  }

  #view(name: string, source: MediaSourceConfig, providers: readonly MediaProviderInfo[]): BrowserMediaSourceView {
    const label = source.label || providers.find((p) => p.provider === source.provider)?.label || source.provider || name;
    const hint = source.apiKey ? keyHintOf(source.apiKey) : undefined;
    const media = this.media();
    const [limits, daily] = [mediaLimitsOf(media), mediaDailyLimitsOf(media)];
    return {
      name,
      label,
      ...(source.provider ? { provider: source.provider } : {}),
      kinds: [...source.kinds],
      ...(source.baseUrl ? { baseUrl: source.baseUrl } : {}),
      hasKey: !!source.apiKey,
      ...(hint ? { keyHint: hint } : {}),
      ...(source.apiKey ? { day: Object.fromEntries(source.kinds.map((kind) => [kind, { calls: this.#limiter(kind, limits[kind]).dayCalls(name), limit: daily[kind] }])) } : {}),
      remote: remoteOf(source),
      ...Object.fromEntries(MEDIA_KINDS.filter((kind) => source[kind]).map((kind) => [kind, { ...source[kind] }])),
      ...(this.#tabOnly[name] ? { tabOnly: true } : {}),
    };
  }

  /** The site's own source as lists show it: made by the site, with no key and nothing to change. */
  #siteView(): BrowserMediaSourceView | null {
    const site = this.config.site;
    if (!site) return null;
    return { name: SITE_MEDIA_SOURCE_NAME, label: site.label, kinds: [...site.kinds], hasKey: false, remote: true, harness: SITE_MEDIA_SOURCE_NAME, available: true, caps: { kinds: [...site.kinds] } as MediaSourceView['caps'] };
  }

  /** `media.list`. */
  async mediaList(): Promise<MediaListResponse> {
    this.#usage.reload();
    const media = this.media();
    const providers = this.config.viewerKey ? (await this.#providersModule()).providerCatalog() : [];
    this.#catalog = providers;
    const sources: MediaSourceView[] = this.config.viewerKey ? Object.entries(media.sources).map(([name, source]) => this.#view(name, source, providers)) : [];
    const site = this.#siteView();
    if (site) sources.unshift(site);
    const limits = mediaLimitsOf(media);
    const kinds: MediaKindState[] = [];
    const defaults: Partial<Record<MediaKind, string>> = {};
    for (const kind of MEDIA_KINDS) {
      const choice = this.#choose(kind, null);
      if (choice) defaults[kind] = choice.name;
      kinds.push({ kind, ...(await this.#state(kind, choice, limits[kind])) });
    }
    return {
      sources,
      default: { ...media.default, ...defaults },
      limits,
      dailyLimits: mediaDailyLimitsOf(media),
      // No agent app makes media on a site.
      prefer: Object.fromEntries(MEDIA_KINDS.map((kind) => [kind, 'source'])) as MediaListResponse['prefer'],
      kinds,
      providers,
      suggestions: [],
      package: { available: true },
    };
  }

  /** A kind's state as Settings shows it. */
  async #state(kind: MediaKind, choice: Choice | null, limit: number): Promise<Omit<MediaKindState, 'kind'>> {
    // A kind no site makes says so first, whether or not a source is set for it.
    const notHere = siteMediaKindProblem(kind);
    if (notHere) return { source: choice?.name ?? null, available: false, reason: notHere, limit, notOnSite: true } as Omit<SiteMediaKindState, 'kind'>;
    if (!choice) return { source: null, available: false, reason: this.config.viewerKey ? SITE_MEDIA_SETUP : `This site makes no ${kind}.`, limit };
    const problem = siteMediaKindProblem(kind) ?? (choice.site ? null : (await this.#providersModule()).browserProblem(mediaSettingsOf(choice.source), kind));
    if (problem) return { source: choice.name, available: false, reason: problem, limit };
    if (choice.site) return { source: choice.name, available: true, reason: 'This site makes it, at its own cost.', limit };
    return { source: choice.name, available: true, limit };
  }

  /** Why a source cannot be kept here, or null. */
  #sourceProblem(source: MediaSourceConfig, providers: readonly MediaProviderInfo[]): string | null {
    if (source.command) return 'command: a program runs on a computer; a web page cannot run it. Choose a provider.';
    if (source.tool) return "tool: a connector's tool is called from a computer; a web page cannot call it. Choose a provider.";
    const info = providers.find((p) => p.provider === source.provider);
    if (!info) return `provider: ${source.provider} is not one a web page can call.`;
    if (source.apiKey && /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(source.apiKey)) return 'apiKey: a web page reads no environment; paste the key.';
    if (source.apiKey && isKeyReference(source.apiKey)) return `apiKey: ${KEY_REFERENCE_MESSAGE}`;
    const address = source.baseUrl || info.baseUrl;
    if (address) {
      const problem = siteEndpointProblem(address, { mode: 'viewer-key', ...(this.config.endpoints ? { endpoints: this.config.endpoints } : {}) }, this.origin);
      if (problem === 'endpoint_not_allowed') return `${source.baseUrl ? 'baseUrl' : info.label}: this site allows only ${(this.config.endpoints ?? []).join(', ')}${source.baseUrl ? '' : ` (${info.label} is at ${new URL(address).origin}; give an allowed address as baseUrl)`}.`;
      if (problem === 'endpoint_needs_https') return 'baseUrl: on this site an address must be https (or localhost on this computer).';
      if (problem === 'endpoint_bad') return 'baseUrl: an http(s) address.';
    }
    return null;
  }

  #mustViewerKey(): void {
    if (!this.config.viewerKey) throw new OpenArtifactsError('unsupported', 'This site does not let viewers make media with their own keys.');
  }

  /** `media.set`: a source added or changed (in this tab only, `tabOnly`), a kind's source, the limits. */
  async mediaSet(request: BrowserMediaSetRequest): Promise<MediaListResponse> {
    this.#mustViewerKey();
    if (request.prefer !== undefined) throw new OpenArtifactsError('invalid_argument', 'prefer: no agent app makes media on a site.');
    const providers = (await this.#providersModule()).providerCatalog();
    if (request.source !== undefined) {
      const name = typeof request.name === 'string' && MEDIA_SOURCE_NAME.test(request.name) && request.name !== SITE_MEDIA_SOURCE_NAME ? request.name : '';
      if (!name) throw new OpenArtifactsError('invalid_argument', `name: letters, digits, dot, dash or underscore (up to 64), not "${SITE_MEDIA_SOURCE_NAME}".`);
      const problem = mediaSourceProblem(request.source);
      if (problem) throw new OpenArtifactsError('invalid_argument', `source.${problem}`);
      const source = cleanMediaSource(request.source as unknown as Record<string, unknown>);
      const before = this.#source(name);
      // A form that leaves the key empty keeps the key, unless the key would now go somewhere else.
      if (!('apiKey' in request.source) && before?.apiKey && before.provider === source.provider && before.baseUrl === source.baseUrl) source.apiKey = before.apiKey;
      const refused = this.#sourceProblem(source, providers);
      if (refused) throw new OpenArtifactsError('invalid_argument', refused);
      if (request.tabOnly) {
        this.#tabOnly[name] = source;
        this.#write((c) => {
          delete c.sources[name];
          return c;
        });
      } else {
        delete this.#tabOnly[name];
        this.#write((c) => ({ ...c, sources: { ...c.sources, [name]: source } }));
      }
      // The first source of a kind answers it; a kind it no longer makes stops being its.
      this.#write((c) => {
        const defaults = { ...c.default };
        for (const kind of MEDIA_KINDS) if (defaults[kind] === name && !source.kinds.includes(kind)) delete defaults[kind];
        for (const kind of source.kinds) if (!defaults[kind] || !this.#source(defaults[kind]!)) defaults[kind] = name;
        return { ...c, default: defaults };
      });
    }
    if (request.makeDefault !== undefined) {
      const name = String(request.name ?? '');
      const source = this.#source(name);
      if (!source) throw new OpenArtifactsError('not_found', `No media source ${name}.`);
      for (const kind of request.makeDefault) if (!source.kinds.includes(kind)) throw new OpenArtifactsError('invalid_argument', `${name} does not answer ${kind}.`);
      this.#write((c) => ({ ...c, default: { ...c.default, ...Object.fromEntries(request.makeDefault!.map((kind) => [kind, name])) } }));
    }
    if (request.unsetDefault !== undefined) {
      this.#write((c) => {
        const defaults = { ...c.default };
        for (const kind of request.unsetDefault!) delete defaults[kind];
        return { ...c, default: defaults };
      });
    }
    for (const field of ['limits', 'dailyLimits'] as const) {
      if (request[field] === undefined) continue;
      const set: Partial<Record<MediaKind, number>> = {};
      for (const [kind, n] of Object.entries(request[field] ?? {})) {
        if (!MEDIA_KINDS.includes(kind as MediaKind)) throw new OpenArtifactsError('invalid_argument', `${field}.${kind}: not a media kind.`);
        if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) throw new OpenArtifactsError('invalid_argument', `${field}.${kind}: a whole number, 0 for no ${field === 'limits' ? 'hourly' : 'daily'} cap.`);
        set[kind as MediaKind] = n;
      }
      this.#write((c) => ({ ...c, [field]: { ...c[field], ...set } }));
    }
    return this.mediaList();
  }

  /** `media.remove`: forgets a source (saved or this tab's). */
  async mediaRemove(name: string): Promise<MediaListResponse> {
    this.#mustViewerKey();
    if (!this.#source(name)) throw new OpenArtifactsError('not_found', `No media source ${name}.`);
    delete this.#tabOnly[name];
    this.#write((c) => {
      delete c.sources[name];
      const defaults = { ...c.default };
      for (const kind of MEDIA_KINDS) if (defaults[kind] === name) delete defaults[kind];
      return { ...c, default: defaults };
    });
    this.#described.clear();
    return this.mediaList();
  }

  /** Forgets every key source of the account here (signing out). */
  forgetKeys(): void {
    for (const name of Object.keys(this.#tabOnly)) delete this.#tabOnly[name];
    this.#sources.clear();
    this.#described.clear();
  }

  /** The source a request to test or describe names: an unsaved one (keeping the saved key of `name`), or a saved one. */
  #asked(request: { name?: unknown; source?: unknown }, providers: readonly MediaProviderInfo[]): { name: string; source: MediaSourceConfig } {
    const name = typeof request.name === 'string' ? request.name : '';
    if (request.source !== undefined) {
      const problem = mediaSourceProblem(request.source);
      if (problem) throw new OpenArtifactsError('invalid_argument', `source.${problem}`);
      const source = cleanMediaSource(request.source as Record<string, unknown>);
      const saved = name ? this.#source(name) : undefined;
      if (!('apiKey' in (request.source as object)) && saved?.apiKey && saved.provider === source.provider && saved.baseUrl === source.baseUrl) source.apiKey = saved.apiKey;
      const refused = this.#sourceProblem(source, providers);
      if (refused) throw new OpenArtifactsError('invalid_argument', refused);
      return { name: name || source.provider || 'source', source };
    }
    const source = this.#source(name);
    if (!source) throw new OpenArtifactsError('not_found', `No media source ${name || '(no name)'}.`);
    return { name, source };
  }

  /** `media.describe`. */
  async mediaDescribe(request: MediaDescribeRequest): Promise<MediaDescribeResult> {
    this.#mustViewerKey();
    const providers = await this.#providersModule();
    const { source } = this.#asked(request, providers.providerCatalog());
    try {
      return { ok: true, description: await providers.describeInBrowser(mediaSettingsOf(source), source.apiKey) };
    } catch (error) {
      return { ok: false, message: failureOf(error).message };
    }
  }

  /** `media.test`: one short real call from this window. */
  async mediaTest(request: MediaTestRequest): Promise<MediaTestResult> {
    this.#mustViewerKey();
    const kind = request.kind;
    if (!MEDIA_KINDS.includes(kind)) throw new OpenArtifactsError('invalid_argument', `kind: one of ${MEDIA_KINDS.join(', ')}.`);
    const providers = await this.#providersModule();
    const { name, source } = this.#asked(request, providers.providerCatalog());
    if (!source.kinds.includes(kind)) return { ok: false, message: `${name} is not set to answer ${kind}.` };
    const settings = mediaSettingsOf(source);
    const problem = siteMediaKindProblem(kind) ?? providers.browserProblem(settings, kind);
    if (problem) return { ok: false, message: problem };
    const text = typeof request.text === 'string' && request.text.trim() ? request.text.trim().slice(0, 300) : 'This is a test of the speech source.';
    // Music and a sound are made short: the shortest the source makes (as on a computer).
    const shortest = kind === 'music' || kind === 'sfx' ? await providers.describeInBrowser(settings, source.apiKey).then((d) => d[kind]?.seconds?.min, () => undefined) : undefined;
    const asked = (
      kind === 'speech'
        ? { kind, lines: [{ text }], ...(typeof request.voice === 'string' && request.voice ? { voice: request.voice } : {}), format: 'mp3', timestamps: 'none' }
        : kind === 'image'
          ? { kind, prompt: 'A small red circle centered on a plain white background.', quality: 'draft', count: 1 }
          : kind === 'music'
            ? { kind, prompt: 'A calm, short piano phrase.', seconds: Math.max(3, shortest ?? 3) }
            : kind === 'sfx'
              ? { kind, prompt: 'One soft click.', seconds: Math.max(1, shortest ?? 1) }
              : { kind, audio: 'audio' }
    ) as MediaRequest;
    try {
      const made = await providers.makeInBrowser({
        config: settings,
        ...(source.apiKey ? { key: source.apiKey } : {}),
        request: asked,
        inputs: kind === 'transcript' ? [{ name: 'audio', mime: 'audio/wav', bytes: silentWav() }] : [],
        signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
      });
      const model = typeof made.model === 'string' ? made.model : undefined;
      const label = source.label || providers.providerCatalog().find((p) => p.provider === source.provider)?.label || name;
      if (kind === 'transcript') return { ok: true, message: `${label} answered.`, text: typeof made.text === 'string' ? made.text.slice(0, 2000) : '', ...(model ? { model } : {}) };
      const file = made.files[0];
      if (!file) return { ok: false, message: made.failed?.[0]?.message || `${label} made nothing.` };
      const inline = file.bytes.length <= 2_000_000 ? `data:${file.mime};base64,${siteMediaBase64(file.bytes)}` : undefined;
      if (kind === 'speech' || kind === 'music' || kind === 'sfx') {
        const did = kind === 'speech' ? 'spoke' : kind === 'music' ? 'made music' : 'made a sound';
        const dur = audioSeconds(file.bytes, file.mime);
        return { ok: true, message: `${label} ${did}.`, ...(model ? { model } : {}), ...(inline ? { audio: inline } : {}), ...(dur !== null ? { dur } : {}) };
      }
      return { ok: true, message: `${label} drew a picture.`, ...(model ? { model } : {}), ...(inline ? { image: inline } : {}) };
    } catch (error) {
      return { ok: false, message: failureOf(error).message };
    }
  }

  // ---- an artifact's own ----------------------------------------------------------------------------------------

  /** The artifact's media entry (what it was allowed, the sources it uses). */
  artifactGrants(artifactId: string): MediaArtifactGrants {
    return this.consent.entry(artifactId);
  }

  /** `media.artifact`: the artifact's own source of a kind, or forgetting what it was allowed. */
  mediaArtifact(request: MediaArtifactRequest): { ok: true; media: MediaArtifactGrants } {
    const id = typeof request.artifactId === 'string' ? request.artifactId : '';
    if (!id) throw new OpenArtifactsError('invalid_argument', 'artifactId: the artifact.');
    if (request.kind !== undefined && !MEDIA_KINDS.includes(request.kind)) throw new OpenArtifactsError('invalid_argument', `kind: one of ${MEDIA_KINDS.join(', ')}.`);
    if (request.forget) this.consent.forget(id, request.kind);
    else {
      if (!request.kind) throw new OpenArtifactsError('invalid_argument', 'kind: the kind whose source changes.');
      const source = request.source ?? null;
      if (source !== null && !this.#source(source)?.kinds.includes(request.kind)) throw new OpenArtifactsError('not_found', `No media source ${source} makes ${request.kind}.`);
      this.consent.setSource(id, request.kind, source);
    }
    return { ok: true, media: this.consent.entry(id) };
  }

  /** `grants.answer` for a media ask. */
  grantsAnswer(request: { ask?: unknown; allow?: unknown; dismissed?: unknown }): { allowed: boolean; artifactId: string } {
    return this.consent.answer(request);
  }

  /** The usage of media calls (`usage.summary`'s `media`), for the AI models panel. */
  usageSummary(artifactId?: string): UsageSummaryResponse {
    this.#usage.reload();
    return { artifacts: this.#usage.summary(() => ({ calls: 0, limit: 0 }), artifactId) };
  }

  // ---- calls ------------------------------------------------------------------------------------------------------

  /**
   * Who answers a kind for an artifact: the site's own source when it makes the kind (and, for a call, can make what
   * is asked); else, where viewers use their own keys, the artifact's own source of the kind, else the default.
   */
  #choose(kind: MediaKind, artifactId: string | null, request?: MediaRequest): Choice | null {
    const site = this.config.site;
    if (site?.kinds.includes(kind) && (!request || !mediaUnsupported(request, site))) return { site: true, name: SITE_MEDIA_SOURCE_NAME, label: site.label, remote: true };
    if (!this.config.viewerKey) return null;
    const media = this.media();
    const own = artifactId ? this.consent.entry(artifactId).sources?.[kind] : undefined;
    const ownSource = own ? this.#source(own) : undefined;
    const name = ownSource?.kinds.includes(kind) ? own! : media.default?.[kind];
    const source = name ? this.#source(name) : undefined;
    if (!name || !source?.kinds.includes(kind)) return null;
    const providers = this.#providersCatalog();
    const label = source.label || providers.find((p) => p.provider === source.provider)?.label || source.provider || name;
    return { site: false, name, label, remote: remoteOf(source), source, ...(ownSource && name === own ? { via: 'artifact' as const } : {}) };
  }

  #catalog: MediaProviderInfo[] = [];
  #providersCatalog(): MediaProviderInfo[] {
    return this.#catalog;
  }

  #limiter(kind: MediaKind, perHour: number): SampleLimiter {
    let limiter = this.#limiters.get(kind);
    if (!limiter) {
      limiter = new SampleLimiter({
        maxRunning: MEDIA_MAX_RUNNING,
        maxRunningWithImages: MEDIA_MAX_RUNNING,
        maxWaiting: MEDIA_MAX_WAITING,
        perHour,
        counter: this.#usage.counter(kind),
        days: this.#usage.sourceCounter(kind),
        now: this.#now,
        words: { calls: KIND_CALLS(kind), caller: 'artifact' },
      });
      this.#limiters.set(kind, limiter);
    }
    limiter.perHour = perHour;
    return limiter;
  }

  #describe(name: string, source: MediaSourceConfig, providers: MediaProvidersModule): Promise<MediaSourceDescription> {
    const settings = mediaSettingsOf(source);
    const key = `${name}\n${JSON.stringify(settings)}\n${source.apiKey ? source.apiKey.slice(-4) : ''}`;
    const kept = this.#described.get(key);
    if (kept && this.#now() - kept.at < DESCRIBE_KEPT_MS) return kept.description;
    const description = providers.describeInBrowser(settings, source.apiKey);
    this.#described.set(key, { at: this.#now(), description });
    description.catch(() => this.#described.delete(key));
    return description;
  }

  /** `limits()`: each kind's source, whether it answers now, and the hour's calls. */
  async offers(artifact: MediaArtifact): Promise<MediaOffers> {
    this.#usage.reload();
    const limits = mediaLimitsOf(this.media());
    const daily = mediaDailyLimitsOf(this.media());
    const out = { setup: this.config.viewerKey ? SITE_MEDIA_SETUP : 'This site makes only the kinds its own source makes.' } as MediaOffers;
    let providers: MediaProvidersModule | null = null;
    if (this.config.viewerKey) {
      try {
        providers = await this.#providersModule();
        this.#catalog = providers.providerCatalog();
      } catch {
        providers = null;
      }
    }
    let siteHour: SiteMediaHourResponse['hour'] = {};
    if (this.config.site && artifact.edits) siteHour = await (this.#o.site ?? siteMediaClient()).hour(artifact.id).catch(() => ({}));
    for (const kind of MEDIA_KINDS) {
      const choice = this.#choose(kind, artifact.id);
      // A kind no site makes (video) says why, with or without a source.
      const notHere = siteMediaKindProblem(kind);
      if (notHere) {
        out[kind] = { source: choice?.label ?? '', name: choice?.name ?? '', remote: choice?.remote ?? true, available: false, reason: notHere, hour: { calls: 0, limit: limits[kind] } };
        continue;
      }
      if (!choice) {
        out[kind] = null;
        continue;
      }
      const hour = choice.site ? (siteHour[kind] ?? { calls: 0, limit: 0 }) : { calls: this.#limiter(kind, limits[kind]).hourCalls(artifact.id), limit: limits[kind] };
      const day = !choice.site && choice.source.apiKey ? { day: { calls: this.#limiter(kind, limits[kind]).dayCalls(choice.name), limit: daily[kind] } } : {};
      const named = { source: choice.label, name: choice.name, remote: choice.remote, hour, ...day, ...(!choice.site && choice.via ? { via: choice.via } : {}) };
      const problem = artifact.edits ? null : SITE_MEDIA_EDITORS_ONLY;
      if (problem) {
        out[kind] = { ...named, available: false, reason: problem };
        continue;
      }
      if (choice.site) {
        const caps = this.config.site![kind];
        out[kind] = { ...named, available: true, ...(caps ? { [kind]: caps } : {}) } as MediaKindOffer;
        continue;
      }
      if (!providers) {
        out[kind] = { ...named, available: false, reason: 'The media providers could not be loaded in this browser.' };
        continue;
      }
      const refused = providers.browserProblem(mediaSettingsOf(choice.source), kind);
      if (refused) {
        out[kind] = { ...named, available: false, reason: refused };
        continue;
      }
      try {
        const description = await this.#describe(choice.name, choice.source, providers);
        const caps = description[kind];
        out[kind] = { ...named, source: description.label || choice.label, available: true, ...(caps ? { [kind]: caps } : {}) } as MediaKindOffer;
      } catch (error) {
        out[kind] = { ...named, available: false, reason: failureOf(error).message };
      }
    }
    return out;
  }

  /**
   * One call: chooses the source, asks the person (as on a computer), keeps to the hour's limit, makes it, then hands
   * what was made to `finish` (which stores the files and answers the call's result), and records the call.
   */
  async run(call: BrowserMediaCall, finish: (made: MediaMade, by: SiteMediaMaker, inputs: SiteMediaInput[]) => Promise<MediaResult>): Promise<MediaResult> {
    const { artifact, signal } = call;
    const asked = pageMediaRequestProblem(call.request);
    if (asked) throw new BrowserMediaFailure('invalid_request', asked);
    const request = call.request;
    const kind = request.kind;
    const notMade = siteMediaKindProblem(kind);
    if (notMade) throw new BrowserMediaFailure('unsupported', notMade, siteMediaKindFix(kind));
    if (!artifact.edits) throw new BrowserMediaFailure('not_granted', SITE_MEDIA_EDITORS_ONLY);
    if (this.config.viewerKey) {
      try {
        this.#catalog = (await this.#providersModule()).providerCatalog();
      } catch {
        /* the site's own source may still answer */
      }
    }
    const choice = this.#choose(kind, artifact.id, request);
    if (!choice) {
      if (this.config.site?.kinds.includes(kind)) throw new BrowserMediaFailure('unsupported', mediaUnsupported(request, this.config.site) ?? `${this.config.site.label} cannot make this.`);
      throw new BrowserMediaFailure('no_source', `No source makes ${kind} for you on this site.`, this.config.viewerKey ? SITE_MEDIA_SETUP : undefined);
    }
    const started = this.#now();
    // Set once the call has its turn: from there it goes to the source.
    let sent = false;
    const record = (code: SampleUsageRecord['code'], extra: { model?: string; units?: MediaUnits } = {}): void => {
      this.#usage.reload();
      this.#usage.append({
        at: new Date(started).toISOString(),
        artifactId: artifact.id,
        provider: choice.name,
        tokens: 'exact',
        ms: Math.max(0, this.#now() - started),
        code,
        rounds: 0,
        sent,
        kind,
        source: choice.label,
        ...(extra.model ? { model: extra.model.slice(0, 120) } : {}),
        ...(extra.units ? { units: extra.units } : {}),
      } as SampleUsageRecord);
      this.#o.ended?.(artifact.id);
    };
    let description: MediaSourceDescription;
    let providers: MediaProvidersModule | null = null;
    if (choice.site) description = this.config.site!;
    else {
      providers = await this.#providersModule();
      const refused = providers.browserProblem(mediaSettingsOf(choice.source), kind);
      if (refused) throw new BrowserMediaFailure('unsupported', refused, 'Make it on a computer, or choose another source for it in Settings → Models on this site.');
      try {
        description = await this.#describe(choice.name, choice.source, providers);
      } catch (error) {
        throw failureOf(error);
      }
      const unsupported = mediaUnsupported(request, description);
      if (unsupported) throw new BrowserMediaFailure('unsupported', unsupported);
    }
    // The person allows it, with this source, before anything is spent.
    try {
      await this.consent.authorize(
        { artifactId: artifact.id, title: artifact.title, onWait: () => call.onEvent?.({ t: 'wait', for: 'consent' }) },
        { kind, name: choice.name, label: description.label || choice.label, remote: choice.site ? true : (description.remote ?? choice.remote) },
        signal,
      );
    } catch (error) {
      const failure = error instanceof MediaConsentFailure ? new BrowserMediaFailure(error.code, error.message) : failureOf(error);
      if (failure.code === 'not_granted') record('not_granted');
      throw failure;
    }
    const degraded = siteMediaDegrade(request, description);
    let release: (() => void) | null = null;
    if (!choice.site) {
      const media = this.media();
      const limit = mediaLimitsOf(media)[kind];
      const day = choice.source.apiKey ? { source: choice.name, limit: mediaDailyLimitsOf(media)[kind] } : undefined;
      try {
        this.#usage.reload();
        release = await this.#limiter(kind, limit).acquire(artifact.id, { ...(signal ? { signal } : {}), ...(day ? { day } : {}) });
      } catch (error) {
        const code = (error as { code?: string })?.code === 'cancelled' ? 'cancelled' : 'rate_limited';
        record(code);
        throw new BrowserMediaFailure(code, (error as Error).message, code === 'rate_limited' ? `The limits are set in Settings → Access & limits on this site (now ${limit || 'no cap'} per artifact per hour${day ? `, ${day.limit || 'no cap'} per source per day` : ''}).` : undefined);
      }
    }
    sent = true;
    try {
      const inputs = await call.inputs();
      const inputProblem = siteMediaInputProblem(request, inputs);
      if (inputProblem) throw new BrowserMediaFailure('invalid_request', inputProblem);
      let made: MediaMade;
      if (choice.site) made = await (this.#o.site ?? siteMediaClient()).make(artifact.id, degraded, inputs, signal);
      else {
        const split = splitOptions(degraded, [choice.name, ...(choice.source.provider ? [choice.source.provider] : [])]);
        made = await providers!.makeInBrowser({
          config: mediaSettingsOf(choice.source),
          ...(choice.source.apiKey ? { key: choice.source.apiKey } : {}),
          request: namedMediaRequest(split.request),
          options: split.options,
          inputs: inputs.filter((input) => mediaInputRefs(request).some((n) => n.name === input.name)),
          onProgress: (p) => call.onEvent?.({ t: 'progress', done: p.done, ...(p.total !== undefined ? { total: p.total } : {}), ...(p.note ? { note: p.note.slice(0, 200) } : {}) }),
          ...(signal ? { signal } : {}),
        });
      }
      const result = await finish(made, { label: description.label || choice.label, name: choice.name }, inputs);
      record('ok', { ...(typeof made.model === 'string' ? { model: made.model } : {}), units: siteMediaUnits(degraded, result) });
      return result;
    } catch (error) {
      const failure = failureOf(error);
      record(failure.code);
      throw failure;
    } finally {
      release?.();
    }
  }

  /** Reads `MediaRequest`s' uploads from where the caller keeps them: `/_blob/<id>` → bytes and type. */
  async readInputs(request: MediaRequest, read: (ref: string) => Promise<{ bytes: Uint8Array; mime: string }>): Promise<SiteMediaInput[]> {
    const out: SiteMediaInput[] = [];
    for (const { name, ref } of mediaInputRefs(request)) {
      try {
        const file = await read(ref);
        out.push({ name, mime: file.mime, bytes: file.bytes });
      } catch (error) {
        throw new BrowserMediaFailure('invalid_request', `${name === 'audio' ? 'audio' : 'references'}: ${ref} could not be read (${error instanceof Error ? error.message : String(error)}).`);
      }
    }
    return out;
  }
}
