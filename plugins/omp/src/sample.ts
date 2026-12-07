/**
 * Pages asking OMP's model for text (`sample.create`, one round at a time). The round goes straight to the model
 * through `streamSimple` of `@oh-my-pi/pi-ai` (the copy OMP serves to an extension that imports it), with the key and
 * headers `ctx.modelRegistry` has for that model. It is not a turn of the session: it reads and writes no session
 * history, chains no server-side state, OMP runs none of its tools, and page tools come back to the daemon as
 * `toolCalls`.
 */
import type { AdapterSampleCaps, SampleOptions, SampleRound, SampleRoundResult, SampleRunContext, SampleToolCall } from '@openartifactsai/harness-kit';
import type { ModelTier } from '@openartifactsai/protocol';
import type { OmpAi, OmpAssistantMessage, OmpContext, OmpEventStream, OmpImageContent, OmpLlmContext, OmpMessage, OmpModel, OmpStreamOptions, OmpTextContent, OmpToolCall } from './omp.ts';

/** OMP's model library, as OMP serves it to an extension (its loader maps this specifier to its bundled copy). */
export const hostAi = (): Promise<OmpAi> =>
  // @ts-ignore: provided by OMP at load time; this package does not depend on it.
  import('@oh-my-pi/pi-ai') as Promise<OmpAi>;

/** The role alias OMP's settings give each tier: `smol` (fast), `default`, `slow` (thinks longest). */
export const TIER_ROLES: Readonly<Record<ModelTier, string>> = Object.freeze({ quick: '@smol', default: '@default', complex: '@slow' });

/** An error the kit answers as a refusal with this code. */
const refuse = (code: 'rate_limited' | 'unavailable' | 'session_expired' | 'prompt_too_large', message: string): Error => Object.assign(new Error(message), { code });

/** A context-window overflow, in the words providers use for it (the unambiguous patterns of pi-ai's `isContextOverflow`). */
const CONTEXT_OVERFLOW = /prompt (?:is )?too long|prompt exceeds max length|\brequest_too_large\b|input is too long for requested model|exceeds the context window|maximum context length|context window exceeded|context.?length.?exceeded|input token count.*exceeds the maximum|maximum prompt length is \d+|reduce the length of the messages|maximum allowed input length|longer than the model'?s context length|exceeds the available context size|greater than the context length|context window exceeds limit|exceeded model token limit/i;

const abortError = (): Error => Object.assign(new Error('The round was cancelled.'), { name: 'AbortError' });

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * A failed request, read for the refusals a page can act on: a context overflow (or 413), a rate limit, a sign-in or
 * key that is missing or was rejected (`session_expired`: the person signs in to OMP again); anything else is a failed
 * round.
 */
export function ompFailure(message: string, status?: number): Error {
  if (status === 413 || CONTEXT_OVERFLOW.test(message)) return refuse('prompt_too_large', message);
  if (status === 429 || /\b429\b|rate.?limit|too many requests|quota/i.test(message)) return refuse('rate_limited', message);
  if (status === 401 || status === 403 || /\b40[13]\b|unauthori[sz]ed|forbidden|api.?key|credential|not logged in|log ?in|authenticat/i.test(message)) return refuse('session_expired', message);
  return new Error(message);
}

/** Provider stop reasons that mean the model declined. */
const REFUSAL = /refus|content.?filter|safety|blocked|prohibited/i;

const takesImages = (model: OmpModel | undefined): boolean => Array.isArray(model?.input) && model.input.includes('image');

/** The model for a round: a named one OMP has with auth, else the tier's role, else the session's. */
function pickModel(ctx: OmpContext, round: SampleRound): OmpModel | undefined {
  const session = ctx.model ?? ctx.models?.current();
  if (round.model && ctx.models) {
    const named = ctx.models.resolve(round.model);
    if (named && ctx.models.list().some((m) => m.provider === named.provider && m.id === named.id)) return named;
  }
  if (round.tier === 'inherit') return session;
  return ctx.models?.resolve(TIER_ROLES[round.tier] ?? TIER_ROLES.default) ?? session;
}

