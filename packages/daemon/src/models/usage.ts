/**
 * Usage of models by pages: one {@link SampleUsageRecord} per call, appended to `<home>/usage/models.jsonl` (never a
 * prompt, an answer, or a tool's input or result). The summaries the "AI models" panel and the Shell's usage mark show,
 * and the hourly counts the limiter starts from after a restart, are the model gateway's {@link UsageBook} (shared with
 * a site's Shell, which keeps the same records in the browser); this module reads and appends the file.
 *
 * The file stays bounded: as it is read, and once an hour after, records older than `SAMPLE_USAGE_KEPT_DAYS` days or
 * past `SAMPLE_USAGE_MAX_RECORDS` are folded into sums and the file is written again (totals do not change), and a
 * page's refusals are one line per artifact, code and minute, written when the minute is over (or on close).
 */

import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { SampleUsageRecord } from '@openartifactsai/protocol';
import { UsageBook } from '@openartifactsai/model-gateway';
import { ensureDir, openArtifactsHome, writeFileAtomic } from '../paths.ts';

export { noUsage, tookTurn } from '@openartifactsai/model-gateway';

/** Where the usage records are. */
export const usageFile = (): string => join(openArtifactsHome(), 'usage', 'models.jsonl');

/** The usage log; the records are read once and kept in memory as they are appended. */
export class UsageLog extends UsageBook {
  readonly file: string;
  readonly #timer: ReturnType<typeof setInterval>;

  constructor(options: { file?: string; now?: () => number; tickMs?: number } = {}) {
    super(options.now ? { now: options.now } : {});
    this.file = options.file ?? usageFile();
    // Puts down the refusals whose minute is over, and folds the old records once an hour.
    let ticks = 0;
    const tickMs = options.tickMs ?? 60_000;
    this.#timer = setInterval(() => {
      this.settle();
      if (++ticks % Math.max(1, Math.round(3_600_000 / tickMs)) === 0) this.compact();
    }, tickMs);
    this.#timer.unref?.();
  }

  /** Writes what is still counting and stops the timer. */
  close(): void {
    clearInterval(this.#timer);
    this.settle(true);
  }

  /** Writes the folded records back as the whole file. */
  protected override compacted(records: SampleUsageRecord[]): void {
    try {
      ensureDir(dirname(this.file));
      writeFileAtomic(this.file, records.map((r) => `${JSON.stringify(r)}\n`).join(''), 0o600);
    } catch {
      /* kept in memory; folded again on the next read */
    }
  }

  /** Every line of the file that reads as a record, oldest first. */
  protected override load(): SampleUsageRecord[] {
    const out: SampleUsageRecord[] = [];
    let text = '';
    try {
      text = readFileSync(this.file, 'utf8');
    } catch {
      /* none yet */
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line) as SampleUsageRecord);
      } catch {
        /* a broken line */
      }
    }
    return out;
  }

  /** Appends the record's line (kept in memory only when the file cannot be written: the panel shows it until a restart). */
  protected override keep(record: SampleUsageRecord): void {
    ensureDir(dirname(this.file));
    appendFileSync(this.file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  }
}
