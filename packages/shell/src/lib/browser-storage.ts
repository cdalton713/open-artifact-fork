/** The browser's media and text gateways share storage and usage without loading each other. */
import { callsOf, foldedRefusal, startOfDay } from '@openartifactsai/model-gateway';
import type { SampleUsageRecord } from '@openartifactsai/protocol';
import type { KeyValueStorage } from './site-models.ts';

/** Where a {@link JsonStore} hears that another tab wrote (`window`, or a fake). */
export type StorageEvents = Pick<Window, 'addEventListener' | 'removeEventListener'>;

/** {@link JsonStore}'s options. */
export interface JsonStoreOptions<T> {
  storage: KeyValueStorage | null;
  /** What the stored data is read as (anything malformed must come back usable). */
  parse(data: unknown): T;
  empty(): T;
  version?: number;
  events?: StorageEvents | null;
}

/**
 * One value kept under one key as `{"v": <version>, "data": …}`. A value that is missing, broken, or of another
 * version reads as empty; where the storage cannot be read or written (a private window, a full quota) the value is
 * kept in memory for this tab instead.
 */
export class JsonStore<T> {
  readonly key: string;
  readonly #options: JsonStoreOptions<T>;
  readonly #version: number;
  #memory: T | undefined;
  /** Writing failed: memory holds the latest value. */
  #broken = false;

  constructor(key: string, options: JsonStoreOptions<T>) {
    this.key = key;
    this.#options = options;
    this.#version = options.version ?? 1;
    if (!options.storage) this.#broken = true;
  }

  read(): T {
    if (this.#broken) return this.#memory ?? this.#options.empty();
    let text: string | null;
    try {
      text = this.#options.storage!.getItem(this.key);
    } catch {
      this.#broken = true;
      return this.#memory ?? this.#options.empty();
    }
    if (!text) return this.#options.empty();
    try {
      const parsed = JSON.parse(text) as { v?: unknown; data?: unknown };
      if (!parsed || typeof parsed !== 'object' || parsed.v !== this.#version) return this.#options.empty();
      return this.#options.parse(parsed.data);
    } catch {
      return this.#options.empty();
    }
  }

  write(value: T): void {
    this.#memory = value;
    if (this.#broken) return;
    try {
      this.#options.storage!.setItem(this.key, JSON.stringify({ v: this.#version, data: value }));
    } catch {
      this.#broken = true;
    }
  }

  clear(): void {
    this.#memory = undefined;
    try {
      this.#options.storage?.removeItem(this.key);
    } catch {
      /* memory only */
    }
  }

  /** Calls `listener` when another tab changes (or clears) the value. */
  onChange(listener: () => void): () => void {
    const events = this.#options.events;
    if (!events) return () => {};
    const on = (event: Event): void => {
      const key = (event as StorageEvent).key;
      if (key === null || key === this.key) listener();
    };
    events.addEventListener('storage', on);
    return () => events.removeEventListener('storage', on);
  }
}

/** How many usage records this browser keeps per account (the oldest go first). */
export const USAGE_KEPT = 2000;

/** How many of today's it keeps when there are more: they count toward each source's daily limit. */
export const USAGE_TODAY_KEPT = 10_000;

/** How many refusal records (a page asking without permission, or too often) it keeps besides: they never push out a real call's record. */
export const USAGE_REFUSALS_KEPT = 200;

const usageKey = (r: SampleUsageRecord): string => `${r.at}\n${r.artifactId}\n${r.provider}\n${r.code}\n${r.kind ?? ''}`;

const byCall = (records: SampleUsageRecord[]): Map<string, SampleUsageRecord[]> => {
  const out = new Map<string, SampleUsageRecord[]>();
  for (const r of records) {
    const same = out.get(usageKey(r));
    if (same) same.push(r);
    else out.set(usageKey(r), [r]);
  }
  return out;
};

/**
 * The records of this tab and of the stored list as one, oldest first: one per call (calls of the same moment are as
 * many as the list that has more of them says; a refusal counted on in either keeps its higher count), at most
 * {@link USAGE_KEPT} calls, or {@link USAGE_TODAY_KEPT} when they are of today, and {@link USAGE_REFUSALS_KEPT} refusals.
 */
export function mergeUsage(stored: SampleUsageRecord[], mine: SampleUsageRecord[], now = Date.now()): SampleUsageRecord[] {
  const merged = byCall(stored);
  const count = (records: SampleUsageRecord[]): number => records.reduce((n, r) => n + callsOf(r), 0);
  for (const [key, records] of byCall(mine)) if (count(records) > count(merged.get(key) ?? [])) merged.set(key, records);
  const all = [...merged.values()].flat().sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const refusals = all.filter(foldedRefusal).slice(-USAGE_REFUSALS_KEPT);
  const every = all.filter((r) => !foldedRefusal(r));
  const today = every.filter((r) => Date.parse(r.at) >= startOfDay(now)).length;
  const calls = every.slice(-Math.max(USAGE_KEPT, Math.min(today, USAGE_TODAY_KEPT)));
  return [...calls, ...refusals].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
