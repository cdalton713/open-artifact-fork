/**
 * A site's `sample` run in this window with the viewer's own key: the model gateway, the consent host and the usage
 * records of `@openartifactsai/model-gateway` (the daemon runs the same ones on a computer), over what this browser keeps
 * ({@link JsonStore}: `localStorage`, versioned, read again when another tab writes, in memory where it cannot be
 * kept). The calls go from here straight to the endpoint the viewer entered; nothing of them reaches the site's
 * server. Loaded on first use (`models-backend.ts`), so a page that never asks for a model does not load it.
 *
 * What it answers is what the daemon's Library routes answer (`models.*`, `grants.*`, `usage.summary`), so the same
 * panels show it, plus a {@link SampleTransport} per artifact for a page's calls (handed over by its inner shell) and
 * an editor's.
 */

import {
  ModelGateway,
  ConsentHost,
  SampleCache,
  SampleLimiter,
  UsageBook,
  allowGrant,
  applyModelsSet,
  baseUrlOf,
  carryKey,
  keySource,
  labelOf,
  limitsOf,
  modelsFileOf,
  providerFrom,
  providerView,
  removeSource,
  revokeGrant,
  sourceName,
  testSource,
  toSampleFailure,
  type ConsentCallContext,
  type FetchLike,
  type ResolvedSource,
} from '@openartifactsai/model-gateway';
import {
  OpenArtifactsError,
  lookupSampleGrant,
  parseProviderRef,
  type GrantChoice,
  type GrantsAnswerRequest,
  type GrantsFile,
  type GrantsListResponse,
  type GrantsRevokeRequest,
  type ModelProviderConfig,
  type ModelProviderView,
  type ModelsFile,
  type ModelsListResponse,
  type ModelsSetRequest,
  type ModelsTestRequest,
  type ModelsTestResult,
  type ProviderRef,
  type SampleError,
  type SampleGrantLookup,
  type SampleLibraryEvent,
  type SampleLimits,
  type SampleToolResult,
  type SampleUsageRecord,
  type SiteSampleConfig,
  type UsageSummaryResponse,
} from '@openartifactsai/protocol';
import type { SampleEndEvent, SampleGrantState, SampleProgressEvent, SampleTransport } from '@openartifactsai/runtime';
import { JsonStore, mergeUsage, type StorageEvents } from './browser-storage.ts';
import { t } from './i18n.ts';
import { SITE_KEYS, reachProblemOf, siteEndpointProblem, type KeyValueStorage } from './site-models.ts';

// ---- storage -------------------------------------------------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The usage records, kept in a {@link JsonStore}. */
class StoredUsage extends UsageBook {
  readonly #store: JsonStore<SampleUsageRecord[]>;

  constructor(store: JsonStore<SampleUsageRecord[]>, now: () => number) {
    super({ now });
    this.#store = store;
  }

  protected override load(): SampleUsageRecord[] {
    return this.#store.read();
  }

  protected override keep(_record: SampleUsageRecord): void {
    // Another tab may have added some since this one read: keep theirs too.
    this.#store.write(mergeUsage(this.#store.read(), this.records(), this.now()));
  }

  /** A refusal still counting its minute is stored as it counts, so the other tabs see it. */
  protected override keepOpen(record: SampleUsageRecord): void {
    this.keep(record);
  }

  protected override compacted(records: SampleUsageRecord[]): void {
    try {
      this.#store.write(mergeUsage([], records, this.now()));
    } catch {
      /* kept in memory */
    }
  }
}

// ---- the models ------------------------------------------------------------------------------------------------------

/** `models.set` here: also "this tab only" (the source is kept in memory, never saved). */
export type BrowserModelsSetRequest = ModelsSetRequest & { tabOnly?: boolean };

/** A source as the site's lists show it: also whether it lives in this tab only. */
export type BrowserProviderView = ModelProviderView & { tabOnly?: boolean };

