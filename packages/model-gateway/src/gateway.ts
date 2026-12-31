/**
 * The gateway: one `sample` call from checks to answer. The host (the daemon, or a site's server) says who may call and
 * which source answers; the gateway does everything else, in this order:
 *
 * 1. the call's own checks (`invalid_request`, `prompt_too_large`, `image_rejected`, `images_unavailable`,
 *    `web_search_unavailable`) — nothing is asked or sent when they fail;
 * 2. the host's consent and source ({@link GatewayHost.authorize}), which may wait for the person;
 * 3. what the source can do (`images_unavailable`; a source without native tools has them emulated in text,
 *    {@link emulateTools}; one that cannot search the web answers from what it knows), and which model answers;
 * 4. the cache, then an identical call already running (both spend nothing and are not limited);
 * 5. the artifact's turn, and the source's day ({@link SampleLimiter}), then the rounds ({@link runRounds});
 * 6. a `json` reply that does not read as JSON fails `invalid_json` and is not cached; a good answer is stored;
 * 7. one usage record per call that reached a source, and one per call refused `not_granted` (no source, no tokens).
 */

import {
  MODEL_TIERS,
  normalizeSampleCache,
  parseSampleJson,
  SAMPLE_DEFAULT_MAX_OUTPUT_TOKENS,
  SAMPLE_EFFORTS,
  SAMPLE_IMAGE_MEDIA_TYPES,
  SAMPLE_MAX_IMAGES,
  SAMPLE_MAX_PROMPT_BYTES,
  SAMPLE_MAX_WEB_SEARCHES,
  SAMPLE_SEARCH_UNAVAILABLE,
  SAMPLE_SEARCH_WITH_TOOLS,
  sampleInputBytes,
  sampleInputProblem,
  sampleToolsProblem,
  type ModelEffort,
  type ProviderRef,
  type SampleCallResult,
  type SampleInput,
  type SampleLimits,
  type SampleModelTier,
  type SampleUsageRecord,
  type SampleWireOptions,
  type TierModels,
} from '@openartifactsai/protocol';
import { sampleCacheKey, SampleCache, SharedRun } from './cache.ts';
import { cancelled, SampleFailure, toSampleFailure } from './failure.ts';
import { framingPrompt } from './framing.ts';
import { SampleLimiter } from './limiter.ts';
import { limitsFor } from './limits.ts';
import { runRounds, type RunTools } from './loop.ts';
import { emulateTools } from './text-tools.ts';
import { resolveTierModel, type TierResolution } from './tiers.ts';
import { inputTurns } from './turns.ts';
import type { ModelProvider } from './types.ts';

/** Who is calling, as the host knows it. */
export interface SampleCallContext {
  artifactId: string;
  typeId: string;
  /** The artifact declares `sample: {images: true}`. */
  imagesDeclared: boolean;
  /** The artifact declares `sample: {webSearch: true}`, where its calls may search (a site and an editor never do). */
  webSearchDeclared?: boolean;
  /** More of the cache partition (on a site: the account). */
  scope?: string;
}

/** The source the host chose for a call. */
export interface ResolvedSource {
  /** What usage records name it by: a `models.json` key or `harness:<name>`. */
  ref: ProviderRef;
  provider: ModelProvider;
  models: TierModels;
  allowModels?: readonly string[];
  /** For `inherit`: the model the host says the person uses now. */
  inheritModel?: string;
  /** How hard it thinks when the page does not say (the person's setting for the source); a page's `effort` wins. */
  effort?: ModelEffort;
  /** It uses a key of the person's own: its calls count toward the source's day ({@link ModelGatewayOptions.perSourcePerDay}). */
  keyed?: boolean;
  /** Its key has still to be read: answers the source with it. Asked once the person allowed the call. */
  prepare?: () => Promise<ResolvedSource>;
  /** Why it cannot answer now (its key could not be read): a call fails so, and nothing is sent. */
  problem?: SampleFailure;
  /**
   * `provider` already emulates tools itself (for the usage record). Not needed otherwise: the gateway emulates them
   * for a source whose `describe().tools` is false, and marks the record then.
   */
  emulatedTools?: boolean;
  /**
   * The source may be allowed for one artifact only (an agent app's command line that can read files): a `type` or
   * `all` permission recorded with it does not let a call through, the person is asked ({@link GrantChoice.artifactOnly}).
   */
  artifactOnly?: boolean;
  /**
   * Who answers, as the permission records it (`SampleGrant.identity`): an MCP client's own name. A permission
   * recorded with another identity asks again.
   */
  identity?: string;
}

