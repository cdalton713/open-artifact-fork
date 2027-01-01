// Shared by the desktop updater and the release publisher. Desktop tags are independent of npm's v* tags/Latest.
// The feed file itself is read by the apps up to 0.43.4 only: this app reads the release's manifest
// (`desktop-manifest.ts`) and gives Squirrel a feed it makes from that.
export const UPDATE_REPOSITORY = 'openartifactsai/open-artifacts';
// Not the feed name of before the rename (`desktop-updates-darwin-arm64.json`): a release carries that one too, for the
// apps of before, and it names their ZIP in their repository (`legacy.ts`), which this app's check would refuse.
export const UPDATE_FEED = 'open-artifacts-updates-darwin-arm64.json';
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

export function stableVersion(value: unknown): value is string {
  return typeof value === 'string' && value === value.trim() && stable.test(value) && value.split('.').every(part => Number.isSafeInteger(Number(part)));
}

export function compareVersions(a: string, b: string) {
  if (!stableVersion(a) || !stableVersion(b)) throw new Error('Expected stable desktop versions');
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i]! > right[i]! ? 1 : -1;
  return 0;
}

export function releaseBase(version: string, repository = UPDATE_REPOSITORY) {
  if (!stableVersion(version) || repository !== repository.trim() || !/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('Invalid desktop release');
  return `https://github.com/${repository}/releases/download/desktop-v${version}`;
}

export function updateFeed(version: string, size: number, sha256: string, repository = UPDATE_REPOSITORY) {
  const base = releaseBase(version, repository);
  if (!Number.isSafeInteger(size) || size <= 0 || sha256.length !== 64 || !/^[a-f0-9]{64}$/.test(sha256)) throw new Error('Invalid update ZIP integrity');
  return {
    currentRelease: version,
    releases: [{ version, updateTo: {
      version, name: `Open Artifacts Desktop ${version}`,
      url: `${base}/Open-Artifacts-${version}-darwin-arm64.zip`, size, sha256,
    } }],
  };
}

/** Checks a published feed against its release (the publisher, before it uploads one). */
export function validateFeed(value: unknown, release: { version: string; size: number }, repository = UPDATE_REPOSITORY) {
  const feed = record(value);
  if (feed.currentRelease !== release.version || !Array.isArray(feed.releases) || feed.releases.length !== 1) throw new Error('Update feed version differs');
  const entry = record(feed.releases[0]);
  const update = record(entry.updateTo);
  if (typeof update.sha256 !== 'string') throw new Error('Invalid update ZIP integrity');
  const expected = updateFeed(release.version, release.size, update.sha256, repository);
  if (entry.version !== release.version || update.version !== release.version || update.url !== expected.releases[0]!.updateTo.url ||
      update.size !== release.size || update.delta !== undefined) throw new Error('Update feed ZIP differs');
  return expected;
}
