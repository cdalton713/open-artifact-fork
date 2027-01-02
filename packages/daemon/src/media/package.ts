/**
 * The provider package (`@openartifactsai/media-providers`): the command that talks to the vendors a person picks by
 * name (`provider` sources). No vendor code is in the daemon: it runs this package's command as it runs any command
 * source. Where it is, first found wins:
 *
 * 1. `$OPEN_ARTIFACTS_MEDIA_PROVIDERS`: its folder, or its entry file (another copy, for a test or a developer);
 * 2. beside the runtime: `<runtime>/media-providers/`, the copy the Desktop app's runtime carries;
 * 3. this checkout: `dist/media-providers/`, else the package's sources (development);
 * 4. the cache: `$XDG_CACHE_HOME/open-artifacts/media/<version>/` (`~/.cache/...`), where a command-line install
 *    downloads it from the npm registry on first use ({@link installProviders}), and a runtime update puts the new
 *    version's ahead of that for a person who has used it, or whose runtime carried it ({@link cacheProviders}).
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OpenArtifactsError, type MediaPackageState } from '@openartifactsai/protocol';
import { fetchPackument, get, npmRegistryUrl, readBody, readTarball, verifyIntegrity, writeEntries } from '../runtime-download.ts';

/** The package's name on the registry. */
export const MEDIA_PROVIDERS_PACKAGE = '@openartifactsai/media-providers';
/** The variable that points at it. */
export const MEDIA_PROVIDERS_VARIABLE = 'OPEN_ARTIFACTS_MEDIA_PROVIDERS';
/** The built entry's file name. */
const ENTRY = 'media.mjs';
const MAX_TARBALL = 32 << 20;

/** Where the package was found. */
export interface ProvidersFound {
  /** The script to run with Node. */
  entry: string;
  version: string;
  from: NonNullable<MediaPackageState['from']>;
}

/** The daemon's own version (the package of the same version is the one downloaded). */
function ownVersion(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const candidate of [join(here, 'runtime.json'), join(here, '..', 'runtime.json'), join(here, '..', '..', 'package.json'), join(here, '..', '..', '..', 'package.json')]) {
    try {
      const json = JSON.parse(readFileSync(candidate, 'utf8')) as { version?: unknown; name?: unknown };
      if (typeof json.version === 'string' && (candidate.endsWith('runtime.json') || json.name === '@openartifactsai/daemon')) return json.version;
    } catch {
      // next
    }
  }
  return '0.0.0';
}

let version: string | null = null;
/** The version of the package this daemon uses. */
export function providersVersion(): string {
  return (version ??= ownVersion());
}

/** The cache folder of the downloaded package. */
export function providersCache(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_CACHE_HOME && env.XDG_CACHE_HOME.trim() ? env.XDG_CACHE_HOME : join(env.HOME || homedir(), '.cache');
  return join(base, 'open-artifacts', 'media');
}

/** A folder or file holding the package: its entry and version, or null. */
function entryIn(path: string): { entry: string; version: string } | null {
  const candidates = path.endsWith('.mjs') || path.endsWith('.ts') || path.endsWith('.js') ? [path] : [join(path, ENTRY), join(path, 'package', ENTRY), join(path, 'src', 'bin.ts')];
  for (const entry of candidates) {
    if (!existsSync(entry)) continue;
    let found = providersVersion();
    for (const pkg of [join(dirname(entry), 'package.json'), join(dirname(entry), '..', 'package.json')]) {
      try {
        const json = JSON.parse(readFileSync(pkg, 'utf8')) as { name?: unknown; version?: unknown };
        if (json.name === MEDIA_PROVIDERS_PACKAGE && typeof json.version === 'string') {
          found = json.version;
          break;
        }
      } catch {
        // next
      }
    }
    return { entry, version: found };
  }
  return null;
}

