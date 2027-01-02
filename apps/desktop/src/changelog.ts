/**
 * The release notes the library page shows (its version beside the title, the notes in the update offer and the
 * changelog dialog): for this app where it updates itself (the runtime comes with it), else for the runtime it runs.
 * Which one is `versions`'s (`main.ts`).
 *
 * - The version is the runtime that runs, else, before its status is read, the one the app carries.
 * - The notes come from the CHANGELOG.md the build copies beside the main process (`build.ts`). A runtime newer than
 *   that copy (updated since the app was built, or another runtime in a shared home) has its notes asked for from the
 *   repository at its tag; when none answers, the copy's notes up to that version are shown.
 * - With `upcoming`, the offered runtime's notes are asked for too, from the same place.
 *
 * `OPEN_ARTIFACTS_RELEASE_NOTES` ({@link releaseNotesSources}) says where to ask: `off` asks nowhere (the tests), a URL
 * with `{version}` in it asks only there; unset, the repository.
 */
import { readFileSync } from 'node:fs';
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
export type NotesSources = ((version: string) => string[]) | null;

/** The `OPEN_ARTIFACTS_RELEASE_NOTES` setting read: `off`, a URL with `{version}`, or unset (the repository). */
export function releaseNotesSources(setting: string | undefined): NotesSources {
  const value = setting?.trim() ?? '';
  if (value === 'off') return null;
  if (/^https?:\/\//.test(value) && value.includes('{version}')) return (version) => [value.replaceAll('{version}', version)];
  return repositoryChangelogSources;
}

export interface DesktopChangelogOptions {
  /** The CHANGELOG.md this app carries. */
  file: string;
  /** The runtime that runs (null before its status is read), the one the app carries, and the one offered. */
  versions(): { running: string | null; carried: string; available: string | null };
  sources?: NotesSources;
  fetcher?: NotesFetch;
}

/** Makes the page's changelog reader: `upcoming` asks for the offered runtime's notes too. */
export function desktopChangelog({ file, versions, sources = repositoryChangelogSources, fetcher = fetch }: DesktopChangelogOptions) {
  let carried: ReleaseNotes[] | null = null;
  const remote = new Map<string, ReleaseNotes[]>();

  /** The app's copy, read once; none (a build without it) is no notes. */
  const local = () => {
    if (carried) return carried;
    try {
      carried = parseChangelog(readFileSync(file, 'utf8'));
    } catch {
      carried = [];
    }
    return carried;
  };

  /** A release's notes from the web; what answered is kept, nothing answering is asked again next time. */
  const notesOf = async (version: string) => {
    const kept = remote.get(version);
    if (kept) return kept;
    if (!sources) return [];
    const releases = await fetchReleaseNotes(sources(version), version, fetcher);
    if (releases.length > 0) remote.set(version, releases);
    return releases;
  };

  return async (upcoming: boolean): Promise<ChangelogAnswer> => {
    const { running, carried: carriedVersion, available } = versions();
    const version = running ?? carriedVersion;
    if (!version) return { version: '', releases: [], upcoming: [] };
    let all = local();
    if (!all.some((r) => r.version === version)) {
      const fetched = await notesOf(version);
      if (fetched.length > 0) all = fetched;
    }
    const ahead = upcoming && available && isNewer(available, version) ? releasesBetween(await notesOf(available), version, available) : [];
    return { version, releases: releasesBetween(all, '', version), upcoming: ahead };
  };
}
