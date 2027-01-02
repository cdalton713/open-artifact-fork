/**
 * What a runtime package holds, as one digest, and what the deltas between two of them are called.
 *
 * `@openartifactsai/cli` says its digest in its own `package.json` (`openArtifacts.content`), so the registry's metadata
 * of a version names every file of it, with its bytes and whether it is executable. A runtime put together here from an
 * older one and a delta (`runtime-delta.ts`) is that version exactly when it has that digest, whoever made the delta.
 * The digest is defined once, here: `scripts/build-npm.mjs` and `scripts/build-deltas.mjs` write it, the daemon checks it.
 *
 * Node built-ins only, and no import by a package's name: the publish job of a release runs the scripts that read this
 * with nothing installed.
 */

import { createHash } from 'node:crypto';

/** The npm package of the deltas: one version per pair of runtime versions ({@link deltaVersion}). */
export const DELTA_PACKAGE = '@openartifactsai/cli-delta';
/** The dist-tag deltas are published under: nobody installs one by hand, so `latest` is not theirs. */
export const DELTA_TAG = 'delta';
/** The npm version of the delta that makes runtime `to` of runtime `from` (`0.44.2-from.0.44.1`). */
export const deltaVersion = (to: string, from: string): string => `${to}-from.${from}`;

/** The one file whose digest is not of its bytes ({@link fileDigest}). */
export const PACKAGE_JSON = 'package.json';

/** What a runtime's `package.json` says about itself beside the Harness API versions (`openArtifacts`). */
export interface RuntimePackageFields {
  protocols?: unknown;
  /** {@link contentDigest} of the package. */
  content?: unknown;
  /** About how many bytes the package's tarball is. */
  size?: unknown;
  /** The versions a delta to this one was made from, each with about how many bytes its tarball is. */
  deltas?: unknown;
  /** A runtime older than this version should not stay as it is. */
  importantSince?: unknown;
  /** What this version needs beside it: the oldest Open Artifacts Desktop that works with it. */
  requires?: unknown;
}

/** One file of a runtime package, as its content digest counts it. */
export interface ContentFile {
  /** Its path in the package, with `/`. */
  path: string;
  executable: boolean;
  /** {@link fileDigest} of it, hex. */
  digest: string;
}

/** The sha256 of `data`, hex. */
export const sha256 = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex');

/** JSON text with the keys of every object in order, so the same value is always the same text. */
function ordered(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(ordered).join(',')}]`;
  if (!value || typeof value !== 'object') return JSON.stringify(value);
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${ordered(object[key])}`)
    .join(',')}}`;
}

/**
 * The digest of one file, hex: the sha256 of its bytes. `package.json` at the root holds the content digest itself, so
 * it counts as its value without `openArtifacts.content`, its keys in order. Throws when it is not JSON.
 */
export function fileDigest(path: string, data: Uint8Array): string {
  if (path !== PACKAGE_JSON) return sha256(data);
  const pkg = JSON.parse(Buffer.from(data).toString('utf8')) as { openArtifacts?: Record<string, unknown> } | null;
  if (pkg && typeof pkg === 'object' && pkg.openArtifacts && typeof pkg.openArtifacts === 'object') delete pkg.openArtifacts.content;
  return sha256(ordered(pkg));
}

/**
 * The digest of a whole package, hex: the sha256 of one `<path>\0<1 when executable, else 0>\0<digest>\n` per file, by
 * path. What is executable is what the package says (the tarball's modes), never a folder's: Windows keeps no such bit.
 */
export function contentDigest(files: Iterable<ContentFile>): string {
  const hash = createHash('sha256');
  for (const { path, executable, digest } of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) hash.update(`${path}\0${executable ? 1 : 0}\0${digest}\n`);
  return hash.digest('hex');
}
