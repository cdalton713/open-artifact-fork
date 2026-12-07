/**
 * Pages asking DSH's model for text (`sample.create`, one round at a time). The round is one request of DSH's model
 * runtime (`ctx.get('llm')`: `prepareCall`, then the prepared call's `stream`), with the auth DSH's settings hold. It
 * is an auxiliary request (`purpose: 'open-artifacts-sample'`, no session id): no session reads or records it, DSH runs
 * none of its tools, and page tools come back to the daemon as `toolCalls`.
 *
 * The model is the default one DSH's settings name for new sessions (`agentDefaultModel`), or with `inherit` the one
 * the artifact's session uses. Images are not offered: DSH's model requests take images only as attachments its
 * attachment service holds.
 */
import { randomUUID } from 'node:crypto';
import type { AdapterSampleCaps, SampleOptions, SampleRound, SampleRoundResult, SampleRunContext, SampleToolCall } from '@openartifactsai/harness-kit';
import { service, type DshAgentDefaultModel, type DshAgents, type DshContext, type DshLlm, type DshLlmBlock, type DshLlmFailure, type DshLlmMessage, type DshModelSelection, type DshPreparedLlmCall } from './dsh.ts';

/** What DSH's model requests from pages are marked as. */
export const SAMPLE_PURPOSE = 'open-artifacts-sample';

/** What `hello` declares: DSH's default model (and the session's for `inherit`), streamed, with native tools. */
export const DSH_SAMPLE_CAPS: Readonly<AdapterSampleCaps> = Object.freeze({ tiers: ['default' as const], inherit: true, stream: true, tools: true });

const RATE_LIMITED = new Set(['RATE_LIMIT', 'QUOTA', 'ACCOUNT_QUOTA']);
/** A key or sign-in that is missing or was rejected: the person signs in to DSH again (`session_expired`). */
const SIGNED_OUT = new Set(['AUTH', 'MISSING_CREDENTIAL', 'INVALID_CREDENTIAL', 'ACCOUNT_SIGN_IN_REQUIRED', 'ACCOUNT_TOKEN_INVALID']);
/** The code DSH's model adapters give every recognised context-limit failure. */
const TOO_LARGE = new Set(['CONTEXT_WINDOW_EXCEEDED']);
const UNAVAILABLE = new Set(['NO_ADAPTER', 'UNKNOWN_MODEL']);
/** A named model DSH does not have: the round answers with the tier's model instead. */
const NO_SUCH_MODEL = new Set(['NO_ADAPTER', 'UNKNOWN_MODEL']);

const refuse = (code: 'rate_limited' | 'unavailable' | 'session_expired' | 'prompt_too_large', message: string): Error => Object.assign(new Error(message), { code });

const abortError = (): Error => Object.assign(new Error('The round was cancelled.'), { name: 'AbortError' });

