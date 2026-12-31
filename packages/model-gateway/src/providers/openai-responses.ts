/**
 * A round that searches the web on OpenAI's own endpoint: the Responses API, since Chat Completions searches only with
 * models made for it. Everything else goes through Chat Completions (openai.ts).
 *
 * - `max_tool_calls` caps what the search tool does in the round: its searches, and the pages it opens for them.
 * - `store: false`: OpenAI keeps no copy of the prompt or the answer, which this API does unless told otherwise.
 */

import { SampleFailure } from '../failure.ts';
import { readSse } from '../sse.ts';
import { dataUrl } from '../turns.ts';
import type { RoundRequest, RoundResult } from '../types.ts';
import { streamFailure } from './http.ts';
import { citedSources, SearchText } from './web-search.ts';

interface Citation {
  type?: string;
  url?: string;
  title?: string;
}

/** An item of the answer: a message, or something the search tool did. */
interface OutputItem {
  type?: string;
  status?: string;
  action?: { type?: string };
  content?: Array<{ type?: string; text?: string; annotations?: Citation[] }>;
}

interface ResponseEvent {
  type?: string;
  delta?: string;
  item?: OutputItem;
  message?: string;
  response?: {
    model?: string;
    output?: OutputItem[];
    usage?: { input_tokens?: number; output_tokens?: number } | null;
    incomplete_details?: { reason?: string } | null;
    error?: { code?: string; message?: string } | null;
  };
}

type InputPart = { type: 'input_text'; text: string } | { type: 'input_image'; image_url: string; detail: 'auto' };

interface InputMessage {
  role: 'user' | 'assistant';
  content: string | InputPart[];
}

/** The request body of a round that may search. */
export function responsesBody(request: RoundRequest, maxSearches: number): Record<string, unknown> {
  const input: InputMessage[] = [];
  for (const turn of request.turns) {
    if (turn.role === 'tool') continue;
    const pictures = turn.role === 'user' ? (turn.images ?? []) : [];
    const parts: InputPart[] = [{ type: 'input_text', text: turn.content }, ...pictures.map((image): InputPart => ({ type: 'input_image', image_url: dataUrl(image), detail: 'auto' }))];
    input.push({ role: turn.role, content: pictures.length ? parts : turn.content });
  }
  return {
    model: request.model,
    instructions: request.system,
    input,
    stream: true,
    store: false,
    max_output_tokens: request.maxOutputTokens,
    ...(request.effort ? { reasoning: { effort: request.effort } } : {}),
    tools: [{ type: 'web_search' }],
    max_tool_calls: maxSearches,
  };
}

/** Reads the stream of a round that may search. */
export async function readResponses(body: ReadableStream<Uint8Array>, request: RoundRequest, label: string, onDelta: (text: string) => void, signal: AbortSignal): Promise<RoundResult> {
  const written = new SearchText(onDelta);
  let refusal = false;
  let last: ResponseEvent | undefined;
  try {
    for await (const { data } of readSse(body)) {
      let event: ResponseEvent;
      try {
        event = JSON.parse(data) as ResponseEvent;
      } catch {
        continue;
      }
      if (event.type === 'response.output_text.delta') written.push(event.delta ?? '');
      else if (event.type === 'response.output_item.added' && event.item?.type === 'web_search_call') written.searched();
      else written.alive();
      if (event.type === 'response.refusal.delta') refusal = true;
      if (event.type === 'error') throw new SampleFailure('upstream_error', `${label}: ${event.message ?? 'an error'}`);
      if (event.type === 'response.failed') {
        const failed = event.response?.error;
        throw new SampleFailure(failed?.code === 'rate_limit_exceeded' ? 'rate_limited' : 'upstream_error', `${label}: ${failed?.message ?? 'an error'}`);
      }
      if (event.type === 'response.completed' || event.type === 'response.incomplete') last = event;
    }
  } catch (error) {
    throw streamFailure(error, signal, label);
  }
  if (signal.aborted) throw streamFailure(null, signal, label);
  const response = last?.response;
  if (!response) throw new SampleFailure('upstream_error', `${label}: the answer broke off before it ended.`);
  const output = response.output ?? [];
  const citations = output.flatMap((item) => (item.content ?? []).flatMap((part) => part.annotations ?? [])).filter((note) => note.type === 'url_citation');
  const result: RoundResult = {
    text: written.text,
    stop: last?.type === 'response.completed' ? 'end' : 'length',
    model: response.model ?? request.model,
    search: {
      searches: output.filter((item) => item.type === 'web_search_call' && item.action?.type === 'search' && item.status === 'completed').length,
      sources: citedSources(citations),
      answer: written.answer,
    },
  };
  if (typeof response.usage?.input_tokens === 'number') result.usage = { input: response.usage.input_tokens, output: response.usage.output_tokens ?? 0 };
  if (refusal || response.incomplete_details?.reason === 'content_filter') return { ...result, text: '', stop: 'refusal' };
  return result;
}
