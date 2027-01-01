/**
 * What a Desktop release offers, as the release publishes it beside its files (`open-artifacts-desktop-darwin-arm64.json`):
 * the whole app (Electron, the boot code and a runtime) and, when the app around it did not change, the app's code alone.
 * Shared by the updater and the release publisher.
 *
 * - `shell` names everything outside the code: a code pack runs only in an app with the same one (`code-pack.ts`).
 * - `codeId` names what the code does, without its version or release notes: two releases with the same one need no update.
 * - `minRuntime`: the oldest runtime the code works with. The whole app carries one; the code pack does not.
 * - `importantSince`: an app older than this version is told at once. It stays in later releases, so a person who skips
 *   the release that fixed something still hears of it.
 */
import { compareVersions, record, stableVersion } from './app-update-feed.ts';

export const DESKTOP_MANIFEST = 'open-artifacts-desktop-darwin-arm64.json';
export const fullName = (version: string) => `Open-Artifacts-${version}-darwin-arm64.zip`;
export const codeName = (version: string) => `Open-Artifacts-${version}-darwin-arm64-code.zip`;

export interface ReleaseFile {
  name: string;
  size: number;
  sha256: string;
}
export interface DesktopManifest {
  schema: 1;
  version: string;
  shell: string;
  codeId: string;
  minRuntime: string;
  importantSince: string | null;
  full: ReleaseFile;
  code: ReleaseFile | null;
}

/** The largest code pack taken (it is about 1 MB): a manifest that says more is not one of ours. */
export const MAX_CODE_PACK = 32 * 1024 * 1024;
const ID = /^[a-f0-9]{64}$/;

function file(value: unknown, name: string): ReleaseFile {
  const { name: given, size, sha256 } = record(value);
  if (given !== name || !Number.isSafeInteger(size) || Number(size) <= 0 || typeof sha256 !== 'string' || !ID.test(sha256))
    throw new Error(`Invalid desktop release file: ${name}`);
  return { name, size: Number(size), sha256 };
}

/** The manifest of `version`, checked field by field; the files' names are this module's, never the manifest's own. */
export function validateManifest(value: unknown, version: string): DesktopManifest {
  const m = record(value);
  if (m.schema !== 1 || m.version !== version || !stableVersion(m.version)) throw new Error('Desktop release manifest differs from its release');
  if (typeof m.shell !== 'string' || !ID.test(m.shell) || typeof m.codeId !== 'string' || !ID.test(m.codeId)) throw new Error('Invalid desktop release identity');
  if (!stableVersion(m.minRuntime) || compareVersions(m.minRuntime, version) > 0) throw new Error('Invalid desktop release minRuntime');
  const since = m.importantSince ?? null;
  if (since !== null && (!stableVersion(since) || compareVersions(since, version) > 0)) throw new Error('Invalid desktop release importantSince');
  const code = m.code === null || m.code === undefined ? null : file(m.code, codeName(version));
  if (code && code.size > MAX_CODE_PACK) throw new Error('The desktop code pack is too large');
  return { schema: 1, version, shell: m.shell, codeId: m.codeId, minRuntime: m.minRuntime, importantSince: since, full: file(m.full, fullName(version)), code };
}
