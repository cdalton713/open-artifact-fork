/**
 * A page's `sample` calls on this computer: the one {@link ModelGateway} of the daemon (its limiter, its in-memory
 * answer cache), the consent host, `models.json`, `grants.json` and the usage log, behind the Type API routes
 * (`type.sample`, `type.sample.tool`, `type.sample.limits`) and the person's Library routes (`models.*`, `grants.*`,
 * `usage.summary`). The daemon checks who calls; this answers.
 */

import { randomBytes } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import {
  harnessProviderRef,
  isKeyReference,
  OpenArtifactsError,
  parseProviderRef,
  SAMPLE_STREAM_CONTENT_TYPE,
  type GrantChoice,
  type GrantsListResponse,
  type ModelProviderConfig,
  type ModelsCatalogResponse,
  type ModelsListResponse,
  type ModelsTestResult,
  type ProviderRef,
  type SampleLibraryEvent,
  type SampleLimits,
  type SampleStreamEvent,
  type SampleToolCall,
  type SampleToolResult,
  type SampleUsageRecord,
  type TypeApiSampleRequest,
  type TypeApiSampleToolRequest,
  type UsageSummaryResponse,
} from '@openartifactsai/protocol';
import {
  listModels,
  ModelGateway,
  SampleCache,
  SampleLimiter,
  toSampleFailure,
  type FetchLike,
  type ResolvedSource,
} from '@openartifactsai/model-gateway';
import { applyModelsSet, carryKey, keySource, labelOf, limitsOf, modelsFile, providerFrom, providerView, readModels, removeSource, sourceName } from './config.ts';
import { ModelCatalog } from './cli/catalog.ts';
import { ConsentHost, type DaemonCallContext } from './consent.ts';
import { GrantStore } from './grants.ts';
import { generateOf } from '../harness-profiles.ts';
import type { HarnessSources } from './harness-sources.ts';
import { KeyKeeper } from '../key-keeper.ts';
import { limitsPlace } from '../person-step.ts';
import { UsageLog } from './usage.ts';

/** The artifact a call is about, as the daemon knows it. */
export interface SampleArtifact {
  id: string;
  typeId: string;
  title: string;
  /** For a page of a third-party type: the dialog's line saying so. */
  typeNotice?: string;
  /**
   * Only a permission for this artifact covers it, not one for its type or for every page: a guest of the local network
   * changed its page.
   */
  ownOnly?: boolean;
  /** The page declares `sample: {images: true}` (as its record says; the Type API request says it for a call). */
  imagesDeclared?: boolean;
  /** The page declares `sample: {webSearch: true}` (as its record says). */
  webSearchDeclared?: boolean;
  /** The app whose session owns the artifact (its Harness source is offered first). */
  owner?: { harness: string; session?: string | null; workspace?: string | null };
  /** The apps that opened a view of it. */
  openers?: string[];
}

/** {@link ModelService}'s options. */
export interface ModelServiceOptions {
  /** Sends an event to the Shells on the Library event stream. */
  emit(event: SampleLibraryEvent): void;
  /** Whether a Shell may be showing the artifact. */
  shellShowing(artifactId: string): boolean;
  /** The Shell page of an artifact. */
  shellUrl(artifactId: string): string;
  log(line: string): void;
  /** The `fetch` the key sources use (tests). */
  fetch?: FetchLike;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  /** How long a closed consent dialog keeps an artifact from asking again, ms (tests). */
  consentCooldownMs?: number;
  /** The agent apps that can answer (Harness sources); none without. */
  harnesses?: HarnessSources;
  /** The lists of models the apps' command lines take (default one of its own; tests). */
  catalog?: ModelCatalog;
  /** Keeps the sources' keys (the daemon's one); without: in the file. */
  keys?: KeyKeeper;
}

/** A call that runs, by its id (the stream's `start`). */
interface RunningCall {
  id: string;
  artifactId: string;
  /** The round whose tool results the call waits for. */
  tools: { round: number; calls: SampleToolCall[]; resolve(results: SampleToolResult[]): void } | null;
}