/** Where the package is now, or null (nothing is downloaded here). */
export function findProviders(env: NodeJS.ProcessEnv = process.env): ProvidersFound | null {
  const named = env[MEDIA_PROVIDERS_VARIABLE]?.trim();
  if (named) {
    const found = entryIn(resolve(named));
    if (found) return { ...found, from: 'env' };
  }
  const here = dirname(fileURLToPath(import.meta.url));
  // The runtime's vendor/ (bundled) or packages/daemon/src/media (sources): the folders that may hold it beside. The
  // Desktop app's runtime carries it in its own folder (apps/desktop/scripts/build-runtime.ts): vendor/../media-providers.
  const bundled = [join(here, '..', 'media-providers'), join(here, '..', '..', 'media-providers'), join(here, '..', '..', '..', 'media-providers')];
  for (const dir of bundled) {
    const found = existsSync(join(dir, ENTRY)) ? entryIn(dir) : null;
    if (found) return { ...found, from: 'bundled' };
  }
  const checkouts = [join(here, '..', '..', '..', 'dist', 'media-providers'), join(here, '..', '..', '..', '..', 'dist', 'media-providers'), join(here, '..', '..', '..', 'media-providers')];
  for (const dir of checkouts) {
    const found = entryIn(dir);
    if (found) return { ...found, from: 'development' };
  }
  const cached = entryIn(join(providersCache(env), providersVersion()));
  if (cached) return { ...cached, from: 'cache' };
  return null;
}

/** The package's state as the routes say it. */
export function providersState(env: NodeJS.ProcessEnv = process.env): MediaPackageState {
  const found = findProviders(env);
  if (found) return { available: true, version: found.version, from: found.from };
  return { available: false, reason: `Not downloaded yet: it comes from the npm registry (${MEDIA_PROVIDERS_PACKAGE}@${providersVersion()}) the first time a source of it runs.` };
}

const downloading = new Map<string, Promise<ProvidersFound>>();

/** Downloads one version of the package into the cache (checked against the registry's sha512). One download of it at a time. */
function downloadProviders(wanted: string, registry: string, env: NodeJS.ProcessEnv): Promise<ProvidersFound> {
  const root = providersCache(env);
  const dest = join(root, wanted);
  const running = downloading.get(dest);
  if (running) return running;
  const started = (async () => {
    const packument = await fetchPackument(registry, MEDIA_PROVIDERS_PACKAGE);
    const manifest = packument.versions?.[wanted];
    if (!manifest?.dist?.tarball) {
      throw new OpenArtifactsError('not_found', `${MEDIA_PROVIDERS_PACKAGE}@${wanted} is not on ${new URL(registry).origin}.`, {
        fix: `Use a source that runs your own program (open-artifacts media add <name> --command …), or point ${MEDIA_PROVIDERS_VARIABLE} at a copy of the package.`,
      });
    }
    const response = await get(manifest.dist.tarball, 'application/octet-stream', 60_000);
    const data = await readBody(response, MAX_TARBALL, 'The media providers package');
    verifyIntegrity(data, manifest.dist.integrity);
    const staging = join(root, `.staging-${process.pid}-${Date.now()}`);
    try {
      writeEntries(readTarball(data), staging);
      mkdirSync(root, { recursive: true });
      rmSync(dest, { recursive: true, force: true });
      renameSync(staging, dest);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
    const now = entryIn(dest);
    if (!now) throw new OpenArtifactsError('bad_archive', `${MEDIA_PROVIDERS_PACKAGE}@${wanted} has no ${ENTRY}.`);
    return { ...now, from: 'cache' as const };
  })().finally(() => {
    downloading.delete(dest);
  });
  downloading.set(dest, started);
  return started;
}

/**
 * Downloads the package of this daemon's version from the npm registry into the cache (checked against the registry's
 * sha512), unless it is there already. One download at a time.
 */
export function installProviders(env: NodeJS.ProcessEnv = process.env): Promise<ProvidersFound> {
  const found = findProviders(env);
  if (found) return Promise.resolve(found);
  return downloadProviders(providersVersion(), npmRegistryUrl(env, env.OPEN_ARTIFACTS_REGISTRY), env);
}

/**
 * Whether the person gains from having the package before its first use: they have used it (some version is in the
 * cache), or one of the runtime folders here carries it. An update from npm carries none, so without it the first
 * picture or voice after the update would wait for a download it never waited for before.
 */
export function providersExpected(runtimes: readonly string[], env: NodeJS.ProcessEnv = process.env): boolean {
  if (runtimes.some((dir) => existsSync(join(dir, 'media-providers', ENTRY)))) return true;
  try {
    const root = providersCache(env);
    return readdirSync(root).some((name) => !name.startsWith('.') && !!entryIn(join(root, name)));
  } catch {
    return false;
  }
}

/** Puts the package of runtime version `wanted` in the cache, unless it is there. */
export async function cacheProviders(wanted: string, registry: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  if (!entryIn(join(providersCache(env), wanted))) await downloadProviders(wanted, registry, env);
}
