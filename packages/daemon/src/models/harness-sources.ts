/**
 * The agent apps on this computer that can write for a page (Harness sources), one entry per app, and the model
 * source each one is. An app is reached the first of three ways it has, in this order:
 *
 * - `adapter`: its adapter is connected over the Harness API and declared `caps.sample`; each round is a
 *   `sample.create` call (`HarnessHub.sampleRound`).
 * - `mcp`: its MCP client declared `sampling` in `initialize` and keeps the daemon's stream open; each round is a
 *   `sampling/createMessage` request (`mcp-sampling.ts`).
 * - `cli`: its profile has a `generate` command (shipped or the person's own) and the program is on this computer;
 *   each round runs it (`cli/`).
 *
 * A and B need the app connected: an app seen with one earlier that is gone now is listed unavailable
 * ("<app> is not connected") unless another of its ways answers. C only needs the program (a shipped profile whose
 * program is not here is left out; the person's own is listed with why). An app that cannot answer any way is listed
 * with the reason of its first way. Lists put the artifact owner's app first, then the apps that
 * opened a view of it, then the rest (those that can answer first, then by name).
 */

import { randomBytes } from 'node:crypto';
import {
  harnessProviderRef,
  MODEL_TIERS,
  SAMPLE_EFFORTS,
  type AdapterSampleCaps,
  type GrantChoice,
  type HarnessCliChoiceView,
  type HarnessGenerateIsolation,
  type HarnessModelChoice,
  type HarnessNoteCode,
  type HarnessProfile,
  type HarnessSampleCreateParams,
  type HarnessSampleCreateResult,
  type HarnessSourceView,
  type HarnessWay,
  type ModelEffort,
  type ModelTier,
  type SampleEffort,
  type SampleModelTier,
  type SampleRoundStop,
  type SampleToolCall,
  type SampleTurn,
  type TierModels,
} from '@openartifactsai/protocol';
import { cancelled, SampleFailure, type ModelProvider, type ProviderDescription, type ResolvedSource, type RoundRequest, type RoundResult, type Turn } from '@openartifactsai/model-gateway';
import { generateOf, harnessProfile, listProfiles } from '../harness-profiles.ts';
import { chosenModels, cliSources, effortsOf, takes, type CliSource } from './cli/index.ts';
import { readModels } from './config.ts';

/** How often a source that does not stream says it is still writing, ms (the gateway's idle limit is 75 s). */
export const KEEPALIVE_MS = 20_000;

/** Who a round is for: what `sample.create` carries besides the round. */
export interface HarnessCallInfo {
  artifactId: string;
  /** The artifact's title. */
  title: string;
  /** The session that owns the artifact, for reference only. */
  session?: string;
  workspace?: string;
}

/** A connected adapter that answers `sample.create` (its `round` holds to `SAMPLE_ROUND_TIMEOUT_MS`). */
export interface AdapterSampler {
  harness: string;
  /** Its `agentName`, when it said one. */
  agentName?: string;
  caps: AdapterSampleCaps;
  round(params: HarnessSampleCreateParams, onDelta: (text: string) => void, signal: AbortSignal): Promise<HarnessSampleCreateResult>;
}

