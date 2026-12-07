/**
 * A Gemini source: `models/{model}:streamGenerateContent?alt=sse` over plain `fetch`.
 *
 * A round's raw model parts are replayed on the next round as they came (thought signatures included); thought parts
 * never stream to the page. A 400 that names the thinking settings is retried once without them.
 */

import { DEFAULT_MODEL_BASE_URLS, type SampleToolCall } from '@openartifactsai/protocol';
import { SampleFailure } from '../failure.ts';
import { readSse } from '../sse.ts';
import { toolNameOf } from '../turns.ts';
import type { ModelProvider, ProviderDescription, RoundRequest, RoundResult } from '../types.ts';
import { describeKeySource, fetchOf, type KeySourceOptions, postJson, streamFailure, trimBase } from './http.ts';

interface Part {
  text?: string;
  thought?: boolean;
  functionCall?: { id?: string; name?: string; args?: Record<string, unknown> };
  [key: string]: unknown;
}

interface StreamChunk {
  candidates?: Array<{ content?: { parts?: Part[] }; finishReason?: string }>;
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  modelVersion?: string;
  error?: { message?: string };
}

/** Finish reasons that mean the model (or its filter) declined. */
const DECLINED = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY', 'LANGUAGE']);

let callSerial = 0;

export class GeminiProvider implements ModelProvider {
  readonly #options: KeySourceOptions;
  readonly #base: string;
  readonly #label: string;

  constructor(options: KeySourceOptions) {
    this.#options = options;
    this.#base = trimBase(options.baseUrl ?? DEFAULT_MODEL_BASE_URLS.gemini);
    this.#label = options.label ?? 'Gemini';
  }

  describe(): ProviderDescription {
    return describeKeySource(this.#options, this.#label, this.#base);
  }

  /** The request body of a round. */
  body(request: RoundRequest): Record<string, unknown> {
    const contents: unknown[] = [];
    for (const turn of request.turns) {
      if (turn.role === 'user') {
        const parts: unknown[] = [{ text: turn.content }];
        for (const image of turn.images ?? []) parts.push({ inlineData: { mimeType: image.mediaType, data: image.data } });
        contents.push({ role: 'user', parts });
      } else if (turn.role === 'assistant') {
        if (Array.isArray(turn.native)) contents.push({ role: 'model', parts: turn.native });
        else {
          const parts: unknown[] = turn.content ? [{ text: turn.content }] : [];
          for (const call of turn.toolCalls ?? []) parts.push({ functionCall: { name: call.name, args: call.input } });
          contents.push({ role: 'model', parts });
        }
      } else {
        contents.push({
          role: 'user',
          parts: turn.results.map((result) => ({
            functionResponse: { name: toolNameOf(request.turns, result.id), response: result.isError ? { error: result.content } : { content: result.content } },
          })),
        });
      }
    }
    const generationConfig: Record<string, unknown> = { maxOutputTokens: request.maxOutputTokens };
    if (request.effort) generationConfig.thinkingConfig = { thinkingLevel: request.effort };
    const body: Record<string, unknown> = { systemInstruction: { parts: [{ text: request.system }] }, contents, generationConfig };
    if (request.tools?.length) {
      body.tools = [
        {
          functionDeclarations: request.tools.map((tool) => ({ name: tool.name, description: tool.description, ...(tool.inputSchema ? { parameters: tool.inputSchema } : {}) })),
        },
      ];
      body.toolConfig = { functionCallingConfig: { mode: request.lastRound ? 'NONE' : 'AUTO' } };
    }
    return body;
  }

  async round(request: RoundRequest, onDelta: (text: string) => void, signal: AbortSignal): Promise<RoundResult> {
    const body = this.body(request);
    const headers: Record<string, string> = { accept: 'text/event-stream' };
    if (this.#options.apiKey) headers['x-goog-api-key'] = this.#options.apiKey;
    const url = `${this.#base}/v1beta/models/${encodeURIComponent(request.model)}:streamGenerateContent?alt=sse`;
    const doFetch = fetchOf(this.#options);
    let response: Response;
    try {
      response = await postJson(doFetch, url, headers, body, signal, this.#label);
    } catch (error) {
      const config = body.generationConfig as Record<string, unknown>;
      if (!(error instanceof SampleFailure && error.status === 400 && config.thinkingConfig && /thinking/i.test(error.message))) throw error;
      delete config.thinkingConfig;
      response = await postJson(doFetch, url, headers, body, signal, this.#label);
    }
    return this.#read(response, request, onDelta, signal);
  }

  async #read(response: Response, request: RoundRequest, onDelta: (text: string) => void, signal: AbortSignal): Promise<RoundResult> {
    if (!response.body) throw new SampleFailure('upstream_error', `${this.#label} sent no answer.`);
    let text = '';
    let finish: string | null = null;
    let blocked = false;
    let model = request.model;
    let usage: RoundResult['usage'];
    const parts: Part[] = [];
    const calls: SampleToolCall[] = [];
    try {
      for await (const message of readSse(response.body)) {
        let chunk: StreamChunk;
        try {
          chunk = JSON.parse(message.data) as StreamChunk;
        } catch {
          continue;
        }
        if (chunk.error) throw new SampleFailure('upstream_error', `${this.#label}: ${chunk.error.message ?? 'an error'}`);
        if (chunk.modelVersion) model = chunk.modelVersion;
        if (chunk.promptFeedback?.blockReason) blocked = true;
        if (chunk.usageMetadata && typeof chunk.usageMetadata.promptTokenCount === 'number') {
          usage = { input: chunk.usageMetadata.promptTokenCount, output: (chunk.usageMetadata.candidatesTokenCount ?? 0) + (chunk.usageMetadata.thoughtsTokenCount ?? 0) };
        }
        const candidate = chunk.candidates?.[0];
        for (const part of candidate?.content?.parts ?? []) {
          parts.push(part);
          if (part.functionCall?.name) {
            calls.push({ id: part.functionCall.id ?? `call_${++callSerial}`, name: part.functionCall.name, input: part.functionCall.args ?? {} });
          } else if (typeof part.text === 'string' && part.text && !part.thought) {
            text += part.text;
            onDelta(part.text);
          }
        }
        if (candidate?.finishReason) finish = candidate.finishReason;
      }
    } catch (error) {
      throw streamFailure(error, signal, this.#label);
    }
    if (signal.aborted) throw streamFailure(null, signal, this.#label);
    if (blocked || (finish && DECLINED.has(finish))) return { text: '', stop: 'refusal', model, ...(usage ? { usage } : {}) };
    if (!finish) throw new SampleFailure('upstream_error', `${this.#label}: the answer broke off before it ended.`);
    if (finish === 'MALFORMED_FUNCTION_CALL') throw new SampleFailure('upstream_error', `${this.#label}: the model made a malformed tool call.`);
    const stop = finish === 'MAX_TOKENS' ? 'length' : calls.length ? 'tools' : 'end';
    const result: RoundResult = { text, stop, model };
    if (usage) result.usage = usage;
    if (stop === 'tools') {
      result.toolCalls = calls;
      result.native = parts;
    }
    return result;
  }
}
