/**
 * An OpenAI-compatible source: Chat Completions with server-sent events, over plain `fetch` (OpenAI itself, and the
 * many local and hosted servers that speak the same protocol).
 *
 * Compatible servers differ in what they accept: a 400 that names `max_completion_tokens` is retried once with
 * `max_tokens`, one that names `reasoning_effort` or `stream_options` once without it.
 *
 * A round that searches the web, which only OpenAI itself offers here, goes through its Responses API instead
 * (openai-responses.ts), sent once and never again: a search may have been paid for.
 */

import { DEFAULT_MODEL_BASE_URLS, type SampleToolCall } from '@openartifactsai/protocol';
import { SampleFailure } from '../failure.ts';
import { readSse } from '../sse.ts';
import { dataUrl } from '../turns.ts';
import type { ModelProvider, ProviderDescription, RoundRequest, RoundResult } from '../types.ts';
import { describeKeySource, fetchOf, type KeySourceOptions, NO_ARGUMENTS, parseArguments, postJson, streamFailure, trimBase } from './http.ts';
import { readResponses, responsesBody } from './openai-responses.ts';
import { searchesWeb, searchFailure } from './web-search.ts';

/** The assistant message of a round, replayed as is on the next one. */
interface AssistantMessage {
  role: 'assistant';
  content: string | null;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
}