/** The round's turns as OMP's messages. A tool result names its tool, so the calls before it are remembered. */
export function ompMessages(turns: SampleRound['turns'], model: OmpModel): OmpMessage[] {
  const names = new Map<string, string>();
  const at = Date.now();
  const messages: OmpMessage[] = [];
  for (const turn of turns) {
    if (turn.role === 'user') {
      const images = turn.images ?? [];
      const content: string | Array<OmpTextContent | OmpImageContent> = images.length
        ? [{ type: 'text', text: turn.content }, ...images.map((image): OmpImageContent => ({ type: 'image', data: image.data, mimeType: image.mediaType }))]
        : turn.content;
      messages.push({ role: 'user', content, timestamp: at });
    } else if (turn.role === 'assistant') {
      const calls = turn.toolCalls ?? [];
      for (const call of calls) names.set(call.id, call.name);
      messages.push({
        role: 'assistant',
        content: [
          ...(turn.content ? [{ type: 'text', text: turn.content } as OmpTextContent] : []),
          ...calls.map((call): OmpToolCall => ({ type: 'toolCall', id: call.id, name: call.name, arguments: call.input ?? {} })),
        ],
        ...(model.api ? { api: model.api } : {}),
        provider: model.provider,
        model: model.id,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
        stopReason: calls.length ? 'toolUse' : 'stop',
        timestamp: at,
      });
    } else {
      for (const result of turn.results) {
        messages.push({
          role: 'toolResult',
          toolCallId: result.id,
          toolName: names.get(result.id) ?? '',
          content: [{ type: 'text', text: result.content }],
          isError: result.isError === true,
          timestamp: at,
        });
      }
    }
  }
  return messages;
}

