/**
 * Whether the running daemon runs from a folder an action is about to replace or remove.
 *
 * The daemon runs from the runtime folder that started it, often a plugin's own `skills/open-artifacts/` (an app's
 * MCP server or hook started it), and reads its Shell, built-in types and frame-host from there by absolute path, file
 * by file. Swapping or deleting that folder under it breaks it. It says where it runs nowhere in `daemon.json`, but at
 * start it records its folder in `<home>/runtimes.json` (`harness: "daemon"`, its version, `seenAt`): the latest such
 * record of the running version, written around the time it started, is its folder. An action also reads the
 * process's command line (`ps`), which names the bundle it runs (`<runtime>/vendor/open-artifacts.mjs`).
 */

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { AgentsContext } from './context.ts';

/** Whether a process with this id is alive. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** How far before `startedAt` the daemon's own record may be written, ms. */
const RECORD_WINDOW_MS = 10 * 60_000;

/** The folder the running daemon runs from, as its home's files say (no process is started), or `null`. */
export function daemonFolderFromFiles(ctx: AgentsContext): string | null {
  const state = ctx.daemon.state();
  if (!state) return null;
  let records: Array<{ dir?: unknown; version?: unknown; harness?: unknown; seenAt?: unknown }> = [];
  try {
    const file = JSON.parse(readFileSync(resolve(ctx.home, 'runtimes.json'), 'utf8')) as { runtimes?: unknown };
    if (Array.isArray(file.runtimes)) records = file.runtimes as typeof records;
  } catch {
    return null;
  }
  const started = Date.parse(state.startedAt);
  const own = records
    .filter((r) => r.harness === 'daemon' && typeof r.dir === 'string' && isAbsolute(r.dir) && r.version === state.version)
    .map((r) => ({ dir: r.dir as string, at: typeof r.seenAt === 'string' ? Date.parse(r.seenAt) : NaN }))
    .filter((r) => !Number.isFinite(started) || (Number.isFinite(r.at) && r.at >= started - RECORD_WINDOW_MS))
    .sort((a, b) => (b.at || 0) - (a.at || 0));
  return own[0]?.dir ?? null;
}

/**
 * The runtime folder a daemon's command line runs (`… <runtime>/vendor/open-artifacts.mjs daemon run`, or
 * `<runtime>/scripts/open-artifacts.mjs`), or `null`. A path in a command line may hold spaces, so every way of
 * cutting it is tried and the one that exists wins.
 */
export function runtimeOfCommandLine(line: string, exists: (path: string) => boolean = existsSync): string | null {
  const match = /[\\/](?:vendor|scripts)[\\/]open-artifacts?\.mjs/.exec(line);
  if (!match) return null;
  const end = match.index + match[0].length;
  for (let start = 0; start < match.index; start++) {
    if (start > 0 && line[start - 1] !== ' ') continue;
    const candidate = line.slice(start, end);
    if (!isAbsolute(candidate) || !exists(candidate)) continue;
    return dirname(dirname(candidate));
  }
  return null;
}

/** A path with its links resolved, or as it is when it is not there. */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** Whether `path` is `dir` or inside it, both with their links resolved. */
export function within(dir: string, path: string): boolean {
  const rel = relative(real(dir), real(path));
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

/** Which of `folders` the running daemon runs from (it is inside it), or `null`; `thorough` also reads its process. */
export async function folderInUse(ctx: AgentsContext, folders: readonly string[], thorough: boolean): Promise<string | null> {
  const runs: string[] = [];
  const fromFiles = daemonFolderFromFiles(ctx);
  if (fromFiles) runs.push(fromFiles);
  if (thorough) {
    const state = ctx.daemon.state();
    const line = state ? await ctx.daemon.commandLine(state.pid) : null;
    const fromProcess = line ? runtimeOfCommandLine(line, ctx.exists) : null;
    if (fromProcess) runs.push(fromProcess);
  }
  for (const folder of folders) for (const dir of runs) if (within(folder, dir)) return folder;
  return null;
}
