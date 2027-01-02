/**
 * The answer cache and its single-flight sharing, in memory (prompts may be sensitive: nothing is written anywhere).
 *
 * - Only successful answers are stored (`truncated` ones too, replayed as such); never a call with tools or with
 *   `cache: false`, and never a `json` reply that does not read as JSON.
 * - An entry is replayed while younger than the `gcTime` of the call that stored it AND of the call asking now.
 * - `refresh` skips the stored answer once and stores the new one in its place.
 * - An identical call made while the first runs shares its answer as it streams.
 */

import { SAMPLE_CACHE_DEFAULT_MS, type SampleCallResult, type ModelEffort, type SampleInput, type SampleModelTier, type SampleWireImage } from '@openartifactsai/protocol';
import { cancelled, SampleFailure, toSampleFailure } from './failure.ts';

/** What makes two calls the same. */
export interface CacheKeyParts {
  /** Whose and where: the host's partition (the artifact, the source, and on a site the account). */
  scope: string;
  verb: 'sample' | 'json';
  input: SampleInput;
  modelTier: SampleModelTier;
  model?: string;
  effort?: ModelEffort;
  images?: readonly SampleWireImage[];
  /** The model may search the web for it: another answer than one from what it knows. */
  webSearch?: boolean;
  /** The model that answers, as the source names it (the person may change a source's models). */
  resolvedModel?: string;
  /** With `inherit`: the model the host names now (a different one is a different answer). */
  inheritModel?: string;
}

const hex = (bytes: ArrayBuffer): string => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** The cache key of a call: the SHA-256 (hex) of its parts, images byte for byte. */
export async function sampleCacheKey(parts: CacheKeyParts): Promise<string> {
  const canonical = JSON.stringify([
    1,
    parts.scope,
    parts.verb,
    parts.input,
    parts.modelTier,
    parts.model ?? null,
    parts.effort ?? null,
    (parts.images ?? []).map((i) => [i.mediaType, i.data]),
    parts.modelTier === 'inherit' ? (parts.inheritModel ?? null) : null,
    parts.resolvedModel ?? null,
    parts.webSearch === true,
  ]);
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical)));
}

interface Entry {
  result: SampleCallResult;
  storedAt: number;
  gcTime: number;
}

/** {@link SampleCache}'s options. */
export interface SampleCacheOptions {
  /** Most entries kept; the oldest go first. Default 500. */
  maxEntries?: number;
  now?: () => number;
}

export class SampleCache {
  readonly #entries = new Map<string, Entry>();
  readonly #maxEntries: number;
  readonly #now: () => number;

  constructor(options: SampleCacheOptions = {}) {
    this.#maxEntries = Math.max(0, options.maxEntries ?? 500);
    this.#now = options.now ?? Date.now;
  }

  /** The stored answer, when younger than its own `gcTime` and `gcTime` (the asking call's). */
  get(key: string, gcTime = SAMPLE_CACHE_DEFAULT_MS): SampleCallResult | null {
    const entry = this.#entries.get(key);
    if (!entry) return null;
    const age = this.#now() - entry.storedAt;
    if (age >= entry.gcTime) {
      this.#entries.delete(key);
      return null;
    }
    return age < gcTime ? { ...entry.result } : null;
  }

  set(key: string, result: SampleCallResult, gcTime = SAMPLE_CACHE_DEFAULT_MS): void {
    this.#entries.delete(key);
    this.#entries.set(key, { result: { ...result }, storedAt: this.#now(), gcTime });
    while (this.#entries.size > this.#maxEntries) this.#entries.delete(this.#entries.keys().next().value!);
  }

  delete(key: string): void {
    this.#entries.delete(key);
  }

  clear(): void {
    this.#entries.clear();
  }

  get size(): number {
    return this.#entries.size;
  }
}

interface Subscriber {
  onDelta(text: string): void;
  resolve(result: SampleCallResult): void;
  reject(error: SampleFailure): void;
}

/**
 * One running call that identical calls join: each joiner gets the text so far as one delta, then every later delta,
 * then the same result or failure. A joiner whose signal aborts leaves alone (rejecting `cancelled` with the text it
 * had); the run itself is aborted once no one is left.
 */
export class SharedRun {
  #text = '';
  #done = false;
  readonly #subscribers = new Set<Subscriber>();
  readonly #controller = new AbortController();
  /** Resolves once the run has ended, however it ended. */
  readonly settled: Promise<void>;

  /** Starts `run`, which streams through its `onDelta` and stops when the given signal aborts. */
  constructor(run: (onDelta: (text: string) => void, signal: AbortSignal) => Promise<SampleCallResult>) {
    this.settled = run((delta) => {
      if (this.#done || !delta) return;
      this.#text += delta;
      for (const s of this.#subscribers) s.onDelta(delta);
    }, this.#controller.signal).then(
      (result) => this.#settle((s) => s.resolve({ ...result })),
      (error: unknown) => {
        const failure = toSampleFailure(error);
        this.#settle((s) => s.reject(failure));
      },
    );
  }

  /** Joiners now. */
  get size(): number {
    return this.#subscribers.size;
  }

  get done(): boolean {
    return this.#done || this.#controller.signal.aborted;
  }

  join(onDelta: (text: string) => void, signal?: AbortSignal): Promise<SampleCallResult> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(cancelled());
      if (this.done) return reject(new SampleFailure('upstream_error', 'The shared call already ended.'));
      let seen = this.#text;
      const subscriber: Subscriber = {
        onDelta: (delta) => {
          seen += delta;
          onDelta(delta);
        },
        resolve: (result) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(result);
        },
        reject: (error) => {
          signal?.removeEventListener('abort', onAbort);
          reject(error);
        },
      };
      const onAbort = (): void => {
        if (!this.#subscribers.delete(subscriber)) return;
        reject(cancelled(seen || undefined));
        if (!this.#subscribers.size) this.#controller.abort();
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.#subscribers.add(subscriber);
      if (this.#text) onDelta(this.#text);
    });
  }

  #settle(each: (s: Subscriber) => void): void {
    if (this.#done) return;
    this.#done = true;
    const list = [...this.#subscribers];
    this.#subscribers.clear();
    for (const s of list) each(s);
  }
}