/** What the gateway asks of its host. */
export interface GatewayHost {
  /**
   * The person's consent for this call and the source that answers it. Rejects with the failure the page gets
   * (`not_granted`, `sampling_disabled`, `capability_disabled`, …). Calls `onWait` before it waits for the person.
   * `images`: the call carries images (an allowance without them may have to ask again).
   */
  authorize(context: SampleCallContext, call: { images: boolean }, onWait: () => void, signal: AbortSignal): Promise<ResolvedSource>;
  /** The source that would answer, asking nobody (for `limits()`); null when there is none yet. */
  preview(context: SampleCallContext): ResolvedSource | null | Promise<ResolvedSource | null>;
  /**
   * One record per call that reached a source, and per call refused `not_granted` (`provider` empty, no tokens).
   * Prompts and answers are never in it.
   */
  record?(record: SampleUsageRecord): void;
}

/** {@link ModelGateway}'s options. */
export interface ModelGatewayOptions {
  host: GatewayHost;
  limiter?: SampleLimiter;
  cache?: SampleCache;
  /** The output cap of every round. */
  maxOutputTokens?: number;
  /** Calls that may go to one source with a key per day, read at each call; 0 (the default): no cap. */
  perSourcePerDay?: () => number;
  now?: () => number;
}

/** One call, as the transport hands it over. */
export interface GatewayCall {
  context: SampleCallContext;
  input: SampleInput;
  modelTier: SampleModelTier;
  options: SampleWireOptions;
  /** More text (the deltas joined are the final text). */
  onDelta(text: string): void;
  /** The call waits: for the person's answer, or for the artifact's turn. */
  onWait?(why: 'consent' | 'turn'): void;
  /** Runs the page's tools (required for a call with tools). */
  runTools?: RunTools;
  signal: AbortSignal;
}

const MODEL_TIER_NAMES: readonly SampleModelTier[] = [...MODEL_TIERS, 'inherit'];

export class ModelGateway {
  readonly host: GatewayHost;
  readonly limiter: SampleLimiter;
  readonly cache: SampleCache;
  readonly #maxOutputTokens: number;
  readonly #perSourcePerDay: () => number;
  readonly #now: () => number;
  readonly #running = new Map<string, SharedRun>();

  constructor(options: ModelGatewayOptions) {
    this.host = options.host;
    this.limiter = options.limiter ?? new SampleLimiter();
    this.cache = options.cache ?? new SampleCache();
    this.#maxOutputTokens = options.maxOutputTokens ?? SAMPLE_DEFAULT_MAX_OUTPUT_TOKENS;
    this.#perSourcePerDay = options.perSourcePerDay ?? (() => 0);
    this.#now = options.now ?? Date.now;
  }

  /** `sample.limits()` of a view. */
  async limits(context: SampleCallContext): Promise<SampleLimits> {
    const source = await this.host.preview(context);
    if (!source) return limitsFor(null, context.imagesDeclared, context.webSearchDeclared);
    // Tools are always offered: a source without native ones has them emulated.
    const description = { ...source.provider.describe(), tools: true };
    return limitsFor(source.inheritModel ? { ...description, inherit: true } : description, context.imagesDeclared, context.webSearchDeclared);
  }

