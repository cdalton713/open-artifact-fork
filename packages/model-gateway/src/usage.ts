/**
 * Usage of models by pages, over the {@link SampleUsageRecord}s kept (one per call; never a prompt, an answer, or a
 * tool's input or result): the summaries the "AI models" panel and the Shell's usage mark show, and the hourly counts
 * the limiter starts from. Where the records live is the owner's: the daemon appends them to a file, a browser keeps
 * them in its own storage.
 *
 * Refusals (`not_granted`, `rate_limited`) are kept as at most one record per artifact, code and minute, with a
 * `count`, so a page that keeps trying cannot grow the log by itself. Records older than {@link SAMPLE_USAGE_KEPT_DAYS}
 * days, or past {@link SAMPLE_USAGE_MAX_RECORDS}, are folded into `aggregate` sums ({@link compactUsage}), so today's,
 * this month's and all-time totals stay what they were.
 */

import { SAMPLE_USAGE_KEPT_DAYS, SAMPLE_USAGE_MAX_RECORDS, type ArtifactUsageSummary, type SampleUsageRecord, type SampleUsageTotals } from '@openartifactsai/protocol';
import type { CallCounter } from './limiter.ts';

const HOUR_MS = 3_600_000;
/** How many of an artifact's newest calls a summary lists. */
const RECENT = 20;

/** Totals with nothing counted. */
export const noUsage = (): SampleUsageTotals => ({ calls: 0, input: 0, output: 0, estimated: 0, unreported: 0 });

/** A call the person's answer refused: listed among the newest calls, counted in no total and no hour. */
export const refused = (record: SampleUsageRecord): boolean => record.code === 'not_granted';

/** How many calls a record stands for (a folded refusal or an aggregate: its `count`). */
export const callsOf = (record: SampleUsageRecord): number => (typeof record.count === 'number' && record.count > 1 ? Math.floor(record.count) : 1);

/** A refusal that is folded with the others of its artifact and minute: before any source ran. */
export const foldedRefusal = (record: SampleUsageRecord): boolean => record.code === 'not_granted' || (record.code === 'rate_limited' && !record.model);

function add(totals: SampleUsageTotals, record: SampleUsageRecord): void {
  if (refused(record)) return;
  const n = callsOf(record);
  totals.calls += n;
  totals.input += record.input ?? 0;
  totals.output += record.output ?? 0;
  if (record.tokens === 'estimated') totals.estimated += n;
  // A replayed answer spent nothing: there was nothing to report.
  else if (record.tokens === 'unreported' && !record.cached) {
    totals.unreported += n;
    if (record.provider && !totals.unreportedBy?.includes(record.provider)) (totals.unreportedBy ??= []).push(record.provider);
  }
}

const DAY_MS = 86_400_000;
const minuteOf = (at: string): number => Math.floor(Date.parse(at) / 60_000);
/** The records oldest first by `at` (those of the same moment keep their order). */
const byTime = (records: SampleUsageRecord[]): SampleUsageRecord[] => [...records].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

/**
 * The records with the old ones folded into sums: those older than `keptDays` days into one record per artifact and
 * kind of count (tokens, cached), and, past `maxRecords`, the oldest into one per artifact, local day and kind, so
 * the totals of today, this month and all time do not change. Refusals that are folded away count in no total and are
 * dropped. Answers the same list when there is nothing to fold.
 */
