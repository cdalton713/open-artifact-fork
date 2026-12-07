/**
 * Pages asking Pi's model for text (`sample.create`, one round at a time). The round goes straight to the model through
 * `ctx.modelRegistry.streamSimple`, with the auth Pi already has: it is not a turn of the session, so it reads and
 * writes no session history, Pi runs none of its tools, and page tools come back to the daemon as `toolCalls`.
 */
import type { AdapterSampleCaps, SampleOptions, SampleRound, SampleRoundResult, SampleRunContext, SampleToolCall } from '@openartifactsai/harness-kit';
import type { PiAssistantMessage, PiContext, PiEventStream, PiLlmContext, PiMessage, PiModel, PiStreamOptions, PiTextContent, PiImageContent, PiToolCall } from './pi.ts';

/** An error the kit answers as a refusal with this code. */
const refuse = (code: 'rate_limited' | 'unavailable' | 'session_expired' | 'prompt_too_large', message: string): Error => Object.assign(new Error(message), { code });

/** A context-window overflow, in the words providers use for it (the unambiguous patterns of pi-ai's `isContextOverflow`). */
const CONTEXT_OVERFLOW = /prompt (?:is )?too long|prompt exceeds max length|\brequest_too_large\b|input is too long for requested model|exceeds the context window|maximum context length|context window exceeded|context.?length.?exceeded|input token count.*exceeds the maximum|maximum prompt length is \d+|reduce the length of the messages|maximum allowed input length|longer than the model'?s context length|exceeds the available context size|greater than the context length|context window exceeds limit|exceeded model token limit/i;

const abortError = (): Error => Object.assign(new Error('The round was cancelled.'), { name: 'AbortError' });

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * The provider's words, read for the refusals a page can act on: a context overflow, a rate limit, a sign-in or key
 * that is missing or was rejected (`session_expired`: the person signs in to Pi again); anything else is a failed round.
 */
export function piFailure(message: string): Error {
  if (CONTEXT_OVERFLOW.test(message)) return refuse('prompt_too_large', message);
  if (/\b429\b|rate.?limit|too many requests|quota/i.test(message)) return refuse('rate_limited', message);
  if (/\b40[13]\b|unauthori[sz]ed|forbidden|api.?key|credential|not logged in|log ?in|authenticat|no auth/i.test(message)) return refuse('session_expired', message);
  return new Error(message);
}

/** Provider stop reasons that mean the model declined. */
const REFUSAL = /refus|content.?filter|safety|blocked|prohibited/i;

/** Whether the model reads images. */
const takesImages = (model: PiModel | undefined): boolean => Array.isArray(model?.input) && model.input.includes('image');

/** The model a round names, when Pi has it with auth: `provider/id`, or an id alone. */
async function namedModel(ctx: PiContext, name: string): Promise<PiModel | undefined> {
  const registry = ctx.modelRegistry;
  if (!registry) return undefined;
  const available = (await registry.getAvailable?.()) ?? [];
  const slash = name.indexOf('/');
  if (slash > 0) {
    const provider = name.slice(0, slash);
    const id = name.slice(slash + 1);
    const found = available.find((m) => m.provider === provider && m.id === id);
    if (found) return found;
  }
  return available.find((m) => m.id === name);
}

