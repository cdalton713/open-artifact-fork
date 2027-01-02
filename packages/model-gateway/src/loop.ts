/**
 * The round loop: one model round, the page's tools run on the calls it made, the next round with their results, at
 * most {@link SAMPLE_MAX_TOOL_ROUNDS} rounds, the last one forbidden from calling tools.
 *
 * What flows down (`onDelta`) obeys what the page's `onText` promises: the deltas joined are the final text, the first
 * one is not blank, and a round that writes after earlier text starts with a blank line. End states:
 * - every round ended `end` → the text; `length` (or the round's time ran out after text) → the text, `truncated`;
 * - `refusal` → `refused`, without the text that streamed;
 * - no text at all → `empty_completion`;
 * - cancelled → `cancelled` with the text so far, and the in-flight provider request aborted.
 *
 * A source without native tools is wrapped (`emulateTools`) so that it looks native here; the loop does not change.
 * On the last round, tool calls a source makes anyway (native ones ignoring `tool_choice: none`, or an emulated tool
 * block) are dropped: the round's text, if any, is the answer, else the call's earlier text, else `empty_completion`.
 */

import {
  SAMPLE_MAX_TOOL_RESULT_BYTES,
  SAMPLE_MAX_TOOL_ROUNDS,
  SAMPLE_ROUND_TIMEOUT_MS,
  SAMPLE_STREAM_IDLE_MS,
  SAMPLE_TOOL_RESULTS_WAIT_MS,
  type ModelEffort,
  type SampleSource,
  type SampleTokenUsage,
  type SampleToolCall,
  type SampleToolResult,
  type SampleToolSpec,
} from '@openartifactsai/protocol';
import { cancelled, SampleFailure, toSampleFailure } from './failure.ts';
import { deadline } from './signals.ts';
import type { ModelProvider, RoundResult, Turn } from './types.ts';

/** Runs the page's tools for one round; resolves with one result per call. */
export type RunTools = (calls: SampleToolCall[], round: number, signal: AbortSignal) => Promise<SampleToolResult[]>;

/** What {@link runRounds} needs. */
export interface RoundLoopRequest {
  provider: ModelProvider;
  system: string;
  turns: Turn[];
  model: string;
  effort?: ModelEffort;
  maxOutputTokens: number;
  tools?: SampleToolSpec[];
  /** Required when `tools` is given. */
  runTools?: RunTools;
  /** The model may search the web ({@link RoundRequest.webSearch}); never with `tools`. */
  webSearch?: { maxSearches: number };
  onDelta(text: string): void;
  signal: AbortSignal;
  /** Defaults: the protocol's numbers. */
  maxRounds?: number;
  roundTimeoutMs?: number;
  idleMs?: number;
  toolResultsWaitMs?: number;
}

/** What {@link runRounds} ends with. */
export interface RoundLoopResult {
  /** Every round's text, a blank line between rounds (exactly what streamed). */
  text: string;
  /** The last round's text, from its last web search on: what a `json` call with tools or searches reads. */
  lastText: string;
  truncated: boolean;
  rounds: number;
  /** The model the source said answered (the last round's). */
  model: string;
  /** Totals; absent when a round reported none. */
  usage?: SampleTokenUsage;
  /** Some round's numbers were estimated. */
  estimated?: boolean;
  /** With `webSearch`: the searches made, and the pages the answer cites. */
  searches?: number;
  sources?: SampleSource[];
}