const codeOf = (error: unknown): string | undefined => {
  const code = (error as { code?: unknown; failure?: { code?: unknown } } | null)?.failure?.code ?? (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
};

/** A DSH failure, as the refusal a page can act on, or a failed round. */
export function dshFailure(failure: Partial<DshLlmFailure> & { message?: string }): Error {
  const message = failure.message || failure.code || 'The model request failed.';
  if (failure.code && TOO_LARGE.has(failure.code)) return refuse('prompt_too_large', message);
  if ((failure.code && RATE_LIMITED.has(failure.code)) || failure.status === 429) return refuse('rate_limited', message);
  if ((failure.code && SIGNED_OUT.has(failure.code)) || failure.status === 401 || failure.status === 403) return refuse('session_expired', message);
  if (failure.code && UNAVAILABLE.has(failure.code)) return refuse('unavailable', message);
  return new Error(message);
}

/** The round's turns as one request's messages: user turns as request-only inputs, the rest in DSH's durable shape. */
export function dshMessages(turns: SampleRound['turns'], route: DshModelSelection): DshLlmMessage[] {
  const messages: DshLlmMessage[] = [];
  for (const turn of turns) {
    if (turn.role === 'user') messages.push({ role: 'user', content: [{ type: 'text', text: turn.content }] });
    else if (turn.role === 'assistant') {
      messages.push({
        role: 'assistant',
        id: randomUUID(),
        content: [
          ...(turn.content ? [{ type: 'text', text: turn.content } as DshLlmBlock] : []),
          ...(turn.toolCalls ?? []).map((call): DshLlmBlock => ({ type: 'tool-call', id: call.id, name: call.name, arguments: JSON.stringify(call.input ?? {}) })),
        ],
        source: { kind: 'model', provider: route.provider, model: route.model },
      });
    } else {
      for (const result of turn.results) {
        messages.push({
          role: 'tool',
          id: randomUUID(),
          content: [{ type: 'text', text: result.content }],
          source: { kind: 'tool', callId: result.id },
          toolCallId: result.id,
          isError: result.isError === true,
        });
      }
    }
  }
  return messages;
}

/** A tool call's raw arguments, read as the one object the page's tool takes. */
const inputOf = (raw: unknown): Record<string, unknown> => {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** The model the round's tier names: the session's for `inherit`, else DSH's default (then the session's). */
function tierModel(ctx: DshContext, round: SampleRound): DshModelSelection | undefined {
  const session = round.session ? service<DshAgents>(ctx, 'agents')?.get?.(round.session)?.model?.current?.() : undefined;
  const fallback = service<DshAgentDefaultModel>(ctx, 'agentDefaultModel')?.currentSelection?.();
  return round.tier === 'inherit' ? (session ?? fallback) : (fallback ?? session);
}

/** A model the round names as `provider/model`. */
function namedModel(name: string | undefined): DshModelSelection | undefined {
  const slash = name ? name.indexOf('/') : -1;
  return name && slash > 0 && slash < name.length - 1 ? { provider: name.slice(0, slash), model: name.slice(slash + 1) } : undefined;
}

/** Binds a call to `route`, choosing the round's effort when the model offers it. */
function prepare(llm: DshLlm, route: DshModelSelection, round: SampleRound, signal: AbortSignal): Promise<DshPreparedLlmCall> {
  return llm.prepareCall(
    { provider: route.provider, model: route.model, maxTokens: round.maxOutputTokens, ...(route.reasoningEffort ? { reasoningEffort: route.reasoningEffort } : {}) },
    signal,
    (controls, model) => (round.effort && model.reasoning?.efforts.some((effort) => effort.id === round.effort) ? { ...controls, reasoningEffort: round.effort } : controls),
  );
}

/** One round on DSH's model. */
export async function runDshRound(ctx: DshContext, round: SampleRound, { onText, signal }: SampleRunContext): Promise<SampleRoundResult> {
  const llm = service<DshLlm>(ctx, 'llm');
  if (typeof llm?.prepareCall !== 'function') throw refuse('unavailable', 'This DSH has no model runtime a plugin can call.');
  if (round.turns.some((turn) => turn.role === 'user' && turn.images?.length)) throw refuse('unavailable', 'DSH does not take images from a page.');

  let route = namedModel(round.model);
  let call: DshPreparedLlmCall | undefined;
  if (route) {
    try {
      call = await prepare(llm, route, round, signal);
    } catch (error) {
      if (signal.aborted) throw abortError();
      if (!NO_SUCH_MODEL.has(codeOf(error) ?? '')) throw dshFailure({ code: codeOf(error), message: (error as Error)?.message });
      route = undefined;
    }
  }
  if (!call) {
    route = tierModel(ctx, round);
    if (!route) throw refuse('unavailable', 'DSH has no model set up: choose a default model in its settings.');
    try {
      call = await prepare(llm, route, round, signal);
    } catch (error) {
      if (signal.aborted) throw abortError();
      throw dshFailure({ code: codeOf(error), message: (error as Error)?.message });
    }
  }
  const model = route!;

  const hasToolTurns = round.turns.some((turn) => turn.role === 'tool');
  // DSH has no tool choice: the last round keeps its tools only when the earlier calls need them to read right.
  const tools = round.tools?.length && (!round.lastRound || hasToolTurns) ? round.tools : undefined;
  const options = {
    ...call.config,
    messages: dshMessages(round.turns, model),
    ...(round.system ? { system: round.system } : {}),
    ...(tools ? { tools: tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: (tool.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown> })) } : {}),
    signal,
    purpose: SAMPLE_PURPOSE,
  };

  let text = '';
  const toolCalls: SampleToolCall[] = [];
  let usage: SampleRoundResult['usage'];
  let finish: { kind: string; failure?: DshLlmFailure } | undefined;
  try {
    for await (const chunk of call.stream(options)) {
      if (signal.aborted) break;
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string' && chunk.text) {
        text += chunk.text;
        onText(chunk.text);
      } else if (chunk.type === 'block-end') {
        const block = chunk.block as DshLlmBlock;
        if (block?.type === 'tool-call' && typeof block.id === 'string' && typeof block.name === 'string') toolCalls.push({ id: block.id, name: block.name, input: inputOf(block.arguments) });
      } else if (chunk.type === 'usage') {
        const u = chunk.usage as { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number };
        // DSH counts cached input apart from `inputTokens`: the billed input is the three together.
        if (typeof u?.inputTokens === 'number' && typeof u.outputTokens === 'number') usage = { input: u.inputTokens + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0), output: u.outputTokens };
      } else if (chunk.type === 'finish') finish = chunk.reason as typeof finish;
    }
  } catch (error) {
    if (signal.aborted) throw abortError();
    throw dshFailure({ code: codeOf(error), message: (error as Error)?.message });
  }
  if (signal.aborted || finish?.kind === 'aborted') throw signal.aborted ? abortError() : new Error(finish?.failure?.message || 'The model request was stopped.');
  if (finish?.kind === 'error') {
    if (finish.failure?.code === 'CONTENT_REFUSED') return { text: '', stop: 'refusal', model: model.model, ...(usage ? { usage } : {}) };
    throw dshFailure(finish.failure ?? {});
  }
  if (!finish) throw new Error(`${model.model} ended without an answer.`);
  const stop: SampleRoundResult['stop'] = toolCalls.length ? 'tools' : finish.kind === 'max-tokens' ? 'length' : 'end';
  return { text, stop, ...(stop === 'tools' ? { toolCalls } : {}), model: model.model, ...(usage ? { usage } : {}) };
}

/** The `sample` option of `createHarness`, or none when this DSH has no model runtime (`llm`) as the connection opens. */
export function dshSample(ctx: DshContext): SampleOptions | undefined {
  if (typeof service<DshLlm>(ctx, 'llm')?.prepareCall !== 'function') return undefined;
  return { caps: { ...DSH_SAMPLE_CAPS, tiers: [...DSH_SAMPLE_CAPS.tiers!] }, run: (round, run) => runDshRound(ctx, round, run) };
}
