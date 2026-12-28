/** The home pages' pure logic: the artifacts an app that frames one asked for, the latest of a list's loads, the app's hello. No DOM. */

import { hostToShellOf, type ArtifactView, type HostLibraryFilter } from '@openartifactsai/protocol';
import type { HomeHost } from './host.ts';

/**
 * The artifacts a host asked for (`host_hello`'s `library`): its harness's sessions', its workspace's (the owner
 * session works there, the artifact's folder is under it, or it was made for a project the workspace is in or holds);
 * all of them without a filter.
 */
export function forHost(list: readonly ArtifactView[], filter: HostLibraryFilter | null | undefined): ArtifactView[] {
  if (!filter || (!filter.harness && !filter.workspace)) return [...list];
  const trim = (path: string): string => path.replace(/[\\/]+$/, '');
  const inside = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}/`) || path.startsWith(`${folder}\\`);
  const workspace = filter.workspace ? trim(filter.workspace) : null;
  const under = (path: string | null | undefined): boolean => !!workspace && !!path && inside(trim(path), workspace);
  // Kept in the person's Open Artifacts folder, an artifact is its project's still: the workspace may be a folder of it.
  const ofProject = (project: string | null | undefined): boolean => !!workspace && !!project && (inside(trim(project), workspace) || inside(workspace, trim(project)));
  return list.filter(
    (a) => (!filter.harness || a.owner?.harness === filter.harness) && (!workspace || under(a.owner?.workspace) || under(a.root) || ofProject(a.project)),
  );
}

/**
 * The loads of one list (the artifacts, the trash), of which only the one started last is shown. Two can be under way
 * at once (the Trash tab opening while a move to the trash is still on its way, then the move's own reload): an answer
 * that arrives after a later load started is dropped, so a list read before a change never replaces one read after it.
 */
export interface LatestLoads {
  /** Whether a load was ever started: the list has been asked for, even if no answer has come yet. */
  readonly asked: boolean;
  /** Loads; `apply` (or `fail`) runs only if no other load started since. */
  run<T>(load: () => Promise<T>, apply: (value: T) => void, fail: (error: unknown) => void): Promise<void>;
}

export function latestLoads(): LatestLoads {
  let started = 0;
  return {
    get asked() {
      return started > 0;
    },
    async run<T>(load: () => Promise<T>, apply: (value: T) => void, fail: (error: unknown) => void): Promise<void> {
      const mine = ++started;
      let value: T;
      try {
        value = await load();
      } catch (error) {
        if (mine === started) fail(error);
        return;
      }
      if (mine === started) apply(value);
    },
  };
}

/** The host a `host_hello` makes; `null` for anything else (pure, for tests). */
export function homeHostOf(message: unknown, origin: string, declared: boolean): HomeHost | null {
  const hello = hostToShellOf(message);
  if (!hello || hello.openArtifacts !== 'host_hello') return null;
  return { origin, caps: hello.caps, harness: hello.harness ?? null, agentName: hello.agentName ?? null, declared, library: hello.library ?? null, language: hello.language ?? null };
}