/** Thrown failures carry what had streamed (`text`), except `refused`. */
export async function runRounds(request: RoundLoopRequest): Promise<RoundLoopResult> {
  const maxRounds = request.tools?.length ? (request.maxRounds ?? SAMPLE_MAX_TOOL_ROUNDS) : 1;
  const turns = request.turns.slice();
  const out = new TextFlow(request.onDelta);
  let usage: SampleTokenUsage | undefined = { input: 0, output: 0 };
  let estimated = false;
  let model = request.model;
  let lastText = '';
  const fail = (error: unknown): never => {
    const failure = toSampleFailure(error);
    if (failure.code === 'refused') {
      delete failure.text;
      throw failure;
    }
    if (failure.text === undefined && out.text) failure.text = out.text;
    throw failure;
  };
  for (let round = 1; round <= maxRounds; round++) {
    if (request.signal.aborted) fail(cancelled());
    const lastRound = !!request.tools?.length && round === maxRounds;
    out.startRound();
    const limit = deadline(request.signal, { timeoutMs: request.roundTimeoutMs ?? SAMPLE_ROUND_TIMEOUT_MS, idleMs: request.idleMs ?? SAMPLE_STREAM_IDLE_MS });
    let result: RoundResult;
    try {
      result = await request.provider.round(
        {
          system: request.system,
          turns,
          model: request.model,
          ...(request.effort ? { effort: request.effort } : {}),
          maxOutputTokens: request.maxOutputTokens,
          ...(request.tools?.length ? { tools: request.tools } : {}),
          ...(lastRound ? { lastRound: true } : {}),
          ...(request.webSearch ? { webSearch: request.webSearch } : {}),
        },
        (delta) => {
          limit.touch();
          out.push(delta);
        },
        limit.signal,
      );
    } catch (error) {
      const why = limit.reason();
      limit.dispose();
      if (request.signal.aborted) fail(cancelled());
      if (why === 'timeout' && out.roundText.trim()) {
        // Out of time after writing: what was written is the answer, cut short.
        return { text: out.finish(), lastText: out.roundText, truncated: true, rounds: round, model, ...(usage ? { usage } : {}), ...(estimated ? { estimated } : {}) };
      }
      if (why) fail(new SampleFailure('upstream_error', why === 'idle' ? 'The model source stopped sending.' : 'The model source did not answer in time.'));
      fail(error);
    }
    limit.dispose();
    result = result!;
    model = result.model || model;
    if (usage && result.usage) {
      usage = { input: usage.input + result.usage.input, output: usage.output + result.usage.output };
      if (result.usage.estimated) estimated = true;
    } else usage = undefined;
    // A source that cannot stream hands the whole round back at the end.
    if (!out.roundText && result.text) out.push(result.text);
    lastText = out.roundText;
    if (result.stop === 'refusal') fail(new SampleFailure('refused', 'The model declined this request.'));
    const calls = result.stop === 'tools' && !lastRound && request.tools?.length ? (result.toolCalls ?? []) : [];
    if (calls.length) {
      if (!request.runTools) fail(new SampleFailure('tools_unavailable', 'This call cannot run page tools.'));
      turns.push({ role: 'assistant', content: result.text, toolCalls: calls, ...(result.native !== undefined ? { native: result.native } : {}) });
      const results = await waitForTools(request.runTools!, calls, round, request.signal, request.toolResultsWaitMs ?? SAMPLE_TOOL_RESULTS_WAIT_MS).catch(fail);
      turns.push({ role: 'tool', results: clampResults(calls, results) });
      continue;
    }
    const text = out.finish();
    if (!text.trim()) fail(new SampleFailure('empty_completion', 'The model wrote no text.'));
    const searched = result.search ? { lastText: result.search.answer, searches: result.search.searches, sources: result.search.sources } : {};
    return { text, lastText, truncated: result.stop === 'length', rounds: round, model, ...(usage ? { usage } : {}), ...(estimated ? { estimated } : {}), ...searched };
  }
  // Not reached: the last round never continues.
  return fail(new SampleFailure('upstream_error', 'Too many tool rounds for one call.'));
}

/** The page's results, or `upstream_error` when they do not come in time; `cancelled` once the call is. */
async function waitForTools(runTools: RunTools, calls: SampleToolCall[], round: number, signal: AbortSignal, waitMs: number): Promise<SampleToolResult[]> {
  const limit = deadline(signal, { timeoutMs: waitMs });
  try {
    return await new Promise<SampleToolResult[]>((resolve, reject) => {
      const onAbort = (): void => reject(signal.aborted ? cancelled() : new SampleFailure('upstream_error', "The page's tools did not answer in time."));
      if (limit.signal.aborted) return onAbort();
      limit.signal.addEventListener('abort', onAbort, { once: true });
      runTools(calls, round, limit.signal).then(resolve, (error: unknown) => reject(toSampleFailure(error)));
    });
  } finally {
    limit.dispose();
  }
}

const utf8 = new TextEncoder();

/** One result per call, in the calls' order; a missing one is an error result, an oversized one is refused. */
function clampResults(calls: SampleToolCall[], results: SampleToolResult[]): SampleToolResult[] {
  return calls.map((call) => {
    const result = results.find((r) => r.id === call.id);
    if (!result) return { id: call.id, content: 'Error: the page returned no result for this call.', isError: true };
    if (typeof result.content !== 'string') return { id: call.id, content: 'Error: the result was not text.', isError: true };
    if (utf8.encode(result.content).length > SAMPLE_MAX_TOOL_RESULT_BYTES) {
      return { id: call.id, content: `Error: the result was over ${SAMPLE_MAX_TOOL_RESULT_BYTES} bytes.`, isError: true };
    }
    return result.isError ? { id: call.id, content: result.content, isError: true } : { id: call.id, content: result.content };
  });
}

/**
 * The text that flows down: holds back leading blank text until something visible comes, and starts each later
 * round's text with a blank line.
 */
class TextFlow {
  text = '';
  roundText = '';
  #held = '';
  #separate = false;
  readonly #emit: (text: string) => void;

  constructor(emit: (text: string) => void) {
    this.#emit = emit;
  }

  startRound(): void {
    this.roundText = '';
    this.#separate = this.text.length > 0;
  }

  push(delta: string): void {
    if (!delta) return;
    this.roundText += delta;
    this.#held += delta;
    // Nothing visible yet (in the call, or in this round after earlier text): wait.
    if (!this.#held.trim()) return;
    let chunk = this.#held;
    this.#held = '';
    if (this.#separate) {
      chunk = `\n\n${chunk.replace(/^\s+/, '')}`;
      this.#separate = false;
    } else if (!this.text) chunk = chunk.replace(/^\s+/, '');
    this.text += chunk;
    this.#emit(chunk);
  }

  /** The final text: trailing blank text a round ended with is dropped (it never flowed). */
  finish(): string {
    this.#held = '';
    return this.text;
  }
}