/** An MCP client that declared `sampling`. */
export interface McpSampler {
  harness: string;
  /** What the client calls itself (`clientInfo.title` or `name`). */
  clientName?: string;
  /**
   * Who answers, as a permission records it: the profile (`harness`) and the client's own `clientInfo.name`
   * (`<harness>|<name>`). Default from {@link harness} and {@link clientName}.
   */
  identity?: string;
  /** Its stream is open: it can be asked now. */
  connected: boolean;
  /** It declared `sampling.tools` (MCP 2025-11-25): page tools go to it natively. */
  tools: boolean;
  /** Sends `sampling/createMessage`; resolves with the client's result, rejects with its error (`code`, `message`). */
  request(params: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
}

/** One app as a model source. */
export interface HarnessSource {
  harness: string;
  /** Its name as the person knows it. */
  title: string;
  way: HarnessWay;
  available: boolean;
  reason?: string;
  /** The consent dialog's line: whose plan pays, and for a `read-only` command line, what it can still read. */
  note?: string;
  noteCode?: HarnessNoteCode;
  /** May be allowed for one artifact only (a `read-only` command line). */
  artifactOnly?: boolean;
  /** Who answers, as a permission records it (MCP sampling: the client's own name). */
  identity?: string;
  stream: boolean;
  /** Native tools; else the gateway emulates them in text. */
  tools: boolean;
  images: boolean;
  tiers: ModelTier[];
  inherit: boolean;
  /** For `cli`. */
  isolation?: HarnessGenerateIsolation;
  models: TierModels;
  /** For `cli`: the effort the person chose, used when the page does not say. */
  effort?: ModelEffort;
  /** The source for one call. */
  provider(call: HarnessCallInfo): ModelProvider;
}

/** {@link HarnessSources}' options: where each way's apps come from. */
export interface HarnessSourcesOptions {
  adapters(): AdapterSampler[];
  mcp?(): McpSampler[];
  /** The command-line sources (default {@link cliSources} of the profiles, `generate` read by `generateOf`). */
  cli?(): Promise<CliSource[]>;
  /** A harness's display name (default its profile's title). */
  titleOf?(harness: string): string;
  /** The person's choice for a harness's command line (default `models.json`'s `harness`, read now). */
  choiceOf?(harness: string): HarnessModelChoice | undefined;
  /** How often a source that does not stream says it is still writing, ms (default {@link KEEPALIVE_MS}; tests). */
  keepaliveMs?: number;
}

/** Where the person is asked to look for what is left of their plan, and that the app's own quota pays. */
export function planNote(title: string): string {
  return `Uses your ${title} plan.`;
}

const PREFERENCE: readonly HarnessWay[] = ['adapter', 'mcp', 'cli'];

/** The tier models of a source whose models are its tiers (an adapter, an MCP client): the round's `model` names the tier. */
function tierModels(tiers: readonly ModelTier[]): TierModels {
  const models: TierModels = { default: 'default' };
  if (tiers.includes('quick')) models.quick = 'quick';
  if (tiers.includes('complex')) models.complex = 'complex';
  return models;
}

/** The marker `inherit` resolves to for a source that can answer it. */
const INHERIT = 'inherit';

function tierOfRound(model: string): SampleModelTier {
  return model === INHERIT || (MODEL_TIERS as readonly string[]).includes(model) ? (model as SampleModelTier) : 'default';
}

/** The turns as the wire carries them (an assistant turn's `native` is the gateway's own). */
function wireTurns(turns: readonly Turn[]): SampleTurn[] {
  return turns.map((turn) => {
    if (turn.role !== 'assistant') return turn;
    const { native: _native, ...rest } = turn;
    return rest;
  });
}

/** Calls `onDelta('')` every `ms` until stopped: the round is still being written. */
function keepalive(onDelta: (text: string) => void, ms: number): () => void {
  const timer = setInterval(() => onDelta(''), ms);
  timer.unref?.();
  return () => clearInterval(timer);
}

const STOPS: readonly SampleRoundStop[] = ['end', 'length', 'tools', 'refusal'];

/** An adapter's refusal or failure as the page's failure. */
function adapterFailure(error: unknown, title: string): SampleFailure {
  const code = (error as { code?: unknown })?.code;
  const message = (error as Error)?.message || String(error);
  if (code === 'rate_limited') return new SampleFailure('rate_limited', `${title}: ${message}`);
  if (code === 'not_granted') return new SampleFailure('not_granted', `${title} does not allow this page to use its model: ${message}`);
  if (code === 'session_expired') return new SampleFailure('session_expired', `${title} could not sign in to its model: sign in to ${title} again. (${message})`);
  if (code === 'prompt_too_large') return new SampleFailure('prompt_too_large', `${title}: the prompt does not fit the model's context. (${message})`);
  if (code === 'unavailable') return new SampleFailure('upstream_error', `${title} cannot answer now: ${message}`);
  if (code === 'disconnected') return new SampleFailure('upstream_error', `${title} disconnected before it answered.`);
  if (code === 'timeout') return new SampleFailure('upstream_error', `${title} did not answer in time.`);
  if (code === 'method_not_found') return new SampleFailure('upstream_error', `${title} does not answer model rounds.`);
  return new SampleFailure('upstream_error', `${title}: ${message}`);
}

/** The source of an adapter that answers `sample.create`. */
export function adapterProvider(sampler: AdapterSampler, title: string, call: HarnessCallInfo, options: { keepaliveMs?: number } = {}): ModelProvider {
  const caps = sampler.caps;
  const tiers = caps.tiers?.length ? MODEL_TIERS.filter((tier) => tier === 'default' || caps.tiers!.includes(tier)) : [...MODEL_TIERS];
  return {
    describe: (): ProviderDescription => ({ label: title, host: '', tiers, images: caps.images === true, tools: caps.tools === true, stream: caps.stream === true, ...(caps.inherit ? { inherit: true } : {}) }),
    async round(request: RoundRequest, onDelta: (text: string) => void, signal: AbortSignal): Promise<RoundResult> {
      if (signal.aborted) throw cancelled();
      const params: HarnessSampleCreateParams = {
        id: `r_${randomBytes(9).toString('base64url')}`,
        ...(call.session ? { session: call.session } : {}),
        ...(call.workspace ? { workspace: call.workspace } : {}),
        artifactId: call.artifactId,
        artifact: call.title,
        system: request.system,
        turns: wireTurns(request.turns),
        tier: tierOfRound(request.model),
        // The adapter's `sample.create` takes the page's levels only.
        ...(request.effort && (SAMPLE_EFFORTS as readonly string[]).includes(request.effort) ? { effort: request.effort as SampleEffort } : {}),
        maxOutputTokens: request.maxOutputTokens,
        ...(request.tools?.length && caps.tools ? { tools: request.tools } : {}),
        ...(request.lastRound ? { lastRound: true } : {}),
      };
      const stop = keepalive(onDelta, options.keepaliveMs ?? KEEPALIVE_MS);
      const round = new AbortController();
      const onAbort = (): void => round.abort(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      let streamed = '';
      try {
        const result = await sampler.round(
          params,
          (text) => {
            streamed += text;
            onDelta(text);
          },
          round.signal,
        );
        if (!result || typeof result.text !== 'string' || !STOPS.includes(result.stop)) throw new SampleFailure('upstream_error', `${title} answered a round without { text, stop }.`);
        const calls: SampleToolCall[] | undefined = Array.isArray(result.toolCalls) && result.toolCalls.length ? result.toolCalls : undefined;
        return {
          text: result.text || streamed,
          stop: result.stop,
          ...(calls ? { toolCalls: calls } : {}),
          model: typeof result.model === 'string' && result.model ? result.model : title,
          ...(result.usage && typeof result.usage.input === 'number' && typeof result.usage.output === 'number' ? { usage: { input: result.usage.input, output: result.usage.output } } : {}),
        };
      } catch (error) {
        if (signal.aborted) throw cancelled(streamed || undefined);
        if (error instanceof SampleFailure) throw error;
        throw adapterFailure(error, title);
      } finally {
        stop();
        signal.removeEventListener('abort', onAbort);
      }
    },
  };
}

// ---- MCP sampling ------------------------------------------------------------------------------------------------

type McpContent = Record<string, unknown>;

/** The model preferences of a tier, as MCP's `modelPreferences` says them (hints are matched as parts of model names). */
export function modelPreferences(tier: SampleModelTier): Record<string, unknown> {
  if (tier === 'quick') return { hints: [{ name: 'haiku' }, { name: 'mini' }, { name: 'flash' }], speedPriority: 0.9, costPriority: 0.8, intelligencePriority: 0.2 };
  if (tier === 'complex') return { hints: [{ name: 'opus' }, { name: 'pro' }], speedPriority: 0.2, costPriority: 0.2, intelligencePriority: 0.9 };
  return { speedPriority: 0.5, costPriority: 0.5, intelligencePriority: 0.6 };
}

/** A round as `sampling/createMessage` params (MCP): text and images, and with `tools` the 2025-11-25 tool blocks. */
export function samplingParams(request: RoundRequest, tools: boolean): Record<string, unknown> {
  const messages: Array<{ role: 'user' | 'assistant'; content: McpContent | McpContent[] }> = [];
  for (const turn of request.turns) {
    if (turn.role === 'user') {
      const images: McpContent[] = (turn.images ?? []).map((image) => ({ type: 'image', data: image.data, mimeType: image.mediaType }));
      const text: McpContent = { type: 'text', text: turn.content };
      if (tools && images.length) messages.push({ role: 'user', content: [text, ...images] });
      else {
        if (turn.content) messages.push({ role: 'user', content: text });
        for (const image of images) messages.push({ role: 'user', content: image });
      }
    } else if (turn.role === 'assistant') {
      if (tools && turn.toolCalls?.length) {
        const blocks: McpContent[] = turn.content ? [{ type: 'text', text: turn.content }] : [];
        for (const call of turn.toolCalls) blocks.push({ type: 'tool_use', id: call.id, name: call.name, input: call.input ?? {} });
        messages.push({ role: 'assistant', content: blocks });
      } else messages.push({ role: 'assistant', content: { type: 'text', text: turn.content } });
    } else {
      messages.push({
        role: 'user',
        content: turn.results.map((result) => ({ type: 'tool_result', toolUseId: result.id, content: [{ type: 'text', text: result.content }], ...(result.isError ? { isError: true } : {}) })),
      });
    }
  }
  const tier = tierOfRound(request.model);
  return {
    messages,
    systemPrompt: request.system,
    maxTokens: request.maxOutputTokens,
    includeContext: 'none',
    modelPreferences: modelPreferences(tier),
    ...(tools && request.tools?.length
      ? {
          tools: request.tools.map((tool) => ({ name: tool.name, ...(tool.description ? { description: tool.description } : {}), inputSchema: tool.inputSchema ?? { type: 'object' } })),
          toolChoice: { mode: request.lastRound ? 'none' : 'auto' },
        }
      : {}),
  };
}

/** A `sampling/createMessage` result as a round's result. */
export function samplingResult(raw: unknown, title: string): RoundResult {
  const result = (raw && typeof raw === 'object' ? raw : {}) as { content?: unknown; model?: unknown; stopReason?: unknown; usage?: unknown; _meta?: unknown };
  const blocks = (Array.isArray(result.content) ? result.content : result.content ? [result.content] : []) as McpContent[];
  let text = '';
  const toolCalls: SampleToolCall[] = [];
  for (const block of blocks) {
    if (block?.type === 'text' && typeof block.text === 'string') text += block.text;
    else if (block?.type === 'tool_use' && typeof block.name === 'string') {
      toolCalls.push({ id: typeof block.id === 'string' && block.id ? block.id : `call_${toolCalls.length + 1}`, name: block.name, input: (block.input as Record<string, unknown>) ?? {} });
    }
  }
  const reason = typeof result.stopReason === 'string' ? result.stopReason : 'endTurn';
  const stop: SampleRoundStop = toolCalls.length && reason === 'toolUse' ? 'tools' : reason === 'maxTokens' ? 'length' : reason === 'refusal' ? 'refusal' : 'end';
  // MCP has no usage field; a client that reports one anyway (`usage` or `_meta.usage`) is taken at its word.
  const said = (result.usage ?? (result._meta as { usage?: unknown } | undefined)?.usage) as { inputTokens?: unknown; outputTokens?: unknown; input?: unknown; output?: unknown } | undefined;
  const input = Number(said?.inputTokens ?? said?.input);
  const output = Number(said?.outputTokens ?? said?.output);
  return {
    text,
    stop,
    ...(stop === 'tools' ? { toolCalls } : {}),
    model: typeof result.model === 'string' && result.model ? result.model : title,
    ...(said && Number.isFinite(input) && Number.isFinite(output) ? { usage: { input, output } } : {}),
  };
}

/** A client's error answer to `sampling/createMessage` as the page's failure. */
function mcpFailure(error: unknown, title: string): SampleFailure {
  const code = (error as { code?: unknown })?.code;
  const message = (error as Error)?.message || String(error);
  if (code === 'disconnected') return new SampleFailure('upstream_error', `${title} disconnected before it answered.`);
  if (code === -32601) return new SampleFailure('upstream_error', `${title} does not answer sampling requests.`);
  // The person said no in the app's own dialog (the MCP SDKs answer code -1, "User rejected …").
  if (code === -1 || /reject|declin|denied|not allowed|refus/i.test(message)) return new SampleFailure('not_granted', `${title} did not allow it: ${message}`);
  if (/rate.?limit|too many requests|quota/i.test(message)) return new SampleFailure('rate_limited', `${title}: ${message}`);
  return new SampleFailure('upstream_error', `${title}: ${message}`);
}

/** The source of an MCP client that answers `sampling/createMessage`. No streaming: the answer arrives whole, as one delta. */
export function mcpProvider(sampler: McpSampler, title: string, options: { keepaliveMs?: number } = {}): ModelProvider {
  return {
    describe: (): ProviderDescription => ({ label: title, host: '', tiers: [...MODEL_TIERS], images: true, tools: sampler.tools, stream: false }),
    async round(request: RoundRequest, onDelta: (text: string) => void, signal: AbortSignal): Promise<RoundResult> {
      if (signal.aborted) throw cancelled();
      const stop = keepalive(onDelta, options.keepaliveMs ?? KEEPALIVE_MS);
      try {
        const raw = await sampler.request(samplingParams(request, sampler.tools), signal);
        const result = samplingResult(raw, title);
        if (result.text) onDelta(result.text);
        return result;
      } catch (error) {
        if (signal.aborted) throw cancelled();
        if (error instanceof SampleFailure) throw error;
        throw mcpFailure(error, title);
      } finally {
        stop();
      }
    },
  };
}

/** An MCP client's identity as a permission records it: its profile and its own `clientInfo.name`. */
export function mcpIdentity(harness: string, clientName: string | undefined): string {
  return `${harness}|${clientName ?? ''}`;
}

// ---- the registry ------------------------------------------------------------------------------------------------

/** How long the command-line sources are kept between looks, ms. */
const CLI_KEEP_MS = 10_000;

export class HarnessSources {
  readonly #options: HarnessSourcesOptions;
  #cli: CliSource[] = [];
  #cliAt = 0;
  #refreshing: Promise<void> | null = null;
  /** Apps seen with a way that needs them connected (A, B), by harness: listed unavailable once gone. */
  readonly #seen = new Map<string, HarnessWay>();
  /** The way each app was reached last: the usage record of its call says it. */
  readonly lastWay = new Map<string, HarnessWay>();

  constructor(options: HarnessSourcesOptions) {
    this.#options = options;
  }

  /** Looks for the command lines again (kept {@link CLI_KEEP_MS}); `force` looks now. */
  refresh(force = false): Promise<void> {
    if (!force && Date.now() - this.#cliAt < CLI_KEEP_MS) return Promise.resolve();
    this.#refreshing ??= (async () => {
      try {
        this.#cli = await (this.#options.cli ?? defaultCli)();
      } catch {
        this.#cli = [];
      } finally {
        this.#cliAt = Date.now();
        this.#refreshing = null;
      }
    })();
    return this.#refreshing;
  }

  #choice(harness: string): HarnessModelChoice | undefined {
    if (this.#options.choiceOf) return this.#options.choiceOf(harness);
    try {
      return readModels().harness?.[harness];
    } catch {
      return undefined;
    }
  }

  /** The command line of `harness` as last looked for (one that is not on this computer included, when listed). */
  cliOf(harness: string): CliSource | undefined {
    return this.#cli.find((cli) => cli.harness === harness);
  }

  /** What Settings → Models shows of an app's command line, or undefined when it has none it can be given a model or effort. */
  #cliView(harness: string, way: HarnessWay): HarnessCliChoiceView | undefined {
    const cli = this.cliOf(harness);
    const generate = cli?.generate;
    if (!cli || !generate) return undefined;
    const model = takes(generate.args, 'model');
    const efforts = effortsOf(generate);
    if (!model && !efforts.length) return undefined;
    const defaults: HarnessCliChoiceView['defaults'] = {};
    for (const tier of MODEL_TIERS) if (cli.models[tier]) defaults[tier] = cli.models[tier];
    return {
      model,
      efforts,
      lists: model && !!generate.listModels,
      known: model ? [...(generate.knownModels ?? [])] : [],
      defaults,
      choice: this.#choice(harness) ?? {},
      applies: way === 'cli',
    };
  }