/** The artifact a call is about, as this Shell knows it. */
export interface BrowserArtifact {
  id: string;
  typeId: string;
  title: string;
  /** The page declares `sample: {images: true}`. */
  imagesDeclared?: boolean;
  /**
   * The signed-in account owns the artifact. Only then do this account's "every page of the type" and "every page"
   * permissions cover it, and does its dialog offer them; anyone else (and an anonymous viewer) allows one page at a time.
   */
  owned?: boolean;
}

/** The grants file as it applies to an artifact the account does not own: its own permission only. */
const artifactTierOnly = (file: GrantsFile): GrantsFile => (file.artifacts ? { artifacts: file.artifacts } : {});

/** {@link BrowserModels}' options. */
export interface BrowserModelsOptions {
  account: string;
  config: SiteSampleConfig;
  /** This page's origin. */
  origin: string;
  storage: KeyValueStorage | null;
  events?: StorageEvents | null;
  fetch?: FetchLike;
  now?: () => number;
  /** The view a decline holds for (one per tab by default). */
  view?: string;
  /** How long a closed consent dialog keeps an artifact from asking again, ms (tests). */
  consentCooldownMs?: number;
}

/** A call that runs, by its transport id. */
interface RunningCall {
  artifactId: string;
  abort: AbortController;
  tools: { round: number; resolve(results: SampleToolResult[]): void } | null;
}

