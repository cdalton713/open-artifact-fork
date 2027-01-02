/**
 * The release notes the page shows (changelog.tsx draws them): whether the version installed brings notes not opened
 * yet (a dot on the version beside the title); what an offered update brings, beside the offer; and every release, in
 * the changelog. Here, without React, so the tests can run it. The notes come from the host ({@link ChangelogReader}).
 *
 * Which version's notes were last seen is kept in localStorage: opening the changelog sees the installed version's. A
 * profile that has no such key yet has the installed version's notes unseen.
 */
import type { ChangelogReader } from './api.ts';
import { releasesBetween, type ReleaseNotes } from './library/changelog.ts';
import { isNewer } from './library/routes.ts';

const SEEN_KEY = 'open-artifacts.changelog.seen';

export interface ChangelogState {
  /** The version installed; empty until the route answered. */
  version: string;
  /** Its notes and the ones before, newest first. */
  releases: ReleaseNotes[];
  /** An offered update's notes, newest first. */
  upcoming: ReleaseNotes[];
  /** The latest version {@link upcoming} was asked for. */
  upcomingFor: string;
  /** The version whose notes were seen; null when none ever was. */
  seen: string | null;
  /** The changelog is open. */
  open: boolean;
}

function readSeen(): string | null {
  try {
    return localStorage.getItem(SEEN_KEY);
  } catch {
    return null;
  }
}

let state: ChangelogState = { version: '', releases: [], upcoming: [], upcomingFor: '', seen: readSeen(), open: false };
const listeners = new Set<() => void>();

function set(patch: Partial<ChangelogState>): void {
  state = { ...state, ...patch };
  for (const listener of [...listeners]) listener();
}

export const subscribeChangelog = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const changelogState = (): ChangelogState => state;

/** Reads the installed version's notes; an answer that does not come changes nothing. */
export async function loadChangelog(read: ChangelogReader): Promise<void> {
  const answer = await read(false);
  if (answer === null) return;
  // Updated since the offer's notes were read: the ones it has now are no longer ahead of it.
  const upcoming = state.upcoming.filter((r) => isNewer(r.version, answer.version));
  set({ version: answer.version, releases: answer.releases, upcoming });
}

/** Reads what the update to `latest` brings, once per version offered. */
export async function loadUpcoming(latest: string, read: ChangelogReader): Promise<void> {
  if (latest === '' || latest === state.upcomingFor) return;
  set({ upcomingFor: latest });
  const answer = await read(true);
  if (answer === null || state.upcomingFor !== latest) {
    if (state.upcomingFor === latest) set({ upcomingFor: '' });
    return;
  }
  set({ version: answer.version, releases: answer.releases, upcoming: answer.upcoming });
}

/** The notes not seen yet: the releases since the one last seen; none once this one is seen. */
export function whatsNew({ version, releases, seen }: Pick<ChangelogState, 'version' | 'releases' | 'seen'>): ReleaseNotes[] {
  if (version === '' || seen === version) return [];
  if (seen === null) return releases.filter((r) => r.version === version);
  // Seen a later one: this is a step back, which has nothing new to say.
  if (isNewer(seen, version)) return [];
  return releasesBetween(releases, seen, version);
}

/** Marks the installed version's notes seen, until the next version. */
export function markSeen(): void {
  const { version } = state;
  if (version === '') return;
  try {
    localStorage.setItem(SEEN_KEY, version);
  } catch {
    // Then the dot shows again next time.
  }
  set({ seen: version });
}

/** Opens the changelog, which sees the installed version's notes. */
export function openChangelog(): void {
  markSeen();
  set({ open: true });
}
export const closeChangelog = () => set({ open: false });
