/**
 * How many calls of one artifact run at once, and how many reach a model in an hour. State is in memory; the hourly
 * counts come in through a {@link CallCounter}, so a host can seed them from its usage records.
 */

import {
  SAMPLE_DEFAULT_PER_ARTIFACT_PER_HOUR,
  SAMPLE_MAX_RUNNING,
  SAMPLE_MAX_RUNNING_WITH_IMAGES,
  SAMPLE_MAX_WAITING,
} from '@openartifactsai/protocol';
import { cancelled, SampleFailure } from './failure.ts';

const HOUR_MS = 3_600_000;

/** The calls of an artifact that reached a model, by time. */
export interface CallCounter {
  /** Calls of `artifactId` started at or after `sinceMs`. */
  count(artifactId: string, sinceMs: number): number;
  /** A call of `artifactId` started at `atMs`. */
  add(artifactId: string, atMs: number): void;
}

/** A {@link CallCounter} in memory (it forgets calls over an hour old). */
export class MemoryCallCounter implements CallCounter {
  #times = new Map<string, number[]>();

  count(artifactId: string, sinceMs: number): number {
    const list = this.#times.get(artifactId);
    if (!list) return 0;
    const kept = list.filter((t) => t >= sinceMs - HOUR_MS);
    if (kept.length) this.#times.set(artifactId, kept);
    else this.#times.delete(artifactId);
    return kept.filter((t) => t >= sinceMs).length;
  }

  add(artifactId: string, atMs: number): void {
    const list = this.#times.get(artifactId) ?? [];
    list.push(atMs);
    this.#times.set(artifactId, list);
  }
}

/** {@link SampleLimiter}'s options; every number defaults to the protocol's. */
export interface SampleLimiterOptions {
  maxRunning?: number;
  maxRunningWithImages?: number;
  maxWaiting?: number;
  /** Calls per artifact per hour (`models.json`'s `limits.perArtifactPerHour`); 0: no hourly cap. */
  perHour?: number;
  counter?: CallCounter;
  now?: () => number;
}

interface Waiter {
  images: boolean;
  start(): void;
}

interface ArtifactSlots {
  running: number;
  runningWithImages: number;
  waiting: Waiter[];
}

/** One artifact's state, for the "AI models" panel. */
export interface LimiterState {
  running: number;
  waiting: number;
  hour: { calls: number; limit: number };
}

export class SampleLimiter {
  readonly maxRunning: number;
  readonly maxRunningWithImages: number;
  readonly maxWaiting: number;
  perHour: number;
  readonly counter: CallCounter;
  readonly #now: () => number;
  readonly #slots = new Map<string, ArtifactSlots>();

  constructor(options: SampleLimiterOptions = {}) {
    this.maxRunning = options.maxRunning ?? SAMPLE_MAX_RUNNING;
    this.maxRunningWithImages = options.maxRunningWithImages ?? SAMPLE_MAX_RUNNING_WITH_IMAGES;
    this.maxWaiting = options.maxWaiting ?? SAMPLE_MAX_WAITING;
    this.perHour = options.perHour ?? SAMPLE_DEFAULT_PER_ARTIFACT_PER_HOUR;
    this.counter = options.counter ?? new MemoryCallCounter();
    this.#now = options.now ?? Date.now;
  }

  /** Calls of `artifactId` that reached a model in the last hour. */
  hourCalls(artifactId: string): number {
    return this.counter.count(artifactId, this.#now() - HOUR_MS);
  }

  state(artifactId: string): LimiterState {
    const slots = this.#slots.get(artifactId);
    return { running: slots?.running ?? 0, waiting: slots?.waiting.length ?? 0, hour: { calls: this.hourCalls(artifactId), limit: this.perHour } };
  }

  /**
   * A slot for one call: resolves with the function that frees it, once the call may run. Rejects `rate_limited` when
   * the artifact used its hour or {@link maxWaiting} calls already wait, `cancelled` when `signal` aborts first.
   * `onWait` runs when the call has to wait its turn. A started call counts toward the hour.
   */
  acquire(artifactId: string, options: { images?: boolean; signal?: AbortSignal; onWait?: () => void } = {}): Promise<() => void> {
    const images = options.images === true;
    if (options.signal?.aborted) return Promise.reject(cancelled());
    if (this.perHour > 0 && this.hourCalls(artifactId) >= this.perHour) {
      return Promise.reject(new SampleFailure('rate_limited', `This page used its ${this.perHour} model calls for this hour.`));
    }
    const slots = this.#slots.get(artifactId) ?? { running: 0, runningWithImages: 0, waiting: [] };
    this.#slots.set(artifactId, slots);
    return new Promise((resolve, reject) => {
      let released = false;
      const release = (): void => {
        if (released) return;
        released = true;
        slots.running--;
        if (images) slots.runningWithImages--;
        this.#pump(artifactId, slots);
      };
      const begin = (): void => {
        options.signal?.removeEventListener('abort', onAbort);
        if (this.perHour > 0 && this.hourCalls(artifactId) >= this.perHour) {
          reject(new SampleFailure('rate_limited', `This page used its ${this.perHour} model calls for this hour.`));
          return;
        }
        slots.running++;
        if (images) slots.runningWithImages++;
        this.counter.add(artifactId, this.#now());
        resolve(release);
      };
      const waiter: Waiter = { images, start: begin };
      const onAbort = (): void => {
        const at = slots.waiting.indexOf(waiter);
        if (at >= 0) slots.waiting.splice(at, 1);
        this.#forget(artifactId, slots);
        reject(cancelled());
      };
      // Whoever still waits does not fit now (the pump starts every waiter that does), so a call that fits goes ahead.
      if (this.#fits(slots, images)) return begin();
      if (slots.waiting.length >= this.maxWaiting) {
        this.#forget(artifactId, slots);
        return reject(new SampleFailure('rate_limited', 'Too many model calls at once from this page.'));
      }
      slots.waiting.push(waiter);
      options.signal?.addEventListener('abort', onAbort, { once: true });
      options.onWait?.();
    });
  }

  #fits(slots: ArtifactSlots, images: boolean): boolean {
    return slots.running < this.maxRunning && (!images || slots.runningWithImages < this.maxRunningWithImages);
  }

  #pump(artifactId: string, slots: ArtifactSlots): void {
    for (let i = 0; i < slots.waiting.length; ) {
      const waiter = slots.waiting[i]!;
      if (!this.#fits(slots, waiter.images)) {
        i++;
        continue;
      }
      slots.waiting.splice(i, 1);
      waiter.start();
    }
    this.#forget(artifactId, slots);
  }

  #forget(artifactId: string, slots: ArtifactSlots): void {
    if (!slots.running && !slots.waiting.length) this.#slots.delete(artifactId);
  }
}