const randomView = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return `tab_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
};

export class BrowserModels {
  readonly account: string;
  readonly config: SiteSampleConfig;
  readonly origin: string;
  readonly view: string;
  readonly #models: JsonStore<ModelsFile>;
  readonly #grants: JsonStore<GrantsFile>;
  readonly #usageStore: JsonStore<SampleUsageRecord[]>;
  readonly usage: UsageBook;
  readonly limiter: SampleLimiter;
  readonly cache: SampleCache;
  readonly consent: ConsentHost;
  #gateway: ModelGateway;
  #maxOutputTokens: number;
  /** Sources kept for this tab only, never saved. */
  readonly #tabOnly: Record<string, ModelProviderConfig> = {};
  readonly #listeners = new Set<(event: SampleLibraryEvent) => void>();
  readonly #changes = new Set<() => void>();
  readonly #artifacts = new Map<string, BrowserArtifact>();
  readonly #calls = new Map<string, RunningCall>();
  readonly #running = new Map<string, number>();
  readonly #fetch: FetchLike;
  readonly #now: () => number;
  readonly #stops: Array<() => void> = [];

  constructor(options: BrowserModelsOptions) {
    this.account = options.account;
    this.config = options.config;
    this.origin = options.origin;
    this.view = options.view ?? randomView();
    this.#now = options.now ?? Date.now;
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    const storage = options.storage;
    const events = options.events ?? null;
    this.#models = new JsonStore(SITE_KEYS.models + this.account, { storage, events, parse: modelsFileOf, empty: () => ({ providers: {} }) });
    this.#grants = new JsonStore(SITE_KEYS.grants + this.account, { storage, events, parse: (d) => (isRecord(d) ? (d as GrantsFile) : {}), empty: () => ({}) });
    this.#usageStore = new JsonStore(SITE_KEYS.usage + this.account, {
      storage,
      events,
      parse: (d) => (Array.isArray(d) ? (d as SampleUsageRecord[]) : []),
      empty: () => [],
    });
    this.usage = new StoredUsage(this.#usageStore, this.#now);
    const limits = limitsOf(this.models());
    this.limiter = new SampleLimiter({ perHour: limits.perArtifactPerHour, counter: this.usage.counter(), days: this.usage.sourceCounter(), now: this.#now });
    this.cache = new SampleCache({ now: this.#now });
    this.consent = new ConsentHost({
      grants: {
        lookup: (artifactId, typeId, images) => this.#lookup(artifactId, typeId, images),
        allow: (scope, target, provider, images) => this.#writeGrants(allowGrant(this.#grants.read(), scope, target, provider, images)),
      },
      keyChoices: () => this.#keyChoices(),
      sourceOf: (ref) => this.sourceOf(ref),
      // No agent app answers on a site.
      harnessChoices: () => [],
      used: (id) => this.usage.used(id),
      // The wider tiers only for an artifact the signed-in account owns.
      scopesFor: (context) => (this.#owned(context.artifactId) ? ['artifact', 'type', 'all'] : ['artifact']),
      emit: (event) => this.#emit(event),
      // This window shows the artifact whose page calls.
      shellShowing: () => true,
      shellUrl: () => this.origin,
      started: (context) => this.#used(context, 'start'),
      record: (record) => this.usage.append(record),
      log: () => {},
      now: this.#now,
      ...(options.consentCooldownMs !== undefined ? { cooldownMs: options.consentCooldownMs } : {}),
    });
    this.#maxOutputTokens = limits.maxOutputTokens;
    this.#gateway = this.#newGateway();
    // Another tab added a source, allowed a page, or made a call.
    this.#stops.push(this.#usageStore.onChange(() => this.usage.reload()));
    for (const store of [this.#models, this.#grants, this.#usageStore]) this.#stops.push(store.onChange(() => this.#changed()));
  }

  /** Stops listening to the other tabs. */
  close(): void {
    for (const stop of this.#stops.splice(0)) stop();
  }

  #newGateway(): ModelGateway {
    return new ModelGateway({ host: this.consent, limiter: this.limiter, cache: this.cache, maxOutputTokens: this.#maxOutputTokens, perSourcePerDay: () => limitsOf(this.models()).perSourcePerDay, now: this.#now });
  }

  /** The gateway, with the limits as they are now. */
  gateway(): ModelGateway {
    const limits = limitsOf(this.models());
    this.limiter.perHour = limits.perArtifactPerHour;
    if (limits.maxOutputTokens !== this.#maxOutputTokens) {
      this.#maxOutputTokens = limits.maxOutputTokens;
      this.#gateway = this.#newGateway();
    }
    return this.#gateway;
  }

  // ---- events -------------------------------------------------------------------------------------------------------

  /** `grant/ask`, `grant/answered` and `sample/used`, as the daemon sends them on its event stream. */
  on(listener: (event: SampleLibraryEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Another tab changed the sources, the permissions or the usage. */
  onChange(listener: () => void): () => void {
    this.#changes.add(listener);
    return () => this.#changes.delete(listener);
  }

  #emit(event: SampleLibraryEvent): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener(event);
      } catch (error) {
        queueMicrotask(() => {
          throw error;
        });
      }
    }
  }

  #changed(): void {
    for (const listener of [...this.#changes]) listener();
  }

  #used(context: ConsentCallContext, phase: 'start' | 'end'): void {
    const started = context.started;
    if (!started) return;
    const running = Math.max(0, (this.#running.get(context.artifactId) ?? 0) + (phase === 'start' ? 1 : -1));
    if (running) this.#running.set(context.artifactId, running);
    else this.#running.delete(context.artifactId);
    this.#emit({
      type: 'sample/used',
      artifactId: context.artifactId,
      phase,
      provider: started.provider,
      source: started.source,
      running,
      today: this.usage.today(context.artifactId),
      ...(phase === 'start' && started.firstUnasked ? { firstUnasked: started.firstUnasked } : {}),
    });
  }

  // ---- sources ------------------------------------------------------------------------------------------------------

  /** The sources: the ones kept in this browser, and this tab's own. */
  models(): ModelsFile {
    const saved = this.#models.read();
    return { ...saved, providers: { ...saved.providers, ...this.#tabOnly } };
  }

  /** Why a source cannot be used on this site, in words, or null. */
  endpointProblem(config: Pick<ModelProviderConfig, 'baseUrl' | 'kind'>): string | null {
    const base = baseUrlOf(config as ModelProviderConfig);
    const problem = siteEndpointProblem(base, this.config, this.origin);
    if (!problem) return null;
    if (problem === 'endpoint_not_allowed') return t('siteEndpointNotAllowed', { origin: originOf(base), allowed: (this.config.endpoints ?? []).join(', ') });
    if (problem === 'endpoint_needs_https') return t('siteEndpointNeedsHttps');
    return t('sourceEndpointBad');
  }

  /** The source a ref stands for now; null when there is none, or its endpoint is not allowed on this site. */
  sourceOf(ref: ProviderRef): ResolvedSource | null {
    const parsed = parseProviderRef(ref);
    if (!parsed || parsed.kind === 'harness') return null;
    const config = this.models().providers[parsed.name];
    if (!config || this.endpointProblem(config)) return null;
    return keySource(parsed.name, config, { fetch: this.#fetch });
  }

  #keyChoices(): { choices: GrantChoice[]; preselect?: ProviderRef } {
    const models = this.models();
    const choices = Object.entries(models.providers).map(([name, config]): GrantChoice => {
      const view = providerView(name, config);
      const problem = this.endpointProblem(config);
      return { provider: name, kind: config.kind, label: view.label, host: view.host, available: !problem, ...(problem ? { reason: problem } : {}) };
    });
    return models.default ? { choices, preselect: models.default } : { choices };
  }

  /** `models.list`: never a key. No agent app is listed: none answers on a site. */
  modelsList(): ModelsListResponse & { providers: BrowserProviderView[] } {
    const models = this.models();
    const limits = limitsOf(models);
    return {
      default: models.default && models.providers[models.default] ? models.default : null,
      providers: Object.entries(models.providers).map(([name, config]) => ({
        ...providerView(name, config),
        ...(config.apiKey ? { day: { calls: this.limiter.dayCalls(name), limit: limits.perSourcePerDay } } : {}),
        ...(this.#tabOnly[name] ? { tabOnly: true } : {}),
      })),
      harnesses: [],
      limits,
    };
  }

  /** The checks a site adds to a source: its endpoint, and a key typed in (there is no environment to read one from). */
  #checkSource(value: unknown): void {
    const config = providerFrom(value, { modelsOptional: true });
    const problem = this.endpointProblem(config);
    if (problem) throw new OpenArtifactsError('invalid_argument', problem);
    if (config.apiKey && /^\$\{/.test(config.apiKey)) throw new OpenArtifactsError('invalid_argument', t('siteKeyNoEnv'));
  }

  /** `models.set`; with `tabOnly`, the source is kept for this tab only. */
  modelsSet(request: BrowserModelsSetRequest): { ok: true } {
    if (request.provider !== undefined) this.#checkSource(request.provider);
    const change = applyModelsSet(this.models(), request);
    const saved = this.#models.read();
    const next: ModelsFile = { ...change.models, providers: { ...saved.providers } };
    if (request.provider !== undefined) {
      const name = sourceName(request.name);
      const provider = change.models.providers[name]!;
      if (request.tabOnly === true) {
        this.#tabOnly[name] = provider;
        delete next.providers[name];
      } else {
        delete this.#tabOnly[name];
        next.providers[name] = provider;
      }
    }
    this.#models.write(next);
    return { ok: true };
  }

  /** `models.remove`: the source is forgotten in this browser (its key with it). */
  modelsRemove(name: string): { removed: boolean } {
    if (this.#tabOnly[name]) {
      delete this.#tabOnly[name];
      return { removed: true };
    }
    const next = removeSource(this.#models.read(), name);
    if (next) this.#models.write(next);
    return { removed: !!next };
  }

  /** Forgets every key source of this account in this browser (and this tab's). */
  forgetKeys(): void {
    for (const name of Object.keys(this.#tabOnly)) delete this.#tabOnly[name];
    this.#models.clear();
  }

  /** `models.test`, from this browser: what a refused or unreachable endpoint means is said in words of its own. */
  async modelsTest(request: ModelsTestRequest): Promise<ModelsTestResult> {
    const saved = this.models().providers;
    const name = request.name === undefined ? null : sourceName(request.name);
    let config: ModelProviderConfig;
    if (request.provider !== undefined) {
      config = providerFrom(request.provider, { modelsOptional: true });
      const before = name ? saved[name] : undefined;
      carryKey(config, before, request.provider);
    } else {
      if (!name) throw new OpenArtifactsError('invalid_argument', 'name (a saved source) or provider (one to try).');
      const found = saved[name];
      if (!found) throw new OpenArtifactsError('not_found', `No model source ${name}.`);
      config = found;
    }
    const problem = this.endpointProblem(config);
    if (problem) return { ok: false, message: problem };
    let unreachable: string | null = null;
    const result = await testSource(config, {
      name,
      fetch: this.#fetch,
      reach: (url) => {
        const host = hostOf(url);
        unreachable = reachProblemOf(url, this.origin) === 'private' ? t('siteReachPrivate', { label: labelOf(config), host }) : t('siteReachBlocked', { label: labelOf(config), host, origin: this.origin });
        return unreachable;
      },
    });
    return !result.ok && unreachable && result.status === undefined ? { ...result, message: unreachable } : result;
  }

  // ---- permissions and usage ---------------------------------------------------------------------------------------

  /** What this Shell knows of an artifact (its type and title, for the dialog and the effective permission). */
  noteArtifact(artifact: BrowserArtifact): void {
    const before = this.#artifacts.get(artifact.id);
    this.#artifacts.set(artifact.id, { ...before, ...artifact, ...(artifact.imagesDeclared === undefined && before?.imagesDeclared ? { imagesDeclared: true } : {}) });
  }

  #owned(artifactId: string): boolean {
    return this.#artifacts.get(artifactId)?.owned === true;
  }

  /** The permission that governs an artifact: for one the account does not own, only its own. */
  #lookup(artifactId: string, typeId: string, images: boolean): SampleGrantLookup {
    const file = this.#grants.read();
    return lookupSampleGrant(this.#owned(artifactId) ? file : artifactTierOnly(file), artifactId, typeId, images);
  }

  #writeGrants(file: GrantsFile): void {
    this.#grants.write(file);
  }

  /** `grants.list`; with an artifact this Shell knows, the permission that governs it. */
  grantsList(artifactId?: string): GrantsListResponse {
    const grants = this.#grants.read();
    const pending = this.consent.pending().filter((ask) => !artifactId || ask.artifactId === artifactId);
    const artifact = artifactId ? this.#artifacts.get(artifactId) : undefined;
    if (!artifactId) return { grants, pending };
    const typeId = artifact?.typeId ?? '';
    return { grants, effective: { artifactId, ...this.#lookup(artifactId, typeId, artifact?.imagesDeclared === true) }, pending };
  }

  /** `grants.answer`. */
  grantsAnswer(request: GrantsAnswerRequest): { allowed: boolean; artifactId: string } {
    return this.consent.answer(request);
  }

  /** `grants.revoke`. */
  grantsRevoke(request: GrantsRevokeRequest): { changed: boolean } {
    if (request.server !== undefined) throw new OpenArtifactsError('invalid_argument', 'server: there are no connectors on a site.');
    // A wider tier answered for one artifact (its page's `permissions.request`) only when the account owns it.
    if ((request.scope === 'type' || request.scope === 'all') && request.provider !== undefined && request.artifactId && !this.#owned(request.artifactId)) {
      throw new OpenArtifactsError('invalid_argument', 'scope: an artifact this account does not own may be allowed by itself only (scope: artifact).');
    }
    const next = revokeGrant(this.#grants.read(), request);
    if (next) this.#writeGrants(next);
    return { changed: !!next };
  }

  /** `usage.summary`. */
  usageSummary(artifactId?: string): UsageSummaryResponse {
    return { artifacts: this.usage.summary((id) => this.limiter.state(id).hour, artifactId) };
  }

  // ---- calls ----------------------------------------------------------------------------------------------------

  /** Whether a call of the artifact would go ahead, be refused, or ask (asking nobody). */
  grantState(artifact: BrowserArtifact): SampleGrantState {
    const found = this.#lookup(artifact.id, artifact.typeId, artifact.imagesDeclared === true);
    if (found.state === 'denied') return 'denied';
    if (found.state === 'granted' && this.sourceOf(found.grant.provider)) return 'granted';
    return 'none';
  }

  /**
   * The transport of an artifact's calls from this window: a page's (its inner shell hands them over) or an editor's
   * (the broker calls it). Call ids are the caller's.
   */
  transport(artifact: BrowserArtifact): SampleTransport {
    this.noteArtifact(artifact);
    const listeners = new Set<(message: { call: string; event: SampleProgressEvent }) => void>();
    const emit = (call: string, event: SampleProgressEvent): void => {
      for (const listener of [...listeners]) listener({ call, event });
    };
    const context = (): Omit<ConsentCallContext, 'started'> => {
      const known = this.#artifacts.get(artifact.id) ?? artifact;
      return { artifactId: known.id, typeId: known.typeId, imagesDeclared: known.imagesDeclared === true, view: this.view, title: known.title, scope: this.account };
    };
    return {
      start: async (call, input, modelTier, options): Promise<SampleEndEvent> => {
        const abort = new AbortController();
        const running: RunningCall = { artifactId: artifact.id, abort, tools: null };
        this.#calls.set(call, running);
        const ctx: ConsentCallContext = { ...context() };
        try {
          const result = await this.gateway().sample({
            context: ctx,
            input,
            modelTier,
            options,
            onDelta: (text) => emit(call, { t: 'delta', text }),
            onWait: (why) => emit(call, { t: 'wait', for: why }),
            runTools: (calls, round, signal) =>
              new Promise<SampleToolResult[]>((resolve, reject) => {
                const onAbort = (): void => {
                  running.tools = null;
                  reject(signal.reason);
                };
                if (signal.aborted) return onAbort();
                running.tools = {
                  round,
                  resolve: (results) => {
                    running.tools = null;
                    signal.removeEventListener('abort', onAbort);
                    resolve(results);
                  },
                };
                signal.addEventListener('abort', onAbort, { once: true });
                emit(call, { t: 'tool', sample: call, round, calls });
              }),
            signal: abort.signal,
          });
          return { t: 'done', ...result };
        } catch (error) {
          return { t: 'error', ...toSampleFailure(error).toJSON() };
        } finally {
          this.#calls.delete(call);
          this.#used(ctx, 'end');
        }
      },
      toolResults: async (call, results) => {
        const running = this.#calls.get(call);
        if (!running?.tools || running.artifactId !== artifact.id || !Array.isArray(results)) return false;
        running.tools.resolve(results.filter((r) => r && typeof r.id === 'string' && typeof r.content === 'string').map((r) => ({ id: r.id, content: r.content, ...(r.isError === true ? { isError: true } : {}) })));
        return true;
      },
      cancel: async (call) => {
        const running = this.#calls.get(call);
        if (running?.artifactId === artifact.id) running.abort.abort();
      },
      readLimits: async (): Promise<SampleLimits | { error: SampleError }> => {
        try {
          const { view: _view, title: _title, ...rest } = context();
          return await this.gateway().limits(rest);
        } catch (error) {
          return { error: toSampleFailure(error).toJSON() };
        }
      },
      readState: async () => this.grantState(this.#artifacts.get(artifact.id) ?? artifact),
      onEvent: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}