/** How long `models.test` may take, ms. */
const TEST_MS = 30_000;
/** The largest Type API `sample` body: the prompt, up to 5 MB of images in base64, the tools. */
export const SAMPLE_BODY_LIMIT = 8 << 20;

export class ModelService {
  readonly grants: GrantStore;
  readonly usage: UsageLog;
  readonly consent: ConsentHost;
  readonly limiter: SampleLimiter;
  readonly cache: SampleCache;
  #gateway: ModelGateway;
  #maxOutputTokens: number;
  readonly #options: ModelServiceOptions;
  readonly #keys: KeyKeeper;
  readonly #catalog: ModelCatalog;
  readonly #calls = new Map<string, RunningCall>();
  readonly #running = new Map<string, number>();

  constructor(options: ModelServiceOptions) {
    this.#options = options;
    this.#keys = options.keys ?? new KeyKeeper();
    this.#catalog = options.catalog ?? new ModelCatalog({ ...(options.env ? { env: options.env } : {}), ...(options.now ? { now: options.now } : {}) });
    const now = options.now ?? Date.now;
    this.grants = new GrantStore();
    this.usage = new UsageLog({ now });
    const limits = limitsOf(readModels());
    this.limiter = new SampleLimiter({ perHour: limits.perArtifactPerHour, counter: this.usage.counter(), days: this.usage.sourceCounter(), now, words: { settings: limitsPlace } });
    this.cache = new SampleCache({ now });
    this.consent = new ConsentHost({
      grants: this.grants,
      keyChoices: () => this.#keyChoices(),
      sourceOf: (ref, context) => this.sourceOf(ref, context),
      harnessChoices: (context) => options.harnesses?.choices({ owner: context?.owner?.harness ?? null, openers: context?.openers ?? [] }) ?? [],
      scopesFor: (context) => ((context as DaemonCallContext).ownOnly ? ['artifact'] : ['artifact', 'type', 'all']),
      used: (id) => this.usage.used(id),
      emit: options.emit,
      shellShowing: options.shellShowing,
      shellUrl: options.shellUrl,
      started: (context) => this.#used(context, 'start'),
      record: (record) => {
        // A source's own words (a command line's standard error, its paths) go to this log, never to the page.
        if (record.detail) options.log(`sample ${record.artifactId} ${record.provider} ${record.code}: ${record.detail}`);
        this.usage.append(this.#named(record));
      },
      log: options.log,
      now,
      ...(options.consentCooldownMs !== undefined ? { cooldownMs: options.consentCooldownMs } : {}),
    });
    this.#maxOutputTokens = limits.maxOutputTokens;
    this.#gateway = this.#newGateway(now);
  }

  #newGateway(now: () => number): ModelGateway {
    return new ModelGateway({
      host: this.consent,
      limiter: this.limiter,
      cache: this.cache,
      maxOutputTokens: this.#maxOutputTokens,
      perSourcePerDay: () => limitsOf(readModels()).perSourcePerDay,
      now,
    });
  }

  /** The gateway, with `models.json`'s limits as they are now. */
  gateway(): ModelGateway {
    const limits = limitsOf(readModels());
    this.limiter.perHour = limits.perArtifactPerHour;
    if (limits.maxOutputTokens !== this.#maxOutputTokens) {
      this.#maxOutputTokens = limits.maxOutputTokens;
      this.#gateway = this.#newGateway(this.#options.now ?? Date.now);
    }
    return this.#gateway;
  }

