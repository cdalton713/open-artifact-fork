/**
 * Updating a runtime by a delta: the new version is put together from a runtime folder of an earlier one here and a
 * small package, instead of downloading all of `@openartifactsai/cli` (40 MB, of which a release changes little).
 *
 * A delta is a version of the npm package {@link DELTA_PACKAGE} for one pair of runtime versions. It holds `delta.json`
 * ({@link DeltaManifest}: every file of the new version, with its size and sha256) and `delta.bin` (one zstd frame per
 * file that is not the same as before). A file without a frame is copied from the old folder; a frame with a `base` is
 * read with that old file as its dictionary.
 *
 * **Which folder it is made from.** Any runtime of that version on this computer: the running one, the shared ones, the
 * registered ones. Most are not the npm package but another carrier's copy of it: an agent plugin's skill folder has a
 * `SKILL.md` of its own and no `package.json`, Open Artifacts Desktop's has another `package.json` and the Shell's icons
 * as its computer's zlib packed them. Those files always come whole ({@link shippedWhole}), and what a folder has
 * beside the package is not looked at, so all of them serve. Each old file is checked by its sha256 before it is used.
 *
 * **Nothing in a delta is trusted.** The registry's metadata of the new version says its content digest
 * (`openArtifacts.content`, `runtime-content.ts`), over every path, executable bit and sha256. What `delta.json` lists has to
 * have that digest before one file is written, and each file has to have the sha256 listed for it. So a delta that
 * installs at all installs exactly the published version, whoever made it.
 *
 * Whatever goes wrong here is thrown, nothing is left behind, and the caller (`runtime.ts`) downloads the whole package.
 */