export function compactUsage(records: SampleUsageRecord[], now: number, options: { keptDays?: number; maxRecords?: number } = {}): SampleUsageRecord[] {
  const keptDays = options.keptDays ?? SAMPLE_USAGE_KEPT_DAYS;
  const maxRecords = options.maxRecords ?? SAMPLE_USAGE_MAX_RECORDS;
  const cutoff = now - keptDays * DAY_MS;
  const sorted = [...records].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  let old = 0;
  while (old < sorted.length && Date.parse(sorted[old]!.at) < cutoff && !sorted[old]!.aggregate) old++;
  // Past the size, fold down to four fifths of it, so a trim is not due again at once.
  const over = sorted.length - old > maxRecords ? sorted.length - old - Math.floor(maxRecords * 0.8) : 0;
  const staleAggregates = sorted.some((r) => r.aggregate && Date.parse(r.at) < cutoff);
  if (!old && !over && !staleAggregates) return records;
  const folded = new Map<string, SampleUsageRecord>();
  const fold = (record: SampleUsageRecord, day: number | null): void => {
    if (refused(record)) return;
    const kind = `${record.tokens}|${record.cached ? 1 : 0}`;
    const key = `${record.artifactId}\n${day ?? ''}\n${kind}`;
    const had = folded.get(key);
    if (had) {
      had.count = callsOf(had) + callsOf(record);
      if (record.input !== undefined) had.input = (had.input ?? 0) + record.input;
      if (record.output !== undefined) had.output = (had.output ?? 0) + record.output;
      had.ms += record.ms;
      if (Date.parse(record.at) > Date.parse(had.at)) had.at = record.at;
      return;
    }
    folded.set(key, {
      at: record.at,
      artifactId: record.artifactId,
      provider: record.provider,
      tokens: record.tokens,
      ms: record.ms,
      code: 'ok',
      rounds: 0,
      count: callsOf(record),
      aggregate: true,
      ...(record.input !== undefined ? { input: record.input } : {}),
      ...(record.output !== undefined ? { output: record.output } : {}),
      ...(record.cached ? { cached: true } : {}),
    });
  };
  // Older than the days kept, and the aggregates of before: one sum per artifact and kind.
  const head = sorted.slice(0, old);
  const rest = sorted.slice(old);
  const oldAggregates = rest.filter((r) => r.aggregate && Date.parse(r.at) < cutoff);
  for (const r of [...head, ...oldAggregates]) fold(r, null);
  let kept = rest.filter((r) => !(r.aggregate && Date.parse(r.at) < cutoff));
  if (over) {
    const spill = kept.slice(0, over);
    kept = kept.slice(over);
    for (const r of spill) {
      const d = new Date(Date.parse(r.at));
      fold(r, new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime());
    }
  }
  return [...folded.values(), ...kept].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/**
 * Whether a record's call took a turn of the limiter (and so counts toward the hour): not a replayed answer, and not
 * one refused before it ran (too many at once, a source that cannot take what it carried, or the person's answer).
 */
export function tookTurn(record: SampleUsageRecord): boolean {
  if (record.cached || refused(record) || record.aggregate) return false;
  return record.code !== 'rate_limited' && record.code !== 'images_unavailable' && record.code !== 'tools_unavailable';
}

/** Whether a value reads as a usage record. */
export const isUsageRecord = (value: unknown): value is SampleUsageRecord => {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Partial<SampleUsageRecord>;
  return typeof r.at === 'string' && typeof r.artifactId === 'string' && typeof r.provider === 'string' && typeof r.code === 'string';
};

/** {@link UsageBook}'s options. */
export interface UsageBookOptions {
  now?: () => number;
}

/** The records and what is said of them; a subclass says where they are read from and kept ({@link UsageBook.load}, {@link UsageBook.keep}). */
export class UsageBook {
  #records: SampleUsageRecord[] | null = null;
  /** The refusal record of each artifact and code still counting its minute. */
  readonly #open = new Map<string, SampleUsageRecord>();
  /** Turns this book's limiter took whose records are not in yet (a call that runs), per artifact, oldest first. */
  readonly #pending = new Map<string, number[]>();
  protected readonly now: () => number;

  constructor(options: UsageBookOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  /** A refusal whose minute is still counting: kept where the owner keeps records it may change; none by default. */
  protected keepOpen(_record: SampleUsageRecord): void {}

  /** Puts down the folded refusals whose minute is over (all of them with `all`), through {@link keep}. */
  settle(all = false): void {
    const minute = Math.floor(this.now() / 60_000);
    for (const [key, record] of [...this.#open]) {
      if (!all && minuteOf(record.at) >= minute) continue;
      this.#open.delete(key);
      try {
        this.keep(record);
      } catch {
        /* kept in memory */
      }
    }
  }

  /** Whether a refusal is still counting its minute (not yet put down). */
  protected hasOpen(): boolean {
    return this.#open.size > 0;
  }

  /** The records kept before (oldest first); none by default. */
  protected load(): SampleUsageRecord[] {
    return [];
  }

  /** Keeps one appended record; in memory only by default. */
  protected keep(_record: SampleUsageRecord): void {}

  /** Forgets what was read, so the next look reads again (another tab wrote). */
  reload(): void {
    this.#records = null;
  }

  /** Every record, oldest first (old ones folded into sums, {@link compactUsage}). */
  records(): SampleUsageRecord[] {
    if (!this.#records) {
      const loaded = this.load().filter(isUsageRecord);
      const compacted = compactUsage(loaded, this.now());
      if (compacted !== loaded) this.compacted(compacted);
      // The refusals still counting here stay what they are (another tab's write made this read again).
      this.#records = [...compacted.filter((r) => ![...this.#open.values()].some((o) => sameRecord(o, r))), ...this.#open.values()];
    }
    return this.#records;
  }

  /** The records were folded as they were read: the owner may write them back so ({@link compactUsage}). */
  protected compacted(_records: SampleUsageRecord[]): void {}

  /** Folds the old records in memory now (the owner calls it now and then, as the log grows). */
  compact(): void {
    const list = this.records();
    const compacted = compactUsage(list, this.now());
    if (compacted === list) return;
    this.#records = compacted;
    this.compacted(compacted);
  }

  /** Appends one call's record; a refusal adds to its artifact's refusal record of the minute. */
  append(record: SampleUsageRecord): void {
    this.settle();
    const list = this.records();
    if (tookTurn(record)) this.#pending.get(record.artifactId)?.shift();
    if (foldedRefusal(record)) {
      const key = `${record.artifactId}\n${record.code}`;
      const open = this.#open.get(key);
      if (open && minuteOf(open.at) === minuteOf(record.at)) {
        open.count = callsOf(open) + 1;
        open.ms = Math.max(open.ms, record.ms);
        try {
          this.keepOpen(open);
        } catch {
          /* kept in memory */
        }
        return;
      }
      if (open) {
        this.#open.delete(key);
        try {
          this.keep(open);
        } catch {
          /* kept in memory */
        }
      }
      list.push(record);
      this.#open.set(key, record);
      try {
        this.keepOpen(record);
      } catch {
        /* kept in memory */
      }
      return;
    }
    list.push(record);
    try {
      this.keep(record);
    } catch {
      /* kept in memory: the panel still shows it */
    }
  }

  /** Whether an artifact made any call before (one the person's answer refused does not count). */
  used(artifactId: string): boolean {
    return this.records().some((r) => r.artifactId === artifactId && !refused(r));
  }

  /** An artifact's calls and tokens of today (local time). */
  today(artifactId: string): SampleUsageTotals {
    const since = startOfDay(this.now());
    const totals = noUsage();
    for (const r of this.records()) if (r.artifactId === artifactId && Date.parse(r.at) >= since) add(totals, r);
    return totals;
  }

  /**
   * Summaries per artifact (or only `artifactId`'s): today, this month and all time, the newest calls, and the hour's
   * count with its limit (from `hour`). Artifacts with the newest calls come first. The newest calls go by when they
   * were made, not by when they were written: a minute's refusals are written once the minute is over.
   */
  summary(hour: (artifactId: string) => { calls: number; limit: number }, artifactId?: string): ArtifactUsageSummary[] {
    const now = this.now();
    const day = startOfDay(now);
    const month = startOfMonth(now);
    const by = new Map<string, ArtifactUsageSummary & { last: number }>();
    for (const r of this.records()) {
      if (artifactId && r.artifactId !== artifactId) continue;
      let entry = by.get(r.artifactId);
      if (!entry) {
        entry = { artifactId: r.artifactId, today: noUsage(), month: noUsage(), total: noUsage(), hour: { calls: 0, limit: 0 }, recent: [], last: 0 };
        by.set(r.artifactId, entry);
      }
      const at = Date.parse(r.at);
      add(entry.total, r);
      if (at >= month) add(entry.month, r);
      if (at >= day) add(entry.today, r);
      if (!r.aggregate) entry.recent.push(r);
      entry.last = Math.max(entry.last, at);
    }
    if (artifactId && !by.has(artifactId)) {
      by.set(artifactId, { artifactId, today: noUsage(), month: noUsage(), total: noUsage(), hour: { calls: 0, limit: 0 }, recent: [], last: 0 });
    }
    return [...by.values()]
      .sort((a, b) => b.last - a.last)
      .map(({ last: _last, ...entry }) => ({ ...entry, hour: hour(entry.artifactId), recent: byTime(entry.recent).slice(-RECENT).reverse() }));
  }

  /**
   * The limiter's hourly counts, read from the records each time (so the records another tab or process wrote, once
   * {@link reload}ed, count too: one budget for every tab), plus the turns this book's limiter took whose records are
   * not in yet (a call that still runs).
   */
  counter(): CallCounter {
    return {
      count: (artifactId, sinceMs) => {
        const pending = (this.#pending.get(artifactId) ?? []).filter((t) => t >= sinceMs);
        if (pending.length) this.#pending.set(artifactId, pending);
        else this.#pending.delete(artifactId);
        let n = pending.length;
        for (const r of this.records()) if (r.artifactId === artifactId && tookTurn(r) && Date.parse(r.at) >= sinceMs) n++;
        return n;
      },
      add: (artifactId, atMs) => {
        const list = this.#pending.get(artifactId) ?? [];
        list.push(atMs);
        this.#pending.set(artifactId, list);
      },
    };
  }
}

/** Whether two records are one (the same call's record read back). */
function sameRecord(a: SampleUsageRecord, b: SampleUsageRecord): boolean {
  return a.at === b.at && a.artifactId === b.artifactId && a.provider === b.provider && a.code === b.code;
}

function startOfDay(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function startOfMonth(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
}
