/**
 * The right to be a site's one active host. Rooms are kept in memory, so two hosts on the same data would each serve
 * their own copy of an artifact and write over the other's.
 *
 * On Postgres it is a lock in the database (`postgres.ts`), and a new host waits for the old one to let go. With the
 * catalog in a SQLite file it is a lock on the data folder ({@link lockDataDir}), and a second host refuses to start.
 */

import { closeSync, existsSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { ConfigError } from '../core/config.ts';

export interface SiteLease {
  /** False once this process may write nothing more. */
  readonly held: boolean;
  /** Settles when this process is surely still the active host (asking again when the last answer is old); else throws. */
  confirm(): Promise<void>;
  release(): Promise<void>;
}

/** The lock's file in the data folder. It is empty and stays there; what counts is who has it locked. */
export const LOCK_FILE = 'host.lock';

/** How long a second host waits for the first to be gone, ms: a restart can overlap the old process's last moments. */
const WAIT_MS = 5_000;

/**
 * Locks `dataDir` for this process, or refuses when another host has it. The lock is SQLite's own on a file kept for
 * nothing else, so the system lets it go with the process, however that ends: nothing is left to clean up. Commands
 * run beside the host (`owner-key`, `import`, …) do not take it.
 */
export async function lockDataDir(dataDir: string, waitMs: number = WAIT_MS): Promise<SiteLease> {
  const file = join(dataDir, LOCK_FILE);
  // Only when it is missing: closing a file ends every POSIX lock this process has on it.
  if (!existsSync(file)) closeSync(openSync(file, 'a', 0o600));
  const db = new DatabaseSync(file);
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      db.exec('BEGIN EXCLUSIVE');
      break;
    } catch (error) {
      // 5: SQLITE_BUSY.
      if ((error as { errcode?: number }).errcode !== 5) {
        db.close();
        throw error;
      }
      if (Date.now() >= until) {
        db.close();
        throw new ConfigError('OA_DATA_DIR', `${dataDir} is in use by another host. Two hosts on one data folder write over each other's changes: stop the other one first, or give this one a folder of its own.`);
      }
      await sleep(Math.min(200, waitMs));
    }
  }
  let held = true;
  return {
    get held() {
      return held;
    },
    async confirm() {
      if (!held) throw new Error('This host let its data folder go.');
    },
    async release() {
      if (!held) return;
      held = false;
      db.close();
    },
  };
}
