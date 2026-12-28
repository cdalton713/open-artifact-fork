/**
 * Copies of runtime folders in the shared folder `<OPEN_ARTIFACTS_HOME>/runtime/<version>/`.
 *
 * The daemon keeps a copy of the newest runtime a host brought, so uninstalling that host does not take the computer
 * back to an older one. The kit makes the same copy before it starts a runtime that its host's package manager replaces
 * in place (`OwnRuntime.copy`, a plugin under `node_modules`): the daemon and its type servers then run from the copy,
 * and the host's folder is free to be replaced. On Windows a folder that a running process works in cannot be renamed
 * or removed, so a daemon running from the host's folder made the host's next update fail halfway.
 *
 * A copy is written to a staging folder beside the target and renamed into place, so nobody sees half a runtime; when
 * two processes copy the same version at once, the first rename wins and the other drops its own.
 *
 * A runtime packaged with some of the built-in types only is copied to a folder that says so (`runtimeFolderName`): the
 * folder named by the version alone is a whole runtime.
 */

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { LEGACY_RUNTIME, coversTypes, runtimeFolderName, runtimeInfo, sharedRuntimesOf } from './runtimes.ts';

/** What a runtime's folder is called once it is on its way out: no version's name, so nobody starts half of one. */
export const TRASH_PREFIX = '.trash-';

/** A new name in the shared folder for a runtime to be removed: renamed first, then deleted. */
export function trashFolder(home: string, name: string): string {
  return join(sharedRuntimesOf(home), `${TRASH_PREFIX}${name}-${process.pid}-${randomBytes(4).toString('hex')}`);
}

/** A new staging folder in the shared folder (same file system as the target, so the rename is atomic). */
export function stagingFolder(home: string, version: string): string {
  const root = sharedRuntimesOf(home);
  mkdirSync(root, { recursive: true });
  return join(root, `.staging-${version}-${process.pid}-${randomBytes(4).toString('hex')}`);
}

/**
 * Moves a finished staging folder to its place in the shared folder (`<home>/runtime/<version>`). The same runtime there
 * already wins (another process made it); a folder of that name that is not it makes room.
 */
export function publishFolder(home: string, staging: string, version: string): string {
  const types = runtimeInfo(staging)?.types;
  const name = runtimeFolderName(version, types);
  const target = join(sharedRuntimesOf(home), name);
  try {
    renameSync(staging, target);
    return target;
  } catch (error) {
    if (!sharedCopyOf(home, version, types) && existsSync(target)) {
      const aside = trashFolder(home, name);
      try {
        renameSync(target, aside);
        renameSync(staging, target);
        return target;
      } catch {
        // In use and not movable (Windows), or another process was first.
      } finally {
        rmSync(aside, { recursive: true, force: true });
      }
    }
    rmSync(staging, { recursive: true, force: true });
    if (!sharedCopyOf(home, version, types)) throw error;
    return target;
  }
}

/** Whether a folder is a whole runtime: its entry and the daemon beside it (or the bundle of a 0.22 runtime). */
export function isWholeRuntime(dir: string): boolean {
  return !!runtimeInfo(dir) && [join('vendor', 'open-artifacts.mjs'), LEGACY_RUNTIME.bundle].some((bundle) => existsSync(join(dir, bundle)));
}

/** The copy of `version` with the built-in types `types` (default all) in the shared folder, when it is there. */
export function sharedCopyOf(home: string, version: string, types?: readonly string[]): string | null {
  const dir = join(sharedRuntimesOf(home), runtimeFolderName(version, types));
  const info = runtimeInfo(dir);
  return info && (!info.version || info.version === version) && coversTypes(info.types, types) && coversTypes(types, info.types) ? dir : null;
}

/**
 * Whether a path met while copying the runtime folder `root` is copied: not inside a `node_modules` of the runtime's own.
 * Judged below `root`: a plugin's runtime folder is itself under its host's `node_modules`.
 */
export function copiedFromRuntime(root: string, path: string): boolean {
  return !relative(root, path).split(sep).includes('node_modules');
}

/**
 * Copies the runtime folder `dir` (without the `node_modules` inside it) to its place in `<home>/runtime/` and returns that
 * folder. A copy already there is kept. Throws when the copy cannot be made, leaving nothing behind.
 */
export async function keepRuntimeCopy(home: string, dir: string, version: string): Promise<string> {
  const kept = sharedCopyOf(home, version, runtimeInfo(dir)?.types);
  if (kept) return kept;
  const staging = stagingFolder(home, version);
  try {
    await cp(dir, staging, { recursive: true, verbatimSymlinks: true, filter: (from) => copiedFromRuntime(dir, from) });
    return publishFolder(home, staging, version);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}
