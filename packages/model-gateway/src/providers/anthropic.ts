/**
 * A Claude source through the official SDK (Messages API, streamed).
 *
 * - Effort goes in `output_config.effort`; no extended-thinking budget is ever set.
 * - Tool choice is `auto`, or `none` on the last round.
 * - `stop_reason` is read before the content: `refusal` withdraws the answer, `max_tokens` marks it cut short.
 * - All of a round's tool results go back in one user message.
 * - Web search is the endpoint's own tool, the version that takes a cap over the whole turn. A turn it pauses is sent back
 *   as it is to be continued, at most {@link MAX_PAUSES} times.
 * - The SDK retries nothing (the gateway decides) and reads no credentials of its own: the key is always passed.
 */

import Anthropic, { APIConnectionError, APIError, APIUserAbortError } from '@anthropic-ai/sdk';
import { DEFAULT_MODEL_BASE_URLS, type SampleToolCall } from '@openartifactsai/protocol';
import { cancelled, errorMessageOf, failureFromStatus, SampleFailure } from '../failure.ts';
import type { ModelProvider, ProviderDescription, RoundRequest, RoundResult } from '../types.ts';
import { describeKeySource, fetchOf, hostOf, type KeySourceOptions, NO_ARGUMENTS, noRedirectFetch, streamFailure, trimBase } from './http.ts';
import { citedSources, searchesWeb, searchFailure, SearchText } from './web-search.ts';

type MessageParam = Anthropic.MessageParam;
type ContentBlockParam = Anthropic.ContentBlockParam;
type StreamParams = Anthropic.MessageStreamParams;

/** What the SDK is given in place of a key for an endpoint that takes none (it would otherwise look for one). */
const NO_KEY = 'none';

/** How often a paused turn is continued; after that, what was written is the answer, cut short. */
const MAX_PAUSES = 2;

export class AnthropicProvider implements ModelProvider {
  readonly #options: KeySourceOptions;
  readonly #base: string;
  readonly #label: string;
  readonly #client: Anthropic;

