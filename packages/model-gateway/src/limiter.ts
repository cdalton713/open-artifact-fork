/**
 * How many calls of one artifact run at once, how many reach a model in an hour, and how many go to one source in a
 * day, whichever artifact makes them ({@link DayLimit}). State is in memory; the counts come in through a
 * {@link CallCounter}, so a host can seed them from its usage records.
 */

import {
  SAMPLE_DEFAULT_PER_ARTIFACT_PER_HOUR,
  SAMPLE_MAX_RUNNING,
  SAMPLE_MAX_RUNNING_WITH_IMAGES,
  SAMPLE_MAX_WAITING,
} from '@openartifactsai/protocol';
import { cancelled, SampleFailure } from './failure.ts';

const HOUR_MS = 3_600_000;

/** The start of the calendar day (this computer's) that `ms` is in. */
export function startOfDay(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** The calls a source with a key of the person's own takes today, over every artifact; `limit` 0: counted, not capped. */
export interface DayLimit {
  source: string;
  limit: number;
}

/** The calls of an artifact that reached a model, by time. */
export interface CallCounter {
  /** Calls of `artifactId` started at or after `sinceMs`. */
  count(artifactId: string, sinceMs: number): number;
  /** A call of `artifactId` started at `atMs`. */
  add(artifactId: string, atMs: number): void;
}

/** A {@link CallCounter} in memory (it forgets calls older than `keepMs` before the time asked about; an hour). */
export class MemoryCallCounter implements CallCounter {
  #times = new Map<string, number[]>();
  readonly #keepMs: number;

  constructor(keepMs = HOUR_MS) {
    this.#keepMs = keepMs;
  }

  count(artifactId: string, sinceMs: number): number {
    const list = this.#times.get(artifactId);
    if (!list) return 0;
    const kept = list.filter((t) => t >= sinceMs - this.#keepMs);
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
  /** The calls that went to each source, by its ref (the counter's `artifactId`); in memory by default. */
  days?: CallCounter;
  now?: () => number;
  /**
   * What the calls are called in a refusal ("model calls" by default; the media gateway's limiters say "speech calls"
   * and the like), who makes them ("page" by default), and where the person changes the daily limit.
   */
  words?: { calls?: string; caller?: string; settings?: () => string };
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
  readonly days: CallCounter;
  readonly #now: () => number;
  readonly #calls: string;
  readonly #caller: string;
  readonly #settings: () => string;
  readonly #slots = new Map<string, ArtifactSlots>();

  constructor(options: SampleLimiterOptions = {}) {
    this.maxRunning = options.maxRunning ?? SAMPLE_MAX_RUNNING;
    this.maxRunningWithImages = options.maxRunningWithImages ?? SAMPLE_MAX_RUNNING_WITH_IMAGES;
    this.maxWaiting = options.maxWaiting ?? SAMPLE_MAX_WAITING;
    this.perHour = options.perHour ?? SAMPLE_DEFAULT_PER_ARTIFACT_PER_HOUR;
    this.counter = options.counter ?? new MemoryCallCounter();
    this.days = options.days ?? new MemoryCallCounter(0);
    this.#now = options.now ?? Date.now;
    this.#calls = options.words?.calls ?? 'model calls';
    this.#caller = options.words?.caller ?? 'page';
    this.#settings = options.words?.settings ?? (() => 'Settings → Access & limits');
  }

  #usedHour(): SampleFailure {
    return new SampleFailure('rate_limited', `This ${this.#caller} used its ${this.perHour} ${this.#calls} for this hour.`);
  }

  #usedDay(day: DayLimit): SampleFailure {
    return new SampleFailure(
      'rate_limited',
      `The source used its ${day.limit} ${this.#calls} for today, counted over every artifact. The person can change the daily limit in ${this.#settings()}.`,
    );
  }

  /** Why a call may not go ahead now (the artifact's hour, the source's day), or null. */
  #refusal(artifactId: string, day: DayLimit | undefined): SampleFailure | null {
    if (this.perHour > 0 && this.hourCalls(artifactId) >= this.perHour) return this.#usedHour();
    if (day && day.limit > 0 && this.dayCalls(day.source) >= day.limit) return this.#usedDay(day);
    return null;
  }

  /** Calls that went to `source` today, over every artifact. */
  dayCalls(source: string): number {
    return this.days.count(source, startOfDay(this.#now()));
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
   * the artifact used its hour, its source its day (`day`), or {@link maxWaiting} calls already wait, `cancelled` when
   * `signal` aborts first. `onWait` runs when the call has to wait its turn. A started call counts toward the hour and
   * the day at once, so calls at the same moment never pass a limit together.
   */
  acquire(artifactId: string, options: { images?: boolean; signal?: AbortSignal; onWait?: () => void; day?: DayLimit } = {}): Promise<() => void> {
    const images = options.images === true;
    if (options.signal?.aborted) return Promise.reject(cancelled());
    const refusal = this.#refusal(artifactId, options.day);
    if (refusal) return Promise.reject(refusal);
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
        const refused = this.#refusal(artifactId, options.day);
        if (refused) {
          reject(refused);
          return;
        }
        slots.running++;
        if (images) slots.runningWithImages++;
        this.counter.add(artifactId, this.#now());
        if (options.day) this.days.add(options.day.source, this.#now());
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
        return reject(new SampleFailure('rate_limited', `Too many ${this.#calls} at once from this ${this.#caller}.`));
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