import { readFileSync, realpathSync } from 'node:fs';
import { chmod, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import * as zlib from 'node:zlib';
import {
  compareVersions,
  parseVersion,
  readRuntimesFile,
  runtimeInfo,
  sharedRuntimes,
  stagingFolder,
  type OwnRuntime,
} from '@openartifactsai/harness-kit';
import { OpenArtifactsError } from '@openartifactsai/protocol';
import { DELTA_PACKAGE, PACKAGE_JSON, contentDigest, deltaVersion, fileDigest, sha256 } from './runtime-content.ts';
import {
  MAX_UNPACKED,
  RUNTIME_PACKAGE,
  fetchPackageVersion,
  finishInstall,
  get,
  readBody,
  readTarball,
  safeTarPath,
  verifyIntegrity,
  type InstallOptions,
  type PackageVersion,
  type TarEntry,
} from './runtime-download.ts';

/** The largest delta downloaded, and the most it may unpack to (its frames are packed already). */
const MAX_DELTA = 64 << 20;
const MAX_DELTA_UNPACKED = 128 << 20;
/** The most files a delta may list, and the largest of them. */
const MAX_FILES = 20_000;
const MAX_FILE = 256 << 20;
/** The window frames are made with (2^25: 32 MiB), and the largest one read. */
export const DELTA_WINDOW_LOG = 25;

// ---- the format -----------------------------------------------------------------------------------------------------

/** One file of the new version. */
export interface DeltaFile {
  /** Its path in the package, with `/`. */
  path: string;
  /** Its mode in the package; only whether it is executable counts. */
  mode: number;
  size: number;
  sha256: string;
  /** The old file it is copied from (no `data`), or the dictionary its frame is read with. */
  base?: { path: string; sha256: string };
  /** Its zstd frame in `delta.bin`. */
  data?: { at: number; length: number };
}

/** `delta.json`. */
export interface DeltaManifest {
  schema: 1;
  from: string;
  to: string;
  files: DeltaFile[];
}

/** A delta as read from its package. */
export interface RuntimeDelta {
  manifest: DeltaManifest;
  /** `delta.bin`. */
  bin: Buffer;
}

/** Whether a mode says the file is executable. */
export const isExecutable = (mode: number): boolean => (mode & 0o111) !== 0;

/**
 * Whether a file always comes whole: carriers of the same version have their own (see above). Those at the root of the
 * package (`package.json`, `README.md`, `SKILL.md`, the license), and the Shell's icons, which the build draws.
 */
export const shippedWhole = (path: string): boolean => !path.includes('/') || /^vendor\/shell\/pwa\/[^/]+\.png$/.test(path);

const refuse = (why: string): never => {
  throw new OpenArtifactsError('bad_archive', `The delta ${why}.`);
};

const isDigest = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const isCount = (value: unknown, most: number): value is number => Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= most;

/** A path of a delta, refused unless it is written exactly as the plain path it stands for. */
function deltaPath(raw: unknown): string {
  if (typeof raw !== 'string' || !raw || raw.length > 1024) return refuse('has a path that is none');
  const parts = safeTarPath(raw);
  if (parts.join('/') !== raw) return refuse(`has an unsafe path: ${JSON.stringify(raw)}`);
  if (parts.includes('node_modules') || raw === '.install.json') return refuse(`lists what no runtime package holds: ${raw}`);
  return raw;
}

/** What `delta.json` says, checked: throws on anything that is not a delta from `from` to `to` over `bin`. */
export function checkDelta(value: unknown, bin: Buffer, want: { from: string; to: string }): RuntimeDelta {
  const raw = value as Partial<DeltaManifest> | null;
  if (!raw || typeof raw !== 'object' || raw.schema !== 1) return refuse('is of a kind this version does not read');
  if (raw.from !== want.from || raw.to !== want.to) return refuse(`is from ${String(raw.from)} to ${String(raw.to)}, not from ${want.from} to ${want.to}`);
  if (!Array.isArray(raw.files) || !raw.files.length || raw.files.length > MAX_FILES) return refuse('lists no files, or too many');
  const files: DeltaFile[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const entry of raw.files as unknown[]) {
    const file = (entry ?? {}) as Partial<Record<keyof DeltaFile, unknown>>;
    const path = deltaPath(file.path);
    // Two names that are one on a file system without case would write over each other.
    const key = path.normalize('NFC').toLowerCase();
    if (seen.has(key)) return refuse(`lists ${path} twice`);
    seen.add(key);
    if (!isCount(file.mode, 0o7777) || !isCount(file.size, MAX_FILE) || !isDigest(file.sha256)) return refuse(`says nothing sound about ${path}`);
    total += file.size;
    if (total > MAX_UNPACKED) return refuse('unpacks to too much');
    const made: DeltaFile = { path, mode: file.mode, size: file.size, sha256: file.sha256 };
    if (file.base !== undefined) {
      const base = (file.base ?? {}) as Partial<Record<'path' | 'sha256', unknown>>;
      if (!isDigest(base.sha256)) return refuse(`says nothing sound about the old file of ${path}`);
      made.base = { path: deltaPath(base.path), sha256: base.sha256 };
    }
    if (file.data !== undefined) {
      const data = (file.data ?? {}) as Partial<Record<'at' | 'length', unknown>>;
      if (!isCount(data.at, bin.length) || !isCount(data.length, bin.length) || data.at + data.length > bin.length) return refuse(`has no data for ${path} where it says`);
      made.data = { at: data.at, length: data.length };
    } else if (made.base?.sha256 !== made.sha256) return refuse(`does not say where ${path} comes from`);
    files.push(made);
  }
  return { manifest: { schema: 1, from: want.from, to: want.to, files }, bin };
}

/** Reads the package of a delta (its tarball) and checks it is one from `from` to `to`. */
export function readDelta(tarball: Uint8Array, want: { from: string; to: string }): RuntimeDelta {
  const entries = readTarball(tarball, MAX_DELTA_UNPACKED);
  const of = (path: string): TarEntry => entries.find((entry) => entry.path === path && entry.type === 'file') ?? refuse(`has no ${path}`);
  let value: unknown;
  try {
    value = JSON.parse(of('delta.json').data.toString('utf8'));
  } catch (error) {
    if (error instanceof OpenArtifactsError) throw error;
    return refuse('has a delta.json that is not JSON');
  }
  return checkDelta(value, of('delta.bin').data, want);
}

// ---- zstd -----------------------------------------------------------------------------------------------------------

/** A frame that can only be read with this dictionary, which it holds once more. */
const PROBE = Buffer.from('KLUv/SCUZQAAAANAAC+G7Naz3xkC', 'base64');
const PROBE_DICTIONARY = Buffer.from(`${'Open Artifacts runtime delta: a dictionary is honoured. '.repeat(2)}0123456789abcdefghijklmnopqrstuvwxyz`);

/**
 * Whether this Node reads zstd frames with a dictionary. Before 22.19 and 24.6 it has zstd and passes the dictionary
 * over in silence, so it is asked to read a frame, not for its version.
 */
export function readsDeltas(z: Pick<Partial<typeof zlib>, 'zstdDecompressSync'> = zlib): boolean {
  try {
    return !!z.zstdDecompressSync?.(PROBE, { dictionary: PROBE_DICTIONARY }).equals(PROBE_DICTIONARY);
  } catch {
    return false;
  }
}

/** The bytes of a frame, exactly `size` of them. */
function unpack(frame: Buffer, size: number, dictionary: Buffer | undefined, path: string): Buffer {
  try {
    return zlib.zstdDecompressSync(frame, {
      ...(dictionary ? { dictionary } : {}),
      maxOutputLength: Math.max(size, 1),
      params: { [zlib.constants.ZSTD_d_windowLogMax]: DELTA_WINDOW_LOG },
    });
  } catch (error) {
    return refuse(`has data for ${path} that does not unpack: ${(error as Error)?.message ?? error}`);
  }
}

// ---- applying -------------------------------------------------------------------------------------------------------

/** The folder a delta was to be applied to is not what the delta was made from; another one may be. */
export class BaseMismatch extends Error {}

/** What {@link applyDelta} reads from and writes to. */
export interface ApplyOptions {
  /** The content digest of the new version, as the registry's metadata of that version says it. */
  content: string;
  /** A file of the old runtime, or `null` when it has none. */
  read: (path: string) => Promise<Buffer | null>;
  /** Takes a file of the new one; its bytes are checked by then. */
  write: (path: string, executable: boolean, data: Buffer) => Promise<void>;
}

/**
 * Makes the new version out of the old one and a delta. Throws {@link BaseMismatch} when a file of the old runtime is
 * missing or another one, and an `integrity_failed` or `bad_archive` error when the delta is wrong.
 */
export async function applyDelta(delta: RuntimeDelta, options: ApplyOptions): Promise<void> {
  const { files } = delta.manifest;
  const frameOf = (file: DeltaFile): Buffer => delta.bin.subarray(file.data!.at, file.data!.at + file.data!.length);
  const checked = (file: DeltaFile, data: Buffer): Buffer => {
    if (data.length !== file.size || sha256(data) !== file.sha256) throw new OpenArtifactsError('integrity_failed', `${file.path} made from the delta is not the file it lists.`);
    return data;
  };
  // package.json counts in the digest by what it says, so it is read first. It may not say another digest than the
  // registry does: that field is the one thing in the package the digest leaves out.
  const own = files.find((file) => file.path === PACKAGE_JSON);
  if (!own?.data || own.base) return refuse(`has no whole ${PACKAGE_JSON}`);
  const pkg = checked(own, unpack(frameOf(own), own.size, undefined, own.path));
  let digest: string;
  let says: unknown;
  try {
    digest = fileDigest(PACKAGE_JSON, pkg);
    says = (JSON.parse(pkg.toString('utf8')) as { openArtifacts?: { content?: unknown } } | null)?.openArtifacts?.content;
  } catch {
    return refuse(`has a ${PACKAGE_JSON} that is not JSON`);
  }
  const listed = contentDigest(files.map((file) => ({ path: file.path, executable: isExecutable(file.mode), digest: file === own ? digest : file.sha256 })));
  if (listed !== options.content || says !== options.content) throw new OpenArtifactsError('integrity_failed', `The delta does not make ${delta.manifest.to} as the registry describes it.`);
  // From here on the list is the published version's: its paths, modes and digests are what the registry vouches for.
  for (const file of files) {
    if (file === own) {
      await options.write(file.path, isExecutable(file.mode), pkg);
      continue;
    }
    let old: Buffer | undefined;
    if (file.base) {
      const found = await options.read(file.base.path);
      if (!found) throw new BaseMismatch(`it has no ${file.base.path}`);
      if (sha256(found) !== file.base.sha256) throw new BaseMismatch(`its ${file.base.path} is not the one of ${delta.manifest.from}`);
      old = found;
    }
    const data = file.data ? checked(file, unpack(frameOf(file), file.size, old, file.path)) : checked(file, old!);
    await options.write(file.path, isExecutable(file.mode), data);
  }
}

/** Reads the files of a runtime folder: plain files only, `null` for anything else. */
function folderReader(dir: string): ApplyOptions['read'] {
  return async (path) => {
    const file = join(dir, ...path.split('/'));
    try {
      const stat = await lstat(file);
      return stat.isFile() && stat.size <= MAX_FILE ? await readFile(file) : null;
    } catch {
      return null;
    }
  };
}

/** Writes the files of a new, empty folder. */
function folderWriter(dir: string): ApplyOptions['write'] {
  const made = new Set<string>();
  return async (path, executable, data) => {
    const file = join(dir, ...safeTarPath(path));
    const parent = dirname(file);
    if (!made.has(parent)) {
      await mkdir(parent, { recursive: true, mode: 0o755 });
      made.add(parent);
    }
    const mode = executable ? 0o755 : 0o644;
    // `wx`: no file of the package takes the place of another.
    await writeFile(file, data, { mode, flag: 'wx' });
    await chmod(file, mode);
  };
}

// ---- which delta, and from where ------------------------------------------------------------------------------------

/** Every runtime folder on this computer that this home knows, each once: the caller's own, the shared, the registered. */
export function runtimeFolders(home: string, own?: OwnRuntime): string[] {
  const seen = new Set<string>();
  const real = (dir: string): string => {
    try {
      return realpathSync(dir);
    } catch {
      return resolve(dir);
    }
  };
  return [own?.dir, ...sharedRuntimes(home).map((runtime) => runtime.dir), ...readRuntimesFile(home).runtimes.map((runtime) => runtime.dir)].filter((dir): dir is string => {
    if (!dir) return false;
    const key = real(dir);
    return !seen.has(key) && !!seen.add(key);
  });
}

/** The name a folder's `package.json` says, or `null` (an agent plugin's skill folder has none). */
function packageNameOf(dir: string): unknown {
  try {
    return (JSON.parse(readFileSync(join(dir, PACKAGE_JSON), 'utf8')) as { name?: unknown } | null)?.name ?? null;
  } catch {
    return null;
  }
}

/** A delta this computer can use. */
export interface DeltaPlan {
  /** The version it is made from. */
  from: string;
  /** About how many bytes it is. */
  size: number;
  /** The folders of that version here, in the order they are tried. */
  bases: string[];
}

/**
 * The delta to `manifest`'s version that fits a runtime here, the smallest when several do, or `null`: none was
 * published for a version here, or this Node cannot read one.
 *
 * Two kinds of runtime folders are known not to hold the package's files and do not count: one packaged with only some
 * built-in types, and a plugin that is its own npm package with the runtime inside (the DeepSeek Harness plugin).
 */
export function planDelta(manifest: PackageVersion, options: { home: string; own?: OwnRuntime; readable?: boolean }): DeltaPlan | null {
  const { content, deltas } = manifest.openArtifacts ?? {};
  if (!isDigest(content) || !deltas || typeof deltas !== 'object' || !(options.readable ?? readsDeltas())) return null;
  const bases = new Map<string, string[]>();
  for (const dir of runtimeFolders(options.home, options.own)) {
    const info = runtimeInfo(dir);
    if (!info?.version || info.types) continue;
    const name = packageNameOf(dir);
    if (name !== null && name !== RUNTIME_PACKAGE) continue;
    bases.set(info.version, [...(bases.get(info.version) ?? []), dir]);
  }
  let best: DeltaPlan | null = null;
  for (const [from, size] of Object.entries(deltas as Record<string, unknown>)) {
    const dirs = parseVersion(from) ? bases.get(from) : undefined;
    if (!dirs || !isCount(size, MAX_DELTA) || !size) continue;
    if (!best || size < best.size || (size === best.size && compareVersions(from, best.from) > 0)) best = { from, size, bases: dirs };
  }
  return best;
}

// ---- installing -----------------------------------------------------------------------------------------------------

/**
 * Installs one version of the runtime by a delta ({@link planDelta}'s) and returns its folder, `<home>/runtime/<version>/`.
 * Downloads the delta's package, checks it, and applies it to the first folder of the old version that has every file it
 * needs. Throws when none has, or when any step fails; nothing is left behind.
 */
export async function installDelta(manifest: PackageVersion, registry: string, plan: DeltaPlan, options: InstallOptions): Promise<string> {
  const to = manifest.version;
  const version = deltaVersion(to, plan.from);
  const described = await fetchPackageVersion(registry, DELTA_PACKAGE, version);
  const tarball = described.dist?.tarball;
  if (!tarball) throw new OpenArtifactsError('not_found', `${DELTA_PACKAGE}@${version} has no tarball in ${registry}.`);
  const response = await get(tarball, 'application/octet-stream', options.timeoutMs ?? 120_000);
  const data = await readBody(response, MAX_DELTA, 'The delta', options.progress);
  verifyIntegrity(data, described.dist!.integrity);
  const delta = readDelta(data, { from: plan.from, to });
  const content = String(manifest.openArtifacts?.content);
  const record = { from: plan.from, version, integrity: String(described.dist!.integrity), bytes: data.length };
  const misses: string[] = [];
  for (const base of plan.bases) {
    const staging = stagingFolder(options.home, to);
    try {
      await applyDelta(delta, { content, read: folderReader(base), write: folderWriter(staging) });
      return finishInstall(staging, manifest, registry, options, record);
    } catch (error) {
      await rm(staging, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
      if (!(error instanceof BaseMismatch)) throw error;
      misses.push(`${base}: ${error.message}`);
    }
  }
  throw new OpenArtifactsError('integrity_failed', `No runtime ${plan.from} here is the published one (${misses.join('; ')}).`);
}