  constructor(options: KeySourceOptions) {
    this.#options = options;
    this.#base = trimBase(options.baseUrl ?? DEFAULT_MODEL_BASE_URLS.anthropic);
    this.#label = options.label ?? 'Claude';
    const official = hostOf(this.#base) === 'api.anthropic.com';
    const key = options.apiKey ?? NO_KEY;
    this.#client = new Anthropic({
      apiKey: key,
      baseURL: this.#base,
      maxRetries: 0,
      dangerouslyAllowBrowser: true,
      webhookKey: null,
      openTelemetry: false,
      logLevel: 'off',
      // Compatible endpoints commonly read the key from `x-api-key`.
      ...(official || !options.apiKey ? {} : { defaultHeaders: { 'x-api-key': options.apiKey } }),
      // Never follows a redirect (the key would go along): a redirect fails with a clear message.
      fetch: noRedirectFetch(fetchOf(options), options.label ?? 'Claude') as unknown as NonNullable<ConstructorParameters<typeof Anthropic>[0]>['fetch'],
    });
  }

  describe(): ProviderDescription {
    return { ...describeKeySource(this.#options, this.#label, this.#base), ...(searchesWeb('anthropic', this.#options) ? { webSearch: true } : {}) };
  }

  /** The request parameters of a round. */
  params(request: RoundRequest): StreamParams {
    const messages: MessageParam[] = [];
    for (const turn of request.turns) {
      if (turn.role === 'user') {
        const content: ContentBlockParam[] = [{ type: 'text', text: turn.content }];
        for (const image of turn.images ?? []) {
          content.push({ type: 'image', source: { type: 'base64', media_type: image.mediaType as 'image/png', data: image.data } });
        }
        messages.push({ role: 'user', content: content.length === 1 ? turn.content : content });
      } else if (turn.role === 'assistant') {
        if (Array.isArray(turn.native)) messages.push({ role: 'assistant', content: turn.native as ContentBlockParam[] });
        else {
          const content: ContentBlockParam[] = turn.content ? [{ type: 'text', text: turn.content }] : [];
          for (const call of turn.toolCalls ?? []) content.push({ type: 'tool_use', id: call.id, name: call.name, input: call.input });
          messages.push({ role: 'assistant', content: content.length ? content : turn.content });
        }
      } else {
        messages.push({
          role: 'user',
          content: turn.results.map((result) => ({ type: 'tool_result' as const, tool_use_id: result.id, content: result.content, ...(result.isError ? { is_error: true } : {}) })),
        });
      }
    }
    const params: StreamParams = { model: request.model, max_tokens: request.maxOutputTokens, system: request.system, messages };
    if (request.effort) params.output_config = { effort: request.effort };
    if (request.tools?.length) {
      params.tools = request.tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: (tool.inputSchema ?? NO_ARGUMENTS) as Anthropic.Tool.InputSchema }));
      params.tool_choice = request.lastRound ? { type: 'none' } : { type: 'auto' };
    } else if (request.webSearch) {
      params.tools = [{ type: 'web_search_20250305', name: 'web_search', max_uses: request.webSearch.maxSearches }];
    }
    return params;
  }

  async round(request: RoundRequest, onDelta: (text: string) => void, signal: AbortSignal): Promise<RoundResult> {
    if (signal.aborted) throw cancelled();
    if (request.webSearch) return this.#searchRound(request, onDelta, signal);
    let text = '';
    let message: Anthropic.Message;
    try {
      const stream = this.#client.messages.stream(this.params(request), { signal });
      stream.on('text', (delta) => {
        if (!delta) return;
        text += delta;
        onDelta(delta);
      });
      message = await stream.finalMessage();
    } catch (error) {
      throw this.#failure(error, signal);
    }
    const usage = { input: message.usage.input_tokens, output: message.usage.output_tokens };
    const model = message.model || request.model;
    // The stop reason first: a refused or cut answer is decided before its content is read.
    if (message.stop_reason === 'refusal') return { text: '', stop: 'refusal', model, usage };
    if (message.stop_reason === 'model_context_window_exceeded' && !text.trim()) {
      throw new SampleFailure('prompt_too_large', `${this.#label}: the conversation no longer fits the model's context.`);
    }
    const truncated = message.stop_reason === 'max_tokens' || message.stop_reason === 'model_context_window_exceeded';
    const calls: SampleToolCall[] = [];
    for (const block of message.content) {
      if (block.type === 'tool_use') calls.push({ id: block.id, name: block.name, input: isRecord(block.input) ? block.input : {} });
    }
    // A source that did not stream text events (a compatible endpoint) still hands over its text blocks.
    if (!text) for (const block of message.content) if (block.type === 'text') text += block.text;
    const stop = truncated ? 'length' : message.stop_reason === 'tool_use' && calls.length ? 'tools' : 'end';
    const result: RoundResult = { text, stop, model, usage };
    if (stop === 'tools') {
      result.toolCalls = calls;
      result.native = message.content;
    }
    return result;
  }

  /** A round that may search: the text around the searches, the pages it cites, and the turn continued when paused. */
  async #searchRound(request: RoundRequest, onDelta: (text: string) => void, signal: AbortSignal): Promise<RoundResult> {
    const params = this.params(request);
    const written = new SearchText(onDelta);
    const cited: Array<{ url: string; title: string | null }> = [];
    const usage = { input: 0, output: 0 };
    let searches = 0;
    let message: Anthropic.Message;
    for (let pauses = 0; ; pauses++) {
      try {
        const stream = this.#client.messages.stream(params, { signal });
        stream.on('streamEvent', (event) => {
          if (event.type === 'content_block_start' && event.content_block.type === 'server_tool_use') written.searched();
          else written.alive();
        });
        stream.on('text', (delta) => written.push(delta));
        message = await stream.finalMessage();
      } catch (error) {
        throw searchFailure(this.#failure(error, signal));
      }
      usage.input += message.usage.input_tokens;
      usage.output += message.usage.output_tokens;
      searches += message.usage.server_tool_use?.web_search_requests ?? 0;
      for (const block of message.content) {
        if (block.type !== 'text') continue;
        for (const citation of block.citations ?? []) if (citation.type === 'web_search_result_location') cited.push(citation);
      }
      if (message.stop_reason !== 'pause_turn' || pauses === MAX_PAUSES) break;
      params.messages = [...params.messages, { role: 'assistant', content: message.content }];
    }
    const model = message.model || request.model;
    const search = { searches, sources: citedSources(cited), answer: written.answer };
    if (message.stop_reason === 'refusal') return { text: '', stop: 'refusal', model, usage, search };
    if (message.stop_reason === 'model_context_window_exceeded' && !written.text.trim()) {
      throw new SampleFailure('prompt_too_large', `${this.#label}: the conversation no longer fits the model's context.`);
    }
    const complete = message.stop_reason === 'end_turn' || message.stop_reason === 'stop_sequence';
    return { text: written.text, stop: complete ? 'end' : 'length', model, usage, search };
  }

  #failure(error: unknown, signal: AbortSignal): SampleFailure {
    if (signal.aborted || error instanceof APIUserAbortError) return cancelled();
    if (error instanceof SampleFailure) return error;
    // The SDK wraps what its fetch threw (a redirect refused) as a connection error.
    const cause = (error as { cause?: unknown } | null)?.cause;
    if (cause instanceof SampleFailure) return cause;
    if (error instanceof APIError && typeof error.status === 'number') {
      const said = error.apiMessage ?? (error.error ? errorMessageOf(JSON.stringify(error.error)) : '');
      return failureFromStatus(error.status, said, this.#label);
    }
    if (error instanceof APIConnectionError) return new SampleFailure('upstream_error', `${this.#label} could not be reached: ${error.message}`);
    if (error instanceof APIError) return new SampleFailure('upstream_error', `${this.#label}: ${error.apiMessage ?? error.message}`);
    return streamFailure(error, signal, this.#label);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
