/**
 * The newest Open Artifacts Desktop on GitHub. Desktop is released only when the app itself changed, so its releases lie
 * between many of the runtime's: the list of all releases (megabytes, with every release's notes) is never read. The
 * tags that start with `desktop-v` are asked for (a few KB), then the newest one's release, then its manifest.
 */
import { compareVersions, record, releaseBase, stableVersion, UPDATE_REPOSITORY } from './app-update-feed.ts';
import { codeName, DESKTOP_MANIFEST, fullName, validateManifest, type DesktopManifest } from './desktop-manifest.ts';

const API = `https://api.github.com/repos/${UPDATE_REPOSITORY}`;
const TAG = 'refs/tags/desktop-v';
/** The newest tags looked at: one whose release is still being built, or is a draft, is passed over. */
const TRIES = 3;
const MAX_NOTES = 100_000;

/** Fetches JSON; null for an address that is not there (404). */
export type FetchJson = (url: string, signal: AbortSignal) => Promise<unknown>;

export interface DesktopOffer {
  manifest: DesktopManifest;
  page: string;
  notes: string;
}

export const releasePage = (tag: string) => `https://github.com/${UPDATE_REPOSITORY}/releases/tag/${tag}`;
const notesOf = (release: Record<string, unknown>) => (typeof release.body === 'string' ? release.body.slice(0, MAX_NOTES) : '');

/** The newest published Desktop newer than `current` with everything its manifest names, or null. */
export async function newestDesktop(fetchJson: FetchJson, current: string, signal: AbortSignal): Promise<DesktopOffer | null> {
  const refs = await fetchJson(`${API}/git/matching-refs/tags/desktop-v`, signal);
  if (!Array.isArray(refs)) throw new Error('Invalid GitHub tags response');
  const versions = refs
    .map((ref) => record(ref).ref)
    .flatMap((ref) => (typeof ref === 'string' && ref.startsWith(TAG) ? [ref.slice(TAG.length)] : []))
    .filter((version) => stableVersion(version) && compareVersions(version, current) > 0)
    .sort((a, b) => compareVersions(b, a));
  for (const version of versions.slice(0, TRIES)) {
    const tag = `desktop-v${version}`;
    const release = record(await fetchJson(`${API}/releases/tags/${tag}`, signal));
    if (release.tag_name !== tag || release.draft !== false || release.prerelease !== false) continue;
    const uploaded = new Map((Array.isArray(release.assets) ? release.assets.map(record) : []).filter((a) => a.state === 'uploaded').map((a) => [a.name, a.size]));
    if (!uploaded.has(DESKTOP_MANIFEST)) continue;
    const manifest = validateManifest(await fetchJson(`${releaseBase(version)}/${DESKTOP_MANIFEST}`, signal), version);
    if (uploaded.get(fullName(version)) !== manifest.full.size || (manifest.code && uploaded.get(codeName(version)) !== manifest.code.size))
      throw new Error('Desktop release files differ from its manifest');
    return { manifest, page: releasePage(tag), notes: notesOf(release) };
  }
  return null;
}

/** The release notes of a runtime's version (its own release, `v<version>`); empty when they cannot be read. */
export async function runtimeNotes(fetchJson: FetchJson, version: string, signal: AbortSignal): Promise<string> {
  if (!stableVersion(version)) return '';
  try {
    return notesOf(record(await fetchJson(`${API}/releases/tags/v${version}`, signal)));
  } catch {
    return '';
  }
}