interface StreamChunk {
  model?: string;
  error?: { message?: string } | string;
  choices?: Array<{
    delta?: {
      content?: string | null;
      refusal?: string | null;
      tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
}

/** Request fields a compatible server may refuse, and what to send instead. */
const QUIRKS: Array<{ field: string; fix(body: Record<string, unknown>): void }> = [
  {
    field: 'max_completion_tokens',
    fix: (body) => {
      body.max_tokens = body.max_completion_tokens;
      delete body.max_completion_tokens;
    },
  },
  { field: 'reasoning_effort', fix: (body) => delete body.reasoning_effort },
  { field: 'stream_options', fix: (body) => delete body.stream_options },
];

export class OpenAIProvider implements ModelProvider {
  readonly #options: KeySourceOptions;
  readonly #base: string;
  readonly #label: string;

  constructor(options: KeySourceOptions) {
    this.#options = options;
    this.#base = trimBase(options.baseUrl ?? DEFAULT_MODEL_BASE_URLS.openai);
    this.#label = options.label ?? 'OpenAI';
  }

  describe(): ProviderDescription {
    return { ...describeKeySource(this.#options, this.#label, this.#base), ...(searchesWeb('openai', this.#options) ? { webSearch: true } : {}) };
  }

  /** The request body of a round. */
  body(request: RoundRequest): Record<string, unknown> {
    const messages: unknown[] = [{ role: 'system', content: request.system }];
    for (const turn of request.turns) {
      if (turn.role === 'user') {
        messages.push(
          turn.images?.length
            ? { role: 'user', content: [{ type: 'text', text: turn.content }, ...turn.images.map((image) => ({ type: 'image_url', image_url: { url: dataUrl(image) } }))] }
            : { role: 'user', content: turn.content },
        );
      } else if (turn.role === 'assistant') {
        messages.push(turn.native ?? assistantMessage(turn.content, turn.toolCalls ?? []));
      } else {
        for (const result of turn.results) messages.push({ role: 'tool', tool_call_id: result.id, content: result.content });
      }
    }
    const body: Record<string, unknown> = {
      model: request.model,
      messages,
      stream: true,
      stream_options: { include_usage: true },
      max_completion_tokens: request.maxOutputTokens,
    };
    if (request.effort) body.reasoning_effort = request.effort;
    if (request.tools?.length) {
      body.tools = request.tools.map((tool) => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.inputSchema ?? NO_ARGUMENTS } }));
      body.tool_choice = request.lastRound ? 'none' : 'auto';
    }
    return body;
  }

  async round(request: RoundRequest, onDelta: (text: string) => void, signal: AbortSignal): Promise<RoundResult> {
    const headers: Record<string, string> = { accept: 'text/event-stream' };
    if (this.#options.apiKey) headers.authorization = `Bearer ${this.#options.apiKey}`;
    const doFetch = fetchOf(this.#options);
    if (request.webSearch) {
      const asked = postJson(doFetch, `${this.#base}/responses`, headers, responsesBody(request, request.webSearch.maxSearches), signal, this.#label);
      const answer = await asked.catch((error: unknown) => {
        throw error instanceof SampleFailure ? searchFailure(error) : error;
      });
      if (!answer.body) throw new SampleFailure('upstream_error', `${this.#label} sent no answer.`);
      return readResponses(answer.body, request, this.#label, onDelta, signal);
    }
    const body = this.body(request);
    const url = `${this.#base}/chat/completions`;
    const fixed = new Set<string>();
    let response: Response;
    for (;;) {
      try {
        response = await postJson(doFetch, url, headers, body, signal, this.#label);
        break;
      } catch (error) {
        const quirk = error instanceof SampleFailure && error.status === 400 ? QUIRKS.find((q) => q.field in body && !fixed.has(q.field) && error.message.includes(q.field)) : undefined;
        if (!quirk) throw error;
        fixed.add(quirk.field);
        quirk.fix(body);
      }
    }
    return this.#read(response, request, onDelta, signal);
  }

  async #read(response: Response, request: RoundRequest, onDelta: (text: string) => void, signal: AbortSignal): Promise<RoundResult> {
    if (!response.body) throw new SampleFailure('upstream_error', `${this.#label} sent no answer.`);
    let text = '';
    let refusal = false;
    let finish: string | null = null;
    let model = request.model;
    let usage: RoundResult['usage'];
    const calls = new Map<number, { id: string; name: string; arguments: string }>();
    try {
      for await (const message of readSse(response.body)) {
        if (message.data === '[DONE]') break;
        let chunk: StreamChunk;
        try {
          chunk = JSON.parse(message.data) as StreamChunk;
        } catch {
          continue;
        }
        if (chunk.error) {
          const said = typeof chunk.error === 'string' ? chunk.error : (chunk.error.message ?? 'an error');
          throw new SampleFailure('upstream_error', `${this.#label}: ${said}`);
        }
        if (chunk.model) model = chunk.model;
        if (chunk.usage && typeof chunk.usage.prompt_tokens === 'number') usage = { input: chunk.usage.prompt_tokens, output: chunk.usage.completion_tokens ?? 0 };
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        const delta = choice.delta;
        if (delta?.refusal) refusal = true;
        if (delta?.content) {
          text += delta.content;
          onDelta(delta.content);
        }
        for (const part of delta?.tool_calls ?? []) {
          const index = part.index ?? calls.size;
          const call = calls.get(index) ?? { id: '', name: '', arguments: '' };
          if (part.id) call.id = part.id;
          if (part.function?.name) call.name += part.function.name;
          if (part.function?.arguments) call.arguments += part.function.arguments;
          calls.set(index, call);
        }
        if (choice.finish_reason) finish = choice.finish_reason;
      }
    } catch (error) {
      throw streamFailure(error, signal, this.#label);
    }
    if (signal.aborted) throw streamFailure(null, signal, this.#label);
    if (!finish && !refusal) throw new SampleFailure('upstream_error', `${this.#label}: the answer broke off before it ended.`);
    const toolCalls: SampleToolCall[] = [...calls.entries()]
      .sort(([a], [b]) => a - b)
      .map(([index, call]) => ({ id: call.id || `call_${index}`, name: call.name, input: parseArguments(call.arguments) }));
    const stop = refusal || finish === 'content_filter' ? 'refusal' : finish === 'length' ? 'length' : toolCalls.length ? 'tools' : 'end';
    const result: RoundResult = { text, stop, model };
    if (usage) result.usage = usage;
    if (stop === 'tools') {
      result.toolCalls = toolCalls;
      result.native = assistantMessage(text, toolCalls);
    }
    return result;
  }
}

function assistantMessage(content: string, calls: SampleToolCall[]): AssistantMessage {
  const message: AssistantMessage = { role: 'assistant', content: content || null };
  if (calls.length) message.tool_calls = calls.map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.input) } }));
  return message;
}