/** The round's turns as Pi's messages. A tool result names its tool, so the calls before it are remembered. */
export function piMessages(turns: SampleRound['turns'], model: PiModel): PiMessage[] {
  const names = new Map<string, string>();
  const at = Date.now();
  const messages: PiMessage[] = [];
  for (const turn of turns) {
    if (turn.role === 'user') {
      const images = turn.images ?? [];
      const content: string | Array<PiTextContent | PiImageContent> = images.length
        ? [{ type: 'text', text: turn.content }, ...images.map((image): PiImageContent => ({ type: 'image', data: image.data, mimeType: image.mediaType }))]
        : turn.content;
      messages.push({ role: 'user', content, timestamp: at });
    } else if (turn.role === 'assistant') {
      const calls = turn.toolCalls ?? [];
      for (const call of calls) names.set(call.id, call.name);
      messages.push({
        role: 'assistant',
        content: [
          ...(turn.content ? [{ type: 'text', text: turn.content } as PiTextContent] : []),
          ...calls.map((call): PiToolCall => ({ type: 'toolCall', id: call.id, name: call.name, arguments: call.input ?? {} })),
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
async function drain(stream: PiEventStream, onText: (delta: string) => void, signal: AbortSignal): Promise<{ text: string; final: PiAssistantMessage | undefined }> {
  let text = '';
  let final: PiAssistantMessage | undefined;
  const read = (async () => {
    for await (const event of stream) {
      if (signal.aborted) break;
      if (event.type === 'text_delta' && typeof event.delta === 'string' && event.delta) {
        text += event.delta;
        onText(event.delta);
      } else if (event.type === 'done') final = event.message as PiAssistantMessage;
      else if (event.type === 'error') final = event.error as PiAssistantMessage;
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

/** One round on Pi's model. */
export async function runPiRound(ctx: PiContext | null, round: SampleRound, { onText, signal }: SampleRunContext): Promise<SampleRoundResult> {
  if (!ctx?.modelRegistry) throw refuse('unavailable', 'This Pi session is over, or this Pi cannot call its model for an extension.');
  const registry = ctx.modelRegistry;
  const model = (round.model ? await namedModel(ctx, round.model) : undefined) ?? ctx.model;
  if (!model) throw refuse('unavailable', 'Pi has no model set up: choose one with /model.');
  if (round.turns.some((turn) => turn.role === 'user' && turn.images?.length) && !takesImages(model)) {
    throw refuse('unavailable', `${model.id} does not read images.`);
  }

  const hasToolTurns = round.turns.some((turn) => turn.role === 'tool');
  // The last round answers: its tools stay only so the earlier calls read right, and the model may not call them.
  const tools = round.tools?.length && (!round.lastRound || hasToolTurns) ? round.tools : undefined;
  const context: PiLlmContext = {
    ...(round.system ? { systemPrompt: round.system } : {}),
    messages: piMessages(round.turns, model),
    ...(tools ? { tools: tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.inputSchema ?? { type: 'object', properties: {} } })) } : {}),
  };
  const maxTokens = model.maxTokens && model.maxTokens > 0 ? Math.min(round.maxOutputTokens, model.maxTokens) : round.maxOutputTokens;
  const options: PiStreamOptions = {
    signal,
    maxTokens,
    disableContinuation: true,
    ...(round.effort && model.reasoning ? { reasoning: round.effort } : {}),
    ...(tools && round.lastRound ? { toolChoice: 'none' as const } : {}),
  };

  let stream: PiEventStream;
  try {
    stream = await registry.streamSimple(model, context, options);
  } catch (error) {
    if (signal.aborted) throw abortError();
    throw piFailure(messageOf(error));
  }
  const { text: streamed, final } = await drain(stream, onText, signal);
  if (!final) throw new Error(`${model.id} ended without an answer.`);
  if (final.stopReason === 'aborted') throw signal.aborted ? abortError() : new Error(final.errorMessage || `${model.id} stopped the answer.`);
  if (final.stopReason === 'error') throw piFailure(final.errorMessage || `${model.id} failed.`);

  let text = streamed;
  if (!text) {
    // A provider that does not stream: the answer comes whole.
    text = final.content.filter((block): block is PiTextContent => block.type === 'text').map((block) => block.text).join('');
    if (text) onText(text);
  }
  const toolCalls: SampleToolCall[] = final.content
    .filter((block): block is PiToolCall => block.type === 'toolCall')
    .map((call) => ({ id: call.id, name: call.name, input: call.arguments && typeof call.arguments === 'object' ? call.arguments : {} }));
  const stop: SampleRoundResult['stop'] =
    final.rawStopReason && REFUSAL.test(final.rawStopReason) ? 'refusal' : toolCalls.length ? 'tools' : final.stopReason === 'length' ? 'length' : 'end';
  const usage = final.usage;
  return {
    text: stop === 'refusal' ? '' : text,
    stop,
    ...(toolCalls.length && stop === 'tools' ? { toolCalls } : {}),
    model: final.model || model.id,
    ...(usage && typeof usage.input === 'number' && typeof usage.output === 'number'
      ? { usage: { input: usage.input + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0), output: usage.output } }
      : {}),
  };
}

/**
 * The `sample` option of `createHarness`, or none when this Pi has no `ctx.modelRegistry`. One tier (the session's
 * model, which `inherit` also names); images only when that model reads them as the connection opens.
 */
export function piSample(context: () => PiContext | null): SampleOptions | undefined {
  const ctx = context();
  if (!ctx?.modelRegistry) return undefined;
  const caps: AdapterSampleCaps = { tiers: ['default'], inherit: true, stream: true, tools: true, ...(takesImages(ctx.model) ? { images: true } : {}) };
  return { caps, run: (round, run) => runPiRound(context(), round, run) };
}
