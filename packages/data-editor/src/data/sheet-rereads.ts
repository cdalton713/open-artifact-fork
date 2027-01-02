import type { ToolCall } from '@openartifactsai/data-core';

/** How many calls the page may spend an hour reading Sheets again because the reader came back. */
export const MAX_SHEET_REREAD_CALLS_PER_HOUR = 100;

const HOUR_MS = 3_600_000;

/**
 * A rolling hour's allowance of calls: a batch is granted whole or not at all, and only a granted one counts
 * against it.
 */
export function createRereadAllowance(limit: number = MAX_SHEET_REREAD_CALLS_PER_HOUR): (calls: number, now: number) => boolean {
  let spent: { at: number; calls: number }[] = [];
  return (calls, now) => {
    spent = spent.filter((batch) => now - batch.at < HOUR_MS);
    if (spent.reduce((total, batch) => total + batch.calls, calls) > limit) return false;
    spent.push({ at: now, calls });
    return true;
  };
}

/** What loading a source again should cost: the calls its last good load made, or one when there was none. */
export function countToolCalls(calls: readonly unknown[] | undefined): number {
  return (calls as readonly ToolCall[] | undefined)?.reduce((total, call) => total + call.n, 0) ?? 1;
}
