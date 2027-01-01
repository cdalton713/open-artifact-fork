/**
 * What the updates remember between runs (`updates.json` in the app's own folder): when an update was last brought up, so
 * that starting the app again does not bring up another the same day, and since when the app waits for a runtime the
 * registry does not list yet. Nothing in it is needed: a file that is missing or does not parse is "never".
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { record, stableVersion } from './app-update-feed.ts';
import type { LastNotice } from './update-plan.ts';

export interface UpdateMemory {
  notice: LastNotice;
  /** The app's version that waits for its runtime, and since when (ms since 1970). */
  waiting: LastNotice | null;
}
export interface UpdateMemoryStore {
  get(): UpdateMemory;
  set(memory: UpdateMemory): void;
}

function notice(value: unknown): LastNotice | null {
  const { at, version } = record(value);
  return Number.isSafeInteger(at) && Number(at) > 0 && stableVersion(version) ? { at: Number(at), version } : null;
}

export function updateMemory(file: string, log: (line: string) => void = () => {}): UpdateMemoryStore {
  let memory: UpdateMemory = { notice: { at: 0, version: '' }, waiting: null };
  try {
    const saved = record(JSON.parse(readFileSync(file, 'utf8')));
    memory = { notice: notice(saved.notice) ?? memory.notice, waiting: notice(saved.waiting) };
  } catch {
    // None yet, or not ours to read.
  }
  return {
    get: () => memory,
    set(next) {
      if (JSON.stringify(next) === JSON.stringify(memory)) return;
      memory = next;
      try {
        mkdirSync(dirname(file), { recursive: true });
        const temp = `${file}.${process.pid}.tmp`;
        writeFileSync(temp, `${JSON.stringify(next)}\n`);
        renameSync(temp, file);
      } catch (error) {
        log(`desktop update: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
  };
}
