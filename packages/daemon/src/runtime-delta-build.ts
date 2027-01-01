/**
 * Making the deltas `runtime-delta.ts` applies, for a release's build (`scripts/build-deltas.mjs`) and the tests; no part
 * of the daemon. What is made here is read back with the daemon's own reader, and applied with its own code.
 */

import { basename, dirname, extname, join } from 'node:path/posix';
import * as zlib from 'node:zlib';
import { contentDigest, fileDigest, sha256 } from './runtime-content.ts';
import { DELTA_WINDOW_LOG, applyDelta, checkDelta, isExecutable, shippedWhole, type DeltaFile, type DeltaManifest, type RuntimeDelta } from './runtime-delta.ts';
import type { TarEntry } from './runtime-download.ts';

/** One file of a runtime package. */
export interface TreeFile {
  mode: number;
  data: Buffer;
  sha256: string;
}

/** The files of a runtime package, by path. */
export type RuntimeTree = Map<string, TreeFile>;

/** The files of a package as its tarball holds them (`readTarball`): what an install writes. */
export function treeOf(entries: readonly TarEntry[]): RuntimeTree {
  const tree: RuntimeTree = new Map();
  for (const entry of entries) if (entry.type === 'file') tree.set(entry.path, { mode: entry.mode, data: entry.data, sha256: sha256(entry.data) });
  return tree;
}

/** The content digest of a package's files. */
export const contentOf = (tree: RuntimeTree): string =>
  contentDigest([...tree].map(([path, file]) => ({ path, executable: isExecutable(file.mode), digest: fileDigest(path, file.data) })));

/** A file's path without the content hash a bundler put in its name: `index-AbCd1234.js` and `index-Zz_9-xY0.js` are one file. */
const stem = (path: string): string => join(dirname(path), basename(path, extname(path)).replace(/-[A-Za-z0-9_-]{8}$/, '') + extname(path));

/** Packs one file, with the old one as its dictionary when there is one. */
export type Packer = (data: TreeFile, dictionary?: TreeFile) => Promise<Buffer>;

/**
 * A {@link Packer} that packs at most `limit` files at a time (each holds tens of MB while it runs) and each pair of
 * files once, so the deltas from several versions share what did not change between those.
 */
export function packer(limit = 4): Packer {
  const made = new Map<string, Promise<Buffer>>();
  const waiting: Array<() => void> = [];
  let running = 0;
  const run = async (data: Buffer, dictionary: Buffer | undefined): Promise<Buffer> => {
    while (running >= limit) await new Promise<void>((done) => waiting.push(done));
    running++;
    try {
      return await new Promise<Buffer>((done, fail) => {
        const { ZSTD_c_compressionLevel, ZSTD_c_windowLog, ZSTD_c_enableLongDistanceMatching, ZSTD_c_contentSizeFlag } = zlib.constants;
        const params = { [ZSTD_c_compressionLevel]: 19, [ZSTD_c_windowLog]: DELTA_WINDOW_LOG, [ZSTD_c_enableLongDistanceMatching]: 1, [ZSTD_c_contentSizeFlag]: 1 };
        zlib.zstdCompress(data, { ...(dictionary ? { dictionary } : {}), params }, (error, packed) => (error ? fail(error) : done(packed)));
      });
    } finally {
      running--;
      waiting.shift()?.();
    }
  };
  return (data, dictionary) => {
    const key = `${data.sha256}:${dictionary?.sha256 ?? ''}`;
    const packed = made.get(key) ?? run(data.data, dictionary?.data);
    made.set(key, packed);
    return packed;
  };
}

/** What {@link makeDelta} makes a delta of. */
export interface DeltaSource {
  from: string;
  to: string;
  base: RuntimeTree;
  target: RuntimeTree;
}

/** Makes the delta that turns `base` (the package of version `from`) into `target` (of version `to`). */
export async function makeDelta({ from, to, base, target }: DeltaSource, pack: Packer = packer()): Promise<RuntimeDelta> {
  // An old file serves only when a carrier of that version has the same one.
  const usable = [...base].filter(([path]) => !shippedWhole(path));
  const bySum = new Map(usable.map(([path, file]) => [file.sha256, path]));
  const byStem = new Map<string, Array<[string, TreeFile]>>();
  for (const entry of usable) byStem.set(stem(entry[0]), [...(byStem.get(stem(entry[0])) ?? []), entry]);
  const nearest = (path: string, size: number): [string, TreeFile] | undefined => {
    const same = base.get(path);
    if (same) return [path, same];
    return [...(byStem.get(stem(path)) ?? [])].sort((a, b) => Math.abs(a[1].data.length - size) - Math.abs(b[1].data.length - size) || (a[0] < b[0] ? -1 : 1))[0];
  };
  const made = await Promise.all(
    [...target].sort(([a], [b]) => (a < b ? -1 : 1)).map(async ([path, file]): Promise<{ file: DeltaFile; frame?: Buffer }> => {
      const plain: DeltaFile = { path, mode: file.mode, size: file.data.length, sha256: file.sha256 };
      if (shippedWhole(path)) return { file: plain, frame: await pack(file) };
      const copied = base.get(path)?.sha256 === file.sha256 ? path : bySum.get(file.sha256);
      if (copied !== undefined) return { file: { ...plain, base: { path: copied, sha256: file.sha256 } } };
      const old = nearest(path, file.data.length);
      // A dictionary shorter than this is none to zstd.
      if (!old || old[1].data.length <= 64) return { file: plain, frame: await pack(file) };
      return { file: { ...plain, base: { path: old[0], sha256: old[1].sha256 } }, frame: await pack(file, old[1]) };
    }),
  );
  let at = 0;
  const files = made.map(({ file, frame }) => {
    if (!frame) return file;
    const data = { at, length: frame.length };
    at += frame.length;
    return { ...file, data };
  });
  const manifest: DeltaManifest = { schema: 1, from, to, files };
  const bin = Buffer.concat(made.flatMap(({ frame }) => (frame ? [frame] : [])));
  return checkDelta(JSON.parse(JSON.stringify(manifest)), bin, { from, to });
}

/** Applies a delta to the package it was made from, as the daemon does, and throws unless it makes the version of digest `content`. */
export async function proveDelta(delta: RuntimeDelta, base: RuntimeTree, content: string): Promise<void> {
  await applyDelta(delta, { content, read: async (path) => base.get(path)?.data ?? null, write: async () => undefined });
}