/** Reads the stream to its end, handing text over as it comes; a cancel stops the wait at once. */
async function drain(stream: OmpEventStream, onText: (delta: string) => void, signal: AbortSignal): Promise<{ text: string; final: OmpAssistantMessage | undefined }> {
  let text = '';
  let final: OmpAssistantMessage | undefined;
  const read = (async () => {
    for await (const event of stream) {
      if (signal.aborted) break;
      if (event.type === 'text_delta' && typeof event.delta === 'string' && event.delta) {
        text += event.delta;
        onText(event.delta);
      } else if (event.type === 'done') final = event.message as OmpAssistantMessage;
      else if (event.type === 'error') final = event.error as OmpAssistantMessage;
    }
  })();
  let onAbort = (): void => undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(abortError());
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  aborted.catch(() => undefined);
  try {
    await Promise.race([read, aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
  if (signal.aborted) throw abortError();
  final ??= await stream.result();
  return { text, final };
}

/** One round on OMP's model. */
export async function runOmpRound(ctx: OmpContext | null, ai: () => Promise<OmpAi>, round: SampleRound, { onText, signal }: SampleRunContext): Promise<SampleRoundResult> {
  if (!ctx?.modelRegistry) throw refuse('unavailable', 'This OMP session is over, or this OMP cannot call its model for an extension.');
  const model = pickModel(ctx, round);
  if (!model) throw refuse('unavailable', 'OMP has no model set up: choose one with /model.');
  if (round.turns.some((turn) => turn.role === 'user' && turn.images?.length) && !takesImages(model)) {
    throw refuse('unavailable', `${model.id} does not read images.`);
  }
  const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
  // No key, or a sign-in OMP cannot renew: the person signs in to OMP again.
  if (!auth.ok) throw refuse('session_expired', auth.error);
  let library: OmpAi;
  try {
    library = await ai();
  } catch (error) {
    throw refuse('unavailable', `This OMP does not serve its model library to extensions: ${messageOf(error)}`);
  }
  if (signal.aborted) throw abortError();

  const hasToolTurns = round.turns.some((turn) => turn.role === 'tool');
  // The last round answers: its tools stay only so the earlier calls read right, and the model may not call them.
  const tools = round.tools?.length && (!round.lastRound || hasToolTurns) ? round.tools : undefined;
  const context: OmpLlmContext = {
    ...(round.system ? { systemPrompt: [round.system] } : {}),
    messages: ompMessages(round.turns, model),
    ...(tools ? { tools: tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.inputSchema ?? { type: 'object', properties: {} } })) } : {}),
  };
  const options: OmpStreamOptions = {
    apiKey: auth.apiKey,
    ...(auth.headers ? { headers: auth.headers } : {}),
    signal,
    maxTokens: model.maxTokens && model.maxTokens > 0 ? Math.min(round.maxOutputTokens, model.maxTokens) : round.maxOutputTokens,
    statefulResponses: false,
    ...(round.effort && model.reasoning ? { reasoning: round.effort } : {}),
    ...(tools && round.lastRound ? { toolChoice: 'none' as const } : {}),
  };

  let stream: OmpEventStream;
  try {
    stream = library.streamSimple(model, context, options);
  } catch (error) {
    if (signal.aborted) throw abortError();
    throw ompFailure(messageOf(error));
  }
  const { text: streamed, final } = await drain(stream, onText, signal);
  if (!final) throw new Error(`${model.id} ended without an answer.`);
  if (final.stopReason === 'aborted') throw signal.aborted ? abortError() : new Error(final.errorMessage || `${model.id} stopped the answer.`);
  if (final.stopReason === 'error') throw ompFailure(final.errorMessage || `${model.id} failed.`, final.errorStatus);

  let text = streamed;
  if (!text) {
    // A provider that does not stream: the answer comes whole.
    text = final.content.filter((block): block is OmpTextContent => block.type === 'text').map((block) => block.text).join('');
    if (text) onText(text);
  }
  const toolCalls: SampleToolCall[] = final.content
    .filter((block): block is OmpToolCall => block.type === 'toolCall')
    .map((call) => ({ id: call.id, name: call.name, input: call.arguments && typeof call.arguments === 'object' ? call.arguments : {} }));
  const refused = typeof final.stopDetails?.type === 'string' && REFUSAL.test(final.stopDetails.type);
  const stop: SampleRoundResult['stop'] = refused ? 'refusal' : toolCalls.length ? 'tools' : final.stopReason === 'length' ? 'length' : 'end';
  const usage = final.usage;
  return {
    text: refused ? '' : text,
    stop,
    ...(stop === 'tools' ? { toolCalls } : {}),
    model: final.model || model.id,
    ...(usage && typeof usage.input === 'number' && typeof usage.output === 'number'
      ? { usage: { input: usage.input + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0), output: usage.output } }
      : {}),
  };
}

/**
 * The `sample` option of `createHarness`, or none when this OMP has no `ctx.modelRegistry` or `ctx.models`. The
 * tiers are the roles OMP's settings name as the connection opens (`default` always, answered by the session's model
 * when no `default` role is set); `inherit` is the session's model; images only when the session's model reads them.
 */
export function ompSample(context: () => OmpContext | null, ai: () => Promise<OmpAi> = hostAi): SampleOptions | undefined {
  const ctx = context();
  if (!ctx?.modelRegistry || !ctx.models) return undefined;
  const models = ctx.models;
  const tiers: ModelTier[] = (['quick', 'default', 'complex'] as const).filter((tier) => tier === 'default' || models.resolve(TIER_ROLES[tier]) !== undefined);
  const caps: AdapterSampleCaps = { tiers, inherit: true, stream: true, tools: true, ...(takesImages(ctx.model ?? models.current()) ? { images: true } : {}) };
  return { caps, run: (round, run) => runOmpRound(context(), ai, round, run) };
}