  /**
   * The source a ref stands for now: a key source of `models.json`, or an agent app that can answer now (for the call
   * of `context`, which names the artifact to it).
   */
  sourceOf(ref: ProviderRef, context?: DaemonCallContext): ResolvedSource | null {
    const parsed = parseProviderRef(ref);
    if (!parsed) return null;
    if (parsed.kind === 'harness') {
      const owner = context?.owner?.harness === parsed.harness ? context.owner : undefined;
      return (
        this.#options.harnesses?.resolve(parsed.harness, {
          artifactId: context?.artifactId ?? '',
          title: context?.title ?? '',
          ...(owner?.session ? { session: owner.session } : {}),
          ...(owner?.workspace ? { workspace: owner.workspace } : {}),
        }) ?? null
      );
    }
    const config = readModels().providers[parsed.name];
    return config ? this.#keySource(parsed.name, config) : null;
  }

  /** The source of an entry; one whose key the key store has, not read yet, reads it once a call may go there. */
  #keySource(name: string, config: ModelProviderConfig): ResolvedSource {
    const known = this.#revealed(config);
    const source = keySource(name, known, this.#sourceOptions());
    if (!known.apiKey || !isKeyReference(known.apiKey)) return source;
    return { ...source, prepare: async () => keySource(name, await this.#withKey(config), this.#sourceOptions()) };
  }

  /** An entry with its key as it is sent, as far as it was read from the key store. */
  #revealed(config: ModelProviderConfig): ModelProviderConfig {
    return config.apiKey ? { ...config, apiKey: this.#keys.reveal(config.apiKey) } : config;
  }

  /** The same, the key store asked first. A key it does not give stays a reference, which is never sent ({@link keySource}). */
  async #withKey(config: ModelProviderConfig): Promise<ModelProviderConfig> {
    await this.#keys.load([config.apiKey]);
    return this.#revealed(config);
  }

  /** Looks again for the agent apps' command lines (the dialog and `models.list` then list them as they are). */
  refreshHarnesses(): Promise<void> {
    return this.#options.harnesses?.refresh() ?? Promise.resolve();
  }

  /** Whether a ref names a source that exists (one that may not answer now included). */
  known(ref: ProviderRef): boolean {
    const parsed = parseProviderRef(ref);
    if (!parsed) return false;
    if (parsed.kind === 'harness') return !!this.#options.harnesses?.get(parsed.harness);
    return !!readModels().providers[parsed.name];
  }

  /** A usage record of an agent app says which app, and which way it was reached. */
  #named(record: SampleUsageRecord): SampleUsageRecord {
    const parsed = parseProviderRef(record.provider);
    if (parsed?.kind !== 'harness' || !this.#options.harnesses) return record;
    const way = this.#options.harnesses.lastWay.get(parsed.harness);
    const source = this.#options.harnesses.get(parsed.harness)?.title;
    return { ...record, ...(way ? { way } : {}), ...(source ? { source } : {}) };
  }

  #sourceOptions(): { fetch?: FetchLike; env?: NodeJS.ProcessEnv } {
    return { ...(this.#options.fetch ? { fetch: this.#options.fetch } : {}), ...(this.#options.env ? { env: this.#options.env } : {}) };
  }

  /** The key sources a consent dialog offers (names and hosts only), and the default one. */
  #keyChoices(): { choices: GrantChoice[]; preselect?: ProviderRef } {
    const models = readModels();
    const env = this.#options.env ?? process.env;
    // One the key store did not give is asked for again, for the next time the dialog opens.
    void this.#keys.load(Object.values(models.providers).map((config) => config.apiKey));
    const choices = Object.entries(models.providers).map(([name, config]): GrantChoice => {
      const view = providerView(name, config, env);
      const unset = view.keyEnv && !view.keyEnv.set ? view.keyEnv.name : null;
      const lost = this.#keys.failed(config.apiKey);
      return {
        provider: name,
        kind: config.kind,
        label: view.label,
        host: view.host,
        available: !unset && !lost,
        ...(unset ? { reason: `${unset} is not set` } : lost ? { reason: 'its key could not be read from the key store' } : {}),
      };
    });
    return models.default ? { choices, preselect: models.default } : { choices };
  }

  /** `sample/used` for a call that starts or ends. */
  #used(context: DaemonCallContext, phase: 'start' | 'end'): void {
    const started = context.started;
    if (!started) return;
    const running = Math.max(0, (this.#running.get(context.artifactId) ?? 0) + (phase === 'start' ? 1 : -1));
    if (running) this.#running.set(context.artifactId, running);
    else this.#running.delete(context.artifactId);
    this.#options.emit({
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

  // ---- Type API ----------------------------------------------------------------------------------------------------

  /**
   * `type.sample`: one call, answered as NDJSON {@link SampleStreamEvent} lines until `done` or `error`. The request's
   * end (the caller went away) cancels the call, and the provider's request with it.
   */
  async stream(artifact: SampleArtifact, body: Partial<TypeApiSampleRequest>, res: ServerResponse): Promise<void> {
    const view = typeof body.view === 'string' && body.view ? body.view.slice(0, 200) : '';
    if (!view) throw new OpenArtifactsError('invalid_argument', 'view: the id of the view that calls (a decline holds for it).');
    const options = body.options && typeof body.options === 'object' && !Array.isArray(body.options) ? body.options : {};
    const id = `smp_${randomBytes(12).toString('base64url')}`;
    const abort = new AbortController();
    let ended = false;
    const write = (event: SampleStreamEvent): void => {
      if (ended || res.writableEnded || res.destroyed) return;
      res.write(`${JSON.stringify(event)}\n`);
    };
    res.writeHead(200, { 'Content-Type': SAMPLE_STREAM_CONTENT_TYPE, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.on('close', () => {
      if (!ended) abort.abort();
    });
    const call: RunningCall = { id, artifactId: artifact.id, tools: null };
    this.#calls.set(id, call);
    write({ t: 'start', sample: id });
    const context: DaemonCallContext = {
      artifactId: artifact.id,
      typeId: artifact.typeId,
      // What the artifact record declares, never what the request says of itself.
      imagesDeclared: artifact.imagesDeclared === true,
      // An editor has no page declaring it, so its calls never search.
      webSearchDeclared: artifact.webSearchDeclared === true && body.runtime !== 'editor',
      view,
      title: artifact.title,
      ...(artifact.ownOnly ? { ownOnly: true } : {}),
      ...(artifact.typeNotice ? { typeNotice: artifact.typeNotice } : {}),
      ...(artifact.owner ? { owner: artifact.owner } : {}),
      ...(artifact.openers?.length ? { openers: artifact.openers } : {}),
      stream: write,
    };
    try {
      await this.refreshHarnesses();
      const result = await this.gateway().sample({
        context,
        input: body.input as TypeApiSampleRequest['input'],
        modelTier: (body.modelTier ?? 'default') as TypeApiSampleRequest['modelTier'],
        options,
        onDelta: (text) => write({ t: 'delta', text }),
        onWait: (why) => write({ t: 'wait', for: why }),
        runTools: (calls, round, signal) =>
          new Promise<SampleToolResult[]>((resolve, reject) => {
            const onAbort = (): void => {
              call.tools = null;
              reject(signal.reason);
            };
            if (signal.aborted) return onAbort();
            call.tools = {
              round,
              calls,
              resolve: (results) => {
                call.tools = null;
                signal.removeEventListener('abort', onAbort);
                resolve(results);
              },
            };
            signal.addEventListener('abort', onAbort, { once: true });
            write({ t: 'tool', sample: id, round, calls });
          }),
        signal: abort.signal,
      });
      write({ t: 'done', ...result });
    } catch (error) {
      write({ t: 'error', ...toSampleFailure(error).toJSON() });
    } finally {
      this.#calls.delete(id);
      this.#used(context, 'end');
      ended = true;
      if (!res.writableEnded) res.end();
    }
  }

  /** `type.sample.tool`: one round's results for a call that waits for them. */
  tool(artifactId: string, body: Partial<TypeApiSampleToolRequest>): { ok: true } {
    const call = typeof body.sample === 'string' ? this.#calls.get(body.sample) : undefined;
    // Another artifact's call is as good as none.
    if (!call || call.artifactId !== artifactId) throw new OpenArtifactsError('not_found', `No running sample call ${String(body.sample)} of ${artifactId}.`);
    if (!call.tools) throw new OpenArtifactsError('conflict', `The call ${call.id} is not waiting for tool results.`);
    if (body.round !== call.tools.round) throw new OpenArtifactsError('conflict', `The call ${call.id} waits for the results of round ${call.tools.round}, not ${String(body.round)}.`);
    const results = body.results;
    if (!Array.isArray(results) || results.some((r) => !r || typeof r !== 'object' || typeof r.id !== 'string' || typeof r.content !== 'string')) {
      throw new OpenArtifactsError('invalid_argument', 'results: a list of {id, content, isError?}, one per tool call of the round.');
    }
    call.tools.resolve(results.map((r) => ({ id: r.id, content: r.content, ...(r.isError === true ? { isError: true } : {}) })));
    return { ok: true };
  }

  /** `type.sample.limits`: a view's {@link SampleLimits}, asking nobody. */
  async limits(artifact: SampleArtifact, images: boolean, webSearch = false): Promise<SampleLimits> {
    await this.refreshHarnesses();
    const context: Omit<DaemonCallContext, 'view'> = {
      artifactId: artifact.id,
      typeId: artifact.typeId,
      // Only what the artifact record declares: a request never adds images or web search to it.
      imagesDeclared: images && artifact.imagesDeclared === true,
      webSearchDeclared: webSearch && artifact.webSearchDeclared === true,
      title: artifact.title,
      ...(artifact.ownOnly ? { ownOnly: true } : {}),
      ...(artifact.owner ? { owner: artifact.owner } : {}),
      ...(artifact.openers?.length ? { openers: artifact.openers } : {}),
    };
    return this.gateway().limits(context);
  }

  // ---- the person's Library routes ---------------------------------------------------------------------------------

  /** `models.list`: never a key. */
  list(): ModelsListResponse {
    const models = readModels();
    const env = this.#options.env ?? process.env;
    const limits = limitsOf(models);
    return {
      default: models.default ?? null,
      providers: Object.entries(models.providers).map(([name, config]) => ({
        ...providerView(name, config, env),
        ...(config.apiKey ? { day: { calls: this.limiter.dayCalls(name), limit: limits.perSourcePerDay } } : {}),
      })),
      harnesses: this.#options.harnesses?.views() ?? [],
      limits,
      keys: this.#keys.view({ path: modelsFile(), kind: 'models' }),
    };
  }

  /** `models.set`; answers what was done, in words for the audit line (never a key). */
  set(body: unknown): Promise<string[]> {
    const harnesses = this.#options.harnesses;
    return this.#keys.change({ path: modelsFile(), kind: 'models' }, () => {
      const change = applyModelsSet(readModels(), (body ?? {}) as Record<string, unknown>, harnesses ? (name, choice) => harnesses.checkChoice(name, choice) : undefined);
      return { value: change.models, answer: change.said };
    });
  }

  /**
   * `models.catalog`: the models an agent app's command line takes (`harness:<name>`), kept a day; `refresh` reads them
   * again. Never fails for a list it cannot read: `error` says why, and the person types a name instead.
   */
  async catalog(provider: unknown, refresh: boolean): Promise<ModelsCatalogResponse> {
    const ref = typeof provider === 'string' ? parseProviderRef(provider) : null;
    if (!ref || ref.kind !== 'harness') throw new OpenArtifactsError('invalid_argument', 'provider: harness:<name>, an agent app.');
    const harnesses = this.#options.harnesses;
    await this.refreshHarnesses();
    const generate = harnesses?.cliOf(ref.harness)?.generate ?? generateOf(ref.harness);
    const out: ModelsCatalogResponse = { provider: harnessProviderRef(ref.harness), models: [] };
    if (!generate?.listModels) return { ...out, error: 'This app cannot list its models: type a name.' };
    const result = await this.#catalog.get(ref.harness, generate, refresh);
    return { ...out, models: result.models, at: result.at, ...(result.error ? { error: result.error } : {}) };
  }

  /** `models.remove`: forgets a key source (and stops it being the default). Permissions naming it ask again. */
  async remove(body: { name?: unknown }): Promise<boolean> {
    const name = sourceName(body.name);
    if (!readModels().providers[name]) return false;
    return this.#keys.change({ path: modelsFile(), kind: 'models' }, () => {
      const models = readModels();
      const next = removeSource(models, name);
      return { value: next ?? models, answer: next !== null };
    });
  }

  /**
   * `models.test`: the shortest real request to a saved source (`name`) or an unsaved one (`provider`; without
   * `apiKey` it uses the saved key of `name`), and the endpoint's model list when it has one.
   */
  async test(body: { name?: unknown; provider?: unknown }): Promise<ModelsTestResult> {
    const saved = readModels().providers;
    let config: ModelProviderConfig;
    const name = body.name === undefined ? null : sourceName(body.name);
    if (body.provider !== undefined) {
      config = providerFrom(body.provider, { modelsOptional: true });
      const before = name ? saved[name] : undefined;
      carryKey(config, before, body.provider);
    } else {
      if (!name) throw new OpenArtifactsError('invalid_argument', 'name (a saved source) or provider (one to try).');
      const found = saved[name];
      if (!found) throw new OpenArtifactsError('not_found', `No model source ${name}.`);
      config = found;
    }
    config = await this.#withKey(config);
    const signal = AbortSignal.timeout(TEST_MS);
    const doFetch: FetchLike = this.#options.fetch ?? ((input, init) => fetch(input, init));
    const listed = await listModels(config, doFetch, signal, this.#options.env ?? process.env);
    const label = labelOf(config);
    if (!config.models.default) {
      // Nothing to ask yet: the list is the test.
      if ('models' in listed) return { ok: true, message: `${label} answered with ${listed.models.length} model(s).`, models: listed.models };
      return { ok: false, message: listed.message, ...(listed.status ? { status: listed.status } : {}) };
    }
    const source = keySource(name ?? 'test', config, this.#sourceOptions());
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
        message: failure ? failure.message : `${label} did not answer within ${TEST_MS / 1000} seconds.`,
        ...(failure?.status ? { status: failure.status } : {}),
        ...('models' in listed ? { models: listed.models } : {}),
      };
    }
  }

  /**
   * What a permission naming `ref` must know of it: whether it may be allowed for one artifact only (a read-only
   * command line), and who answers for it (an MCP client's identity), as the app list has it now.
   */
  harnessFacts(ref: string): { artifactOnly: boolean; who?: { identity: string; title: string } } {
    const parsed = parseProviderRef(ref);
    if (parsed?.kind !== 'harness') return { artifactOnly: false };
    const source = this.#options.harnesses?.get(parsed.harness);
    if (!source) return { artifactOnly: false };
    return { artifactOnly: source.artifactOnly === true, ...(source.identity ? { who: { identity: source.identity, title: source.title } } : {}) };
  }

  /** `grants.list`; with an artifact, the permission that governs it. */
  grantsList(artifact?: SampleArtifact): GrantsListResponse {
    const grants = this.grants.read();
    const pending = this.consent.pending().filter((ask) => !artifact || ask.artifactId === artifact.id);
    if (!artifact) return { grants, pending };
    const imagesDeclared = artifact.imagesDeclared === true;
    const webSearchDeclared = artifact.webSearchDeclared === true;
    const effective = { artifactId: artifact.id, ...this.grants.lookup(artifact.id, artifact.typeId, imagesDeclared, artifact.ownOnly, webSearchDeclared) };
    return { grants, effective, imagesDeclared, ...(webSearchDeclared ? { webSearchDeclared } : {}), pending };
  }

  /** `usage.summary`, every artifact's or one's. */
  usageSummary(artifactId?: string): UsageSummaryResponse {
    return { artifacts: this.usage.summary((id) => this.limiter.state(id).hour, artifactId) };
  }

  /** An artifact was deleted: its permissions go, and what its views were told. */
  /** Writes the usage still counting (the refusals of this minute) and stops its timer. */
  close(): void {
    this.usage.close();
  }

  /**
   * A guest of the local network is changing the artifact's page: what the person allowed it is taken back
   * ({@link GrantStore.guestEdited}), and a question open now, which is about the page as it was, is closed.
   */
  guestEdited(artifactId: string, why: string): boolean {
    this.consent.dropAsk(artifactId, why);
    return this.grants.guestEdited(artifactId);
  }

  forget(artifactId: string): boolean {
    this.consent.forget(artifactId);
    return this.grants.forget(artifactId);
  }
}