  /** Runs one call; rejects with a {@link SampleFailure}. */
  async sample(call: GatewayCall): Promise<SampleCallResult> {
    const { context, options, signal } = call;
    const images = options.images ?? [];
    const tools = options.tools ?? [];
    const json = options.format === 'json';
    // 1. The call's own checks.
    const inputProblem = sampleInputProblem(call.input);
    if (inputProblem) throw new SampleFailure('invalid_request', inputProblem);
    if (!MODEL_TIER_NAMES.includes(call.modelTier)) throw new SampleFailure('invalid_request', `modelTier: one of ${MODEL_TIER_NAMES.join(', ')}.`);
    if (options.effort !== undefined && !(SAMPLE_EFFORTS as readonly unknown[]).includes(options.effort)) throw new SampleFailure('invalid_request', `effort: one of ${SAMPLE_EFFORTS.join(', ')}.`);
    if (options.tools !== undefined) {
      const toolsProblem = sampleToolsProblem(options.tools);
      if (toolsProblem) throw new SampleFailure('invalid_request', toolsProblem);
    }
    if (options.webSearch && !context.webSearchDeclared) throw new SampleFailure('web_search_unavailable', SAMPLE_SEARCH_UNAVAILABLE);
    if (options.webSearch && tools.length) throw new SampleFailure('invalid_request', SAMPLE_SEARCH_WITH_TOOLS);
    const cacheOption = normalizeSampleCache(options.cache, tools.length > 0);
    if ('problem' in cacheOption) throw new SampleFailure('invalid_request', cacheOption.problem);
    if (sampleInputBytes(call.input) > SAMPLE_MAX_PROMPT_BYTES) throw new SampleFailure('prompt_too_large', `input: over ${SAMPLE_MAX_PROMPT_BYTES} bytes.`);
    if (images.length && !context.imagesDeclared) throw new SampleFailure('images_unavailable', 'This artifact does not declare images for sample.');
    if (images.length > SAMPLE_MAX_IMAGES) throw new SampleFailure('invalid_request', `images: at most ${SAMPLE_MAX_IMAGES}.`);
    for (const image of images) {
      if (!(SAMPLE_IMAGE_MEDIA_TYPES as readonly string[]).includes(image.mediaType)) throw new SampleFailure('image_rejected', `images: ${image.mediaType} is not accepted.`);
    }
    if (tools.length && !call.runTools) throw new SampleFailure('tools_unavailable', 'This view cannot run page tools.');
    if (signal.aborted) throw cancelled();

    // 2. Consent and source. A call the person's answer refused is recorded too (no source, nothing spent), so the
    // AI models panel shows that a page kept trying.
    const askedAt = this.#now();
    let source: ResolvedSource;
    try {
      source = await this.host.authorize(context, { images: images.length > 0 }, () => call.onWait?.('consent'), signal);
      if (source.prepare) source = await source.prepare();
    } catch (error) {
      if (!signal.aborted && toSampleFailure(error).code === 'not_granted') {
        this.host.record?.({ at: new Date(askedAt).toISOString(), artifactId: context.artifactId, provider: '', input: 0, output: 0, tokens: 'exact', ms: this.#now() - askedAt, code: 'not_granted', rounds: 0 });
      }
      throw error;
    }
    if (signal.aborted) throw cancelled();
    const startedAt = this.#now();
    const description = source.provider.describe();
    // A source without native tools gets them in text, through a wrapper of this call's own.
    const emulated = tools.length > 0 && !description.tools ? emulateTools(source.provider) : null;
    const provider = emulated ?? source.provider;
    const runTools = call.runTools && emulated ? emulated.screen(call.runTools) : call.runTools;
    // Set once the call has its turn: from there it goes to the source.
    let sent = false;
    const record = (code: SampleUsageRecord['code'], extra: Partial<SampleUsageRecord> = {}): void => {
      this.host.record?.({
        at: new Date(startedAt).toISOString(),
        artifactId: context.artifactId,
        provider: source.ref,
        tokens: 'unreported',
        ms: this.#now() - startedAt,
        code,
        rounds: 0,
        sent,
        ...(source.emulatedTools || emulated ? { emulatedTools: true } : {}),
        ...extra,
      });
    };

    // 3. What the source can do, and which model answers.
    if (source.problem) {
      record(source.problem.code);
      throw source.problem;
    }
    if (images.length && !description.images) throw new SampleFailure('images_unavailable', `${description.label} does not take images.`);
    const searching = options.webSearch === true && description.webSearch === true;
    const asked = { modelTier: call.modelTier, ...(options.model ? { model: options.model } : {}) };
    const resolution = resolveTierModel(asked, source);
    const effort = options.effort ?? source.effort;
    const applied = (result: SampleCallResult, used: TierResolution): SampleCallResult => {
      const out: SampleCallResult = { text: result.text, truncated: result.truncated, modelTierApplied: used.tierApplied };
      if (used.modelApplied) out.modelApplied = used.modelApplied;
      if (result.sources) out.sources = result.sources;
      if (result.jsonFrom) out.jsonFrom = result.jsonFrom;
      return out;
    };

    // 4. The cache, and an identical call already running.
    const cache = cacheOption.cache;
    const key = cache
      ? await sampleCacheKey({
          scope: [context.artifactId, source.ref, context.scope ?? ''].join('\n'),
          verb: json ? 'json' : 'sample',
          input: call.input,
          modelTier: call.modelTier,
          ...(options.model ? { model: options.model } : {}),
          ...(effort ? { effort } : {}),
          images,
          webSearch: searching,
          ...(source.inheritModel ? { inheritModel: source.inheritModel } : {}),
          resolvedModel: resolution.model,
        })
      : null;
    if (cache && key && !cache.refresh) {
      const hit = this.cache.get(key, cache.gcTime);
      if (hit) {
        call.onDelta(hit.text);
        record('ok', { cached: true });
        return hit;
      }
      const running = this.#running.get(key);
      if (running && !running.done) {
        try {
          const shared = await running.join(call.onDelta, signal);
          record('ok', { cached: true });
          return shared;
        } catch (error) {
          const failure = toSampleFailure(error);
          record(failure.code, { cached: true });
          throw failure;
        }
      }
    }

    // 5 and 6. The turn, the rounds, the answer's check.
    let usageExtra: Partial<SampleUsageRecord> = {};
    const run = async (onDelta: (text: string) => void, runSignal: AbortSignal): Promise<SampleCallResult> => {
      const release = await this.limiter.acquire(context.artifactId, {
        images: images.length > 0,
        signal: runSignal,
        onWait: () => call.onWait?.('turn'),
        ...(source.keyed ? { day: { source: source.ref, limit: this.#perSourcePerDay() } } : {}),
      });
      sent = true;
      try {
        const rounds = async (used: TierResolution) => {
          const result = await runRounds({
            provider,
            system: framingPrompt({ tools: tools.length > 0, json, webSearch: searching }),
            turns: inputTurns(call.input, images),
            model: used.model,
            ...(effort ? { effort } : {}),
            maxOutputTokens: this.#maxOutputTokens,
            ...(tools.length ? { tools } : {}),
            ...(runTools ? { runTools } : {}),
            ...(searching ? { webSearch: { maxSearches: SAMPLE_MAX_WEB_SEARCHES } } : {}),
            onDelta,
            signal: runSignal,
          });
          return { result, used };
        };
        let outcome: Awaited<ReturnType<typeof rounds>>;
        try {
          outcome = await rounds(resolution);
        } catch (error) {
          // A model the page named that the source does not have: the tier answers instead, without an error.
          const failure = toSampleFailure(error);
          if (!(failure.modelNotFound && resolution.modelApplied && !failure.text)) throw failure;
          outcome = await rounds(resolveTierModel({ modelTier: call.modelTier }, { models: source.models }));
        }
        const { result, used } = outcome;
        usageExtra = {
          model: result.model,
          rounds: result.rounds,
          ...(result.usage ? { input: result.usage.input, output: result.usage.output, tokens: result.estimated ? 'estimated' : 'exact' } : {}),
          ...(result.searches ? { searches: result.searches } : {}),
        };
        if (json && (result.truncated || !parseSampleJson(tools.length || searching ? result.lastText : result.text).ok)) {
          throw new SampleFailure('invalid_json', result.truncated ? 'The JSON reply was cut short.' : 'The reply held no JSON value.', { text: result.text });
        }
        const searched = searching ? { sources: result.sources ?? [], ...(json ? { jsonFrom: Math.max(0, result.text.lastIndexOf(result.lastText.trim())) } : {}) } : {};
        const answer = applied({ text: result.text, truncated: result.truncated, modelTierApplied: used.tierApplied, ...searched }, used);
        if (cache && key) this.cache.set(key, answer, cache.gcTime);
        return answer;
      } finally {
        release();
      }
    };

    try {
      let answer: SampleCallResult;
      if (key) {
        const shared = new SharedRun(run);
        this.#running.set(key, shared);
        const settle = (): void => {
          if (this.#running.get(key) === shared) this.#running.delete(key);
        };
        // The run may outlive this caller (others joined): forget it once it ends.
        void shared.settled.then(settle);
        answer = await shared.join(call.onDelta, signal);
      } else {
        answer = await run(call.onDelta, signal);
      }
      record('ok', usageExtra);
      return answer;
    } catch (error) {
      const failure = signal.aborted ? cancelled(toSampleFailure(error).text) : toSampleFailure(error);
      // What the source said in its own words stays here: in the record, never in what the page is told.
      record(failure.code, { ...usageExtra, ...(failure.detail ? { detail: failure.detail.slice(0, 1000) } : {}) });
      throw failure;
    }
  }
}
