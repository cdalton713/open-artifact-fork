/**
 * The daemon lock of a home (`daemon.lock`, holding its daemon's process id): one daemon runs per home, also when several
 * apps start one at the same moment ({@link takeLock}), as they do once the daemon they shared is gone.
 *
 * A process id alone does not say a daemon runs: once a daemon is gone without removing its lock (killed, a crash, a
 * restart of the machine), the system may give its id to any other program (seen on Windows: a PowerShell). So a live
 * process with that id holds the lock only while it is the daemon: one that listens where its `daemon.json` says (and,
 * asked there, does not name another process), or one still starting (it writes `daemon.json` right after it listens).
 */

import { randomBytes } from 'node:crypto';
import { linkSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';
import type { DaemonHealth, DaemonState } from '@openartifactsai/protocol';
import { readJson } from './paths.ts';

/** How long a daemon may take from its lock to its `daemon.json`, at most: it only finds a port between the two. */
export const LOCK_START_MS = 60_000;

/** How long a lock may be empty: older daemons, and disks without hard links, write the process id after they made it. */
const EMPTY_MS = 2_000;

/** How long to try for a lock that keeps changing, or that the system keeps from being read or moved. */
const TAKE_MS = 10_000;

/** What came of {@link takeLock}: another process holds the lock, or this one does now (`left`: the lock it found, and why nobody held that one). */
export type LockTaken = { heldBy: number } | { heldBy: null; left: { pid: number; reason: string } | null };

/**
 * Takes the lock `lock` for this process, unless a daemon holds it. Of several processes that try at once, one gets it:
 * the lock comes into being with its process id in it, and one left behind is moved away by the one process that finds
 * it as it was judged.
 */
export async function takeLock(lock: string, stateFile: string): Promise<LockTaken> {
  let left: { pid: number; reason: string } | null = null;
  let emptySince: number | null = null;
  for (const from = performance.now(); performance.now() - from < TAKE_MS; await pause(10)) {
    if (makeLock(lock)) return { heldBy: null, left };
    const found = readLock(lock);
    if (!found) continue;
    if (found.text === '') {
      emptySince ??= performance.now();
      if (performance.now() - emptySince < EMPTY_MS) continue;
    } else emptySince = null;
    const pid = Number(found.text);
    const reason = await staleLockReason(pid, lock, stateFile);
    if (reason === null) return { heldBy: pid };
    if (removeLock(lock, found)) left = { pid, reason };
  }
  throw new Error(`Could not take the daemon lock ${lock} in ${TAKE_MS / 1000} s.`);
}

/** The process id in the lock, or null when there is no lock (or none in it yet). */
export const lockHolder = (lock: string): number | null => Number(readLock(lock)?.text) || null;

/** Whether the lock is this process's: asked once it listens, before it says so in `daemon.json`. */
export const holdsLock = (lock: string): boolean => lockHolder(lock) === process.pid;

/**
 * Whether a file operation failed only for what another process does with the lock at this moment. Windows refuses a file
 * that another process has open or is deleting.
 */
const passing = (error: unknown): boolean =>
  ['ENOENT', 'EEXIST', ...(process.platform === 'win32' ? ['EPERM', 'EACCES', 'EBUSY'] : [])].includes((error as NodeJS.ErrnoException).code ?? '');

interface FoundLock {
  text: string;
  mtimeMs: number;
}

/** The lock as it is now, or null when there is none (or it cannot be read now). */
function readLock(lock: string): FoundLock | null {
  try {
    return { text: readFileSync(lock, 'utf8').trim(), mtimeMs: statSync(lock).mtimeMs };
  } catch (error) {
    if (passing(error)) return null;
    throw error;
  }
}

/** A name of this process's own beside the lock. */
const beside = (lock: string): string => `${lock}.${process.pid}.${randomBytes(4).toString('hex')}`;

/** Makes the lock with this process's id in it, in one step; false when there is one. */
function makeLock(lock: string): boolean {
  const own = beside(lock);
  writeFileSync(own, String(process.pid), { mode: 0o600, flag: 'wx' });
  try {
    linkSync(own, lock);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
  } finally {
    rmSync(own, { force: true });
  }
  // A disk without hard links (exFAT, some network folders): two steps, with the lock empty between them.
  try {
    writeFileSync(lock, String(process.pid), { mode: 0o600, flag: 'wx' });
    return true;
  } catch (error) {
    if (passing(error)) return false;
    throw error;
  }
}

/** Removes a lock nobody holds; false when it is not the one that was `found` any more (another process took it over). */
function removeLock(lock: string, found: FoundLock): boolean {
  const same = (now: FoundLock | null): boolean => now?.text === found.text && now.mtimeMs === found.mtimeMs;
  if (!same(readLock(lock))) return false;
  // Moved away first: of several processes that do it, one finds the lock there.
  const aside = beside(lock);
  try {
    renameSync(lock, aside);
  } catch (error) {
    if (passing(error)) return false;
    throw error;
  }
  const removed = same(readLock(aside));
  try {
    // Another process's lock, made between the look and the move: back where it was.
    if (!removed) linkSync(aside, lock);
  } catch {
    // Its place is taken: that process finds out before it says that it runs (`holdsLock`).
  }
  rmSync(aside, { force: true });
  return removed;
}

/** Why a lock found at start is not held (for the daemon's log), or null when it is. */
export async function staleLockReason(pid: number, lock: string, stateFile: string, now = Date.now()): Promise<string | null> {
  if (!Number.isInteger(pid) || pid <= 0) return 'it names no process';
  if (pid === process.pid) return 'it names this process';
  try {
    process.kill(pid, 0);
  } catch {
    return `process ${pid} is gone`;
  }
  const state = readJson<Partial<DaemonState> | null>(stateFile, null);
  if (state?.pid === pid && Number.isInteger(state.port) && state.port! > 0) {
    // Its daemon listened on this port until it stopped: refused there, the process with this id is another program.
    if (await refused(state.port!)) return `process ${pid} does not listen on port ${state.port} as daemon.json says (its id now belongs to another program)`;
    // Or another home's daemon took the port since, and says which process it is.
    const answers = await answeringPid(state.port!);
    return answers !== null && answers !== pid ? `port ${state.port} of daemon.json is the daemon of another home now (pid ${answers}), and the id ${pid} belongs to another program` : null;
  }
  let age: number;
  try {
    age = now - statSync(lock).mtimeMs;
  } catch {
    return 'it was removed meanwhile';
  }
  return age > LOCK_START_MS ? `process ${pid} wrote no daemon.json in ${Math.round(age / 1000)} s (its id now belongs to another program)` : null;
}

/** Whether a connection to this local port is refused (nothing listens); a timeout or other error is not. */
function refused(port: number, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    const done = (answer: boolean): void => {
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(false));
    socket.once('error', (error: NodeJS.ErrnoException) => done(error.code === 'ECONNREFUSED'));
  });
}

/** The process id of the daemon that answers on this local port; null when none does in time, or it is too old to say. */
async function answeringPid(port: number, timeoutMs = 1500): Promise<number | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/__open-artifacts/health`, { signal: AbortSignal.timeout(timeoutMs) });
    const health = (await response.json()) as Partial<DaemonHealth> | null;
    return health?.openArtifacts === 1 && Number.isInteger(health.pid) ? health.pid! : null;
  } catch {
    return null;
  }
}
