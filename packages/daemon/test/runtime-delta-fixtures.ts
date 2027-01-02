/**
 * Two versions of a small runtime, the delta between them, and the folders the older one is carried in: as npm installs
 * it, as Open Artifacts Desktop carries it, as an agent plugin's skill folder holds it. What differs between those is
 * what differs between the real ones.
 */

import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DELTA_PACKAGE, deltaVersion } from '../src/runtime-content.ts';
import { contentOf, makeDelta, treeOf, type RuntimeTree } from '../src/runtime-delta-build.ts';
import type { DeltaManifest, RuntimeDelta } from '../src/runtime-delta.ts';
import { readTarball } from '../src/runtime-download.ts';
import { tarball, type FakeEntry, type RegistryPackage, type RegistryVersion } from './runtime-fixtures.ts';

/** Bytes that do not pack, the same for the same seed. */
export function noise(seed: string, length: number): Buffer {
  const parts: Buffer[] = [];
  for (let n = 0; n * 64 < length; n++) parts.push(createHash('sha512').update(`${seed}:${n}`).digest());
  return Buffer.concat(parts).subarray(0, length);
}

/** A bundle of many lines, one of which says the version. */
const bundle = (seed: string, version: string): Buffer => Buffer.concat([noise(`${seed}-head`, 40_000), Buffer.from(`\nconst VERSION = "${version}";\n`), noise(`${seed}-tail`, 40_000)]);

/** The files of a version beside its `package.json`. `old`: what the newer version no longer has. */
function filesOf(version: string, newer: boolean): Record<string, Buffer | string> {
  return {
    'README.md': '# the runtime\n',
    'SKILL.md': `The skill, in general (${newer ? 'new' : 'old'}).\n`,
    LICENSE: 'A license.\n',
    'scripts/open-artifacts.mjs': `#!/usr/bin/env node\n// The launcher of a runtime that is none: it says its version and ends.\nconsole.log('runtime ${version}');\n`,
    'vendor/open-artifacts.mjs': bundle('daemon', version),
    'vendor/runtime.json': JSON.stringify({ version, protocols: { min: 1, max: 1 } }, null, 2),
    // Only the hash in its name and a few bytes change.
    [`vendor/shell/assets/index-${newer ? 'Zz_9-xY0' : 'AbCd1234'}.js`]: bundle('shell', version),
    'vendor/shell/assets/fonts.woff2': noise('fonts', 60_000),
    // The same bytes under another name.
    [newer ? 'vendor/type-server/kept.mjs' : 'vendor/type-server/old/kept.mjs']: noise('kept', 20_000),
    'vendor/shell/pwa/icon-192.png': noise('icon as npm has it', 500),
    'vendor/empty.txt': '',
    ...(newer ? { 'vendor/new.txt': 'new in this version\n' } : { 'vendor/gone.txt': 'no longer there\n' }),
  };
}

/** A published version: its files, its tarball and what its `package.json` says. */
export interface Release {
  version: string;
  tree: RuntimeTree;
  tarball: Buffer;
  says: Record<string, unknown>;
}

/** Packs a version whose `package.json` says `says` and its content digest. */
export function release(version: string, options: { newer?: boolean; says?: Record<string, unknown> } = {}): Release {
  const pack = (says: Record<string, unknown>): Buffer =>
    tarball([
      { name: 'package/package.json', data: `${JSON.stringify({ name: '@openartifactsai/cli', version, type: 'module', openArtifacts: { protocols: { min: 1, max: 1 }, ...says } }, null, 2)}\n` },
      ...Object.entries(filesOf(version, !!options.newer)).map(([path, data]): FakeEntry => ({ name: `package/${path}`, data, mode: path.startsWith('scripts/') ? 0o755 : 0o644 })),
    ]);
  const says = { ...options.says, content: contentOf(treeOf(readTarball(pack(options.says ?? {})))) };
  const made = pack(says);
  return { version, tree: treeOf(readTarball(made)), tarball: made, says };
}

/** A release as the fake registry lists it. */
export const listed = (made: Release): RegistryVersion => ({ version: made.version, tarball: made.tarball, says: made.says });

/** The npm package of a delta. */
export function deltaPackage(delta: RuntimeDelta, change: { manifest?: unknown; bin?: Buffer; extra?: FakeEntry[] } = {}): RegistryPackage {
  const { from, to } = delta.manifest;
  const version = deltaVersion(to, from);
  return {
    name: DELTA_PACKAGE,
    version,
    tarball: tarball([
      { name: 'package/package.json', data: JSON.stringify({ name: DELTA_PACKAGE, version }) },
      { name: 'package/delta.json', data: JSON.stringify(change.manifest ?? delta.manifest) },
      { name: 'package/delta.bin', data: change.bin ?? delta.bin },
      ...(change.extra ?? []),
    ]),
  };
}

/** An older and a newer release, the newer listing its delta from the older, and that delta. */
export async function pair(from: string, to: string, says: Record<string, unknown> = {}): Promise<{ older: Release; newer: Release; delta: RuntimeDelta }> {
  const older = release(from);
  const draft = release(to, { newer: true, says });
  const size = deltaPackage(await makeDelta({ from, to, base: older.tree, target: draft.tree })).tarball.length;
  const newer = release(to, { newer: true, says: { ...says, size: draft.tarball.length, deltas: { [from]: size } } });
  return { older, newer, delta: await makeDelta({ from, to, base: older.tree, target: newer.tree }) };
}

/** A copy of a manifest to spoil. */
export const copyOf = (manifest: DeltaManifest): DeltaManifest => JSON.parse(JSON.stringify(manifest)) as DeltaManifest;

/** Writes a release into `dir` as one of its carriers has it. */
export function carry(made: Release, dir: string, as: 'npm' | 'desktop' | 'plugin'): string {
  const own: Record<string, Buffer | string | null> =
    as === 'desktop'
      ? {
          'README.md': null,
          'package.json': JSON.stringify({ name: '@openartifactsai/cli', version: made.version, private: true, openArtifacts: { protocols: { min: 1, max: 1 } } }),
          'vendor/shell/pwa/icon-192.png': noise('icon as Desktop has it', 480),
          'media-providers/media.mjs': '// the media providers\n',
          'media-providers/package.json': JSON.stringify({ name: '@openartifactsai/media-providers', version: made.version }),
        }
      : as === 'plugin'
        ? { 'README.md': null, 'package.json': null, LICENSE: null, 'SKILL.md': 'The skill, for one app.\n' }
        : {};
  const files = new Map<string, Buffer | string | null>([...[...made.tree].map(([path, file]): [string, Buffer] => [path, file.data]), ...Object.entries(own)]);
  for (const [path, data] of files) {
    if (data === null) continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), data);
  }
  return dir;
}