  /**
   * Why the person's choice cannot go to `harness`'s command line (`models.set`'s check), or null: it has none, takes
   * no model, or does not list that effort.
   */
  checkChoice(harness: string, choice: HarnessModelChoice): string | null {
    const generate = this.cliOf(harness)?.generate ?? generateOf(harness);
    const title = this.#title(harness);
    if (!generate) return `${title} has no command line that answers here.`;
    if (choice.models && !takes(generate.args, 'model')) return `${title}'s command line takes no model.`;
    if (choice.effort) {
      const efforts = effortsOf(generate);
      if (!efforts.length) return `${title}'s command line takes no effort.`;
      if (!efforts.includes(choice.effort)) return `effort: ${title}'s command line takes ${efforts.join(', ')}.`;
    }
    return null;
  }

  #title(harness: string, fallback?: string): string {
    const said = this.#options.titleOf?.(harness);
    if (said) return said;
    const profile = harnessProfile(harness);
    if (profile.title && profile.title !== harness) return profile.title;
    return fallback || profile.title || harness;
  }

  /** Every app that can answer some way, or could when connected: one entry each, its best way. */
  all(): HarnessSource[] {
    const byApp = new Map<string, HarnessSource[]>();
    const add = (source: HarnessSource): void => {
      const list = byApp.get(source.harness) ?? [];
      list.push(source);
      byApp.set(source.harness, list);
    };
    const keepalive = this.#options.keepaliveMs !== undefined ? { keepaliveMs: this.#options.keepaliveMs } : {};
    for (const sampler of this.#options.adapters()) {
      this.#seen.set(sampler.harness, 'adapter');
      const title = this.#title(sampler.harness, sampler.agentName);
      const caps = sampler.caps;
      const tiers = caps.tiers?.length ? MODEL_TIERS.filter((tier) => tier === 'default' || caps.tiers!.includes(tier)) : [...MODEL_TIERS];
      add({
        harness: sampler.harness,
        title,
        way: 'adapter',
        available: true,
        note: planNote(title),
        noteCode: 'plan',
        stream: caps.stream === true,
        tools: caps.tools === true,
        images: caps.images === true,
        tiers,
        inherit: caps.inherit === true,
        models: tierModels(tiers),
        provider: (call) => adapterProvider(sampler, title, call, keepalive),
      });
    }
    for (const sampler of this.#options.mcp?.() ?? []) {
      if (!sampler.connected) continue;
      this.#seen.set(sampler.harness, this.#seen.get(sampler.harness) === 'adapter' ? 'adapter' : 'mcp');
      const title = this.#title(sampler.harness, sampler.clientName);
      add({
        harness: sampler.harness,
        title,
        way: 'mcp',
        available: true,
        note: planNote(title),
        noteCode: 'plan',
        identity: sampler.identity ?? mcpIdentity(sampler.harness, sampler.clientName),
        stream: false,
        tools: sampler.tools,
        images: true,
        tiers: [...MODEL_TIERS],
        inherit: false,
        models: tierModels(MODEL_TIERS),
        provider: () => mcpProvider(sampler, title, keepalive),
      });
    }
    for (const cli of this.#cli) {
      const choice = this.#choice(cli.harness);
      const models = chosenModels(cli.models, choice);
      const effort = choice?.effort && (!cli.generate || effortsOf(cli.generate).includes(choice.effort)) ? choice.effort : undefined;
      add({
        harness: cli.harness,
        title: this.#title(cli.harness, cli.title),
        way: 'cli',
        available: cli.available,
        ...(cli.reason ? { reason: cli.reason } : {}),
        ...(cli.note ? { note: cli.note } : {}),
        ...(cli.noteCode ? { noteCode: cli.noteCode } : {}),
        ...(cli.isolation === 'read-only' ? { artifactOnly: true } : {}),
        stream: cli.provider().describe().stream,
        tools: false,
        images: cli.provider().describe().images,
        tiers: MODEL_TIERS.filter((tier) => tier === 'default' || !!models[tier]),
        inherit: false,
        isolation: cli.isolation,
        models,
        ...(effort ? { effort } : {}),
        provider: () => cli.provider(choice ? models : undefined),
      });
    }
    // Apps that answered A or B earlier and are gone, with nothing else that answers.
    for (const [harness, way] of this.#seen) {
      if (byApp.get(harness)?.some((s) => s.available)) continue;
      const title = this.#title(harness);
      add({
        harness,
        title,
        way,
        available: false,
        reason: `${title} is not connected.`,
        stream: false,
        tools: false,
        images: false,
        tiers: ['default'],
        inherit: false,
        models: { default: 'default' },
        provider: () => {
          throw new SampleFailure('upstream_error', `${title} is not connected.`);
        },
      });
    }
    const out: HarnessSource[] = [];
    for (const list of byApp.values()) {
      const ranked = list.slice().sort((a, b) => PREFERENCE.indexOf(a.way) - PREFERENCE.indexOf(b.way));
      // The first way that answers; when none does, a "not connected" says more than a missing program.
      out.push(ranked.find((s) => s.available) ?? ranked.find((s) => s.reason?.endsWith('is not connected.')) ?? ranked[0]!);
    }
    return out;
  }

  /** {@link all}, the owner's app first, then the apps that opened the view, then the rest. */
  list(order: { owner?: string | null; openers?: readonly string[] } = {}): HarnessSource[] {
    const rank = (source: HarnessSource): number => {
      if (order.owner && source.harness === order.owner) return 0;
      const opened = order.openers?.indexOf(source.harness) ?? -1;
      if (opened >= 0) return 1 + opened / 1000;
      return source.available ? 2 : 3;
    };
    return this.all().sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title));
  }

  /** The consent dialog's rows. */
  choices(order: { owner?: string | null; openers?: readonly string[] } = {}): GrantChoice[] {
    return this.list(order).map((source) => ({
      provider: harnessProviderRef(source.harness),
      kind: 'harness',
      label: source.title,
      available: source.available,
      ...(source.reason ? { reason: source.reason } : {}),
      ...(source.note ? { note: source.note } : {}),
      ...(source.noteCode ? { noteCode: source.noteCode } : {}),
      ...(source.artifactOnly ? { artifactOnly: true } : {}),
      way: source.way,
    }));
  }

  /** `models.list`'s `harnesses`. */
  views(): HarnessSourceView[] {
    return this.list().map((source) => ({
      provider: harnessProviderRef(source.harness),
      title: source.title,
      available: source.available,
      ...(source.reason ? { reason: source.reason } : {}),
      ...(source.note ? { note: source.note } : {}),
      ...(source.noteCode ? { noteCode: source.noteCode } : {}),
      ...(source.artifactOnly ? { artifactOnly: true } : {}),
      way: source.way,
      stream: source.stream,
      tools: source.tools,
      images: source.images,
      tiers: source.tiers,
      ...((cli) => (cli ? { cli } : {}))(this.#cliView(source.harness, source.way)),
    }));
  }

  /** The source of `harness` for one call, or null when the app cannot answer now. */
  resolve(harness: string, call: HarnessCallInfo): ResolvedSource | null {
    const source = this.all().find((s) => s.harness === harness);
    if (!source?.available) return null;
    this.lastWay.set(harness, source.way);
    return {
      ref: harnessProviderRef(harness),
      provider: source.provider(call),
      models: source.models,
      ...(source.inherit ? { inheritModel: INHERIT } : {}),
      ...(source.artifactOnly ? { artifactOnly: true } : {}),
      ...(source.identity ? { identity: source.identity } : {}),
      ...(source.effort ? { effort: source.effort } : {}),
    };
  }

  /** The entry of one app, as {@link all} has it. */
  get(harness: string): HarnessSource | undefined {
    return this.all().find((s) => s.harness === harness);
  }
}

/** The profiles with a `generate` as the daemon trusts it ({@link generateOf}: never one an adapter reported). */
export function trustedProfiles(): HarnessProfile[] {
  return listProfiles().flatMap((listing) => {
    const generate = generateOf(listing.name);
    if (!generate) return [];
    return [{ ...harnessProfile(listing.name), generate }];
  });
}

/**
 * The profiles' command lines. A shipped profile whose program is not on this computer is left out (the person does
 * not use that app here); the person's own profile is listed with why it cannot answer.
 */
async function defaultCli(): Promise<CliSource[]> {
  const shipped = new Set(listProfiles().filter((p) => p.source === 'shipped').map((p) => p.name));
  return (await cliSources(trustedProfiles())).filter((source) => source.available || !shipped.has(source.harness));
}
