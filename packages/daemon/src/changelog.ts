/**
 * The release notes the daemon's library page shows (`GET /api/open-artifacts.runtime.changelog`): its version beside
 * the title, "What's new" once after an update, the notes in a runtime update offer, and the changelog dialog.
 *
 * - The version is the daemon's (`VERSION`), and its notes come from the `CHANGELOG.md` beside the bundle
 *   (`vendor/CHANGELOG.md` in a built runtime, `CHANGELOG.md` at the repository root when running from source).
 * - With `upcoming`, the notes of a newer runtime on offer (`runtime.status` `check.available`) are asked for from a
 *   registry that serves package files (`npmmirror`) or at the repository's release tag (`repositoryChangelogSources`).
 *
 * `OPEN_ARTIFACTS_RELEASE_NOTES` ({@link releaseNotesSources}) says where to ask: `off` asks nowhere (the tests), a URL
 * with `{version}` in it asks only there; unset, the mirror (when configured) and the repository.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUNTIME_PACKAGE } from './runtime.ts';
import {
  fetchReleaseNotes,
  isNewer,
  parseChangelog,
  releasesBetween,
  repositoryChangelogSources,
  type ChangelogAnswer,
  type NotesFetch,
  type ReleaseNotes,
} from '@openartifactsai/library-page/library';

/** Where a release's CHANGELOG.md is asked for; null: nowhere. */
export type NotesSources = ((version: string, registry?: string) => string[]) | null;

/** The `OPEN_ARTIFACTS_RELEASE_NOTES` setting read: `off`, a URL with `{version}`, or unset (mirror + repository). */
export function releaseNotesSources(setting: string | undefined): NotesSources {
  const value = setting?.trim() ?? '';
  if (value === 'off') return null;
  if (/^https?:\/\//.test(value) && value.includes('{version}')) return (version) => [value.replaceAll('{version}', version)];
  return (version, registry) => {
    const sources: string[] = [];
    if (registry && /^https:\/\/registry\.npmmirror\.com\/?$/.test(registry)) {
      sources.push(`https://registry.npmmirror.com/${RUNTIME_PACKAGE}/${version}/files/vendor/CHANGELOG.md`);
    }
    sources.push(...repositoryChangelogSources(version));
    return sources;
  };
}

/** Where the daemon finds its carried `CHANGELOG.md`: beside `vendor/open-artifacts.mjs`, its parent, or the repo root. */
export function defaultChangelogFile(from: string = dirname(fileURLToPath(import.meta.url))): string | null {
  return [join(from, 'CHANGELOG.md'), resolve(from, '..', 'CHANGELOG.md'), resolve(from, '..', '..', '..', 'CHANGELOG.md')].find((path) => existsSync(path)) ?? null;
}

export interface DaemonChangelogOptions {
  /** The running daemon's version. */
  version: string;
  /** The CHANGELOG.md carried with this daemon (null when none is present on disk). */
  file?: string | null;
  /** The newer runtime on offer (null when none is offered or updates are off), and the configured registry. */
  available?(): { version: string | null; registry?: string };
  sources?: NotesSources;
  fetcher?: NotesFetch;
}

/** Makes the `runtime.changelog` reader: `upcoming` asks for the offered runtime's notes too. */
export function daemonChangelog({
  version,
  file = defaultChangelogFile(),
  available,
  sources = releaseNotesSources(process.env.OPEN_ARTIFACTS_RELEASE_NOTES),
  fetcher = fetch,
}: DaemonChangelogOptions): (upcoming: boolean) => Promise<ChangelogAnswer> {
  let carried: ReleaseNotes[] | null = null;
  const remote = new Map<string, ReleaseNotes[]>();

  const local = (): ReleaseNotes[] => {
    if (carried !== null) return carried;
    if (!file) return (carried = []);
    try {
      carried = parseChangelog(readFileSync(file, 'utf8'));
    } catch {
      carried = [];
    }
    return carried;
  };

  const notesOf = async (target: string, registry?: string): Promise<ReleaseNotes[]> => {
    const kept = remote.get(target);
    if (kept) return kept;
    if (!sources) return [];
    const releases = await fetchReleaseNotes(sources(target, registry), target, fetcher);
    if (releases.length > 0) remote.set(target, releases);
    return releases;
  };

  return async (upcoming: boolean): Promise<ChangelogAnswer> => {
    if (!version) return { version: '', releases: [], upcoming: [] };
    const all = local();
    let ahead: ReleaseNotes[] = [];
    if (upcoming && available) {
      const offer = available();
      if (offer.version && isNewer(offer.version, version)) {
        ahead = releasesBetween(await notesOf(offer.version, offer.registry), version, offer.version);
      }
    }
    return { version, releases: releasesBetween(all, '', version), upcoming: ahead };
  };
}
