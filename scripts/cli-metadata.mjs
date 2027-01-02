/**
 * What the published package.json of `@openartifactsai/cli` says about the whole package (`openArtifacts`): `content`, the
 * digest of its files (packages/daemon/src/runtime-content.ts), `size`, and `deltas`, the sizes of the deltas to it. The
 * registry gives all of it with the version's metadata, before anything is downloaded.
 *
 * Needs the workspace's node_modules (the daemon's tar reader), so the release's `build` job runs it and `publish` does not.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { contentOf, treeOf } from '../packages/daemon/src/runtime-delta-build.ts';
import { PACKAGE_JSON, sha256 } from '../packages/daemon/src/runtime-content.ts';
import { readTarball } from '../packages/daemon/src/runtime-download.ts';
import { npmPack } from './npm-package.mjs';

/** The files of the staged package as npm packs them (`treeOf`), and how many bytes its tarball is. */
export function stagedPackage(dir) {
  const tarball = npmPack(dir);
  return { tree: treeOf(readTarball(tarball)), size: tarball.length };
}

/**
 * Sets fields of `openArtifacts` in the staged package.json, and `content` to match, last: the digest counts
 * package.json by everything it says but the digest itself. `tree` is the package as {@link stagedPackage} read it, and
 * has the new package.json afterwards. Returns what package.json says now.
 */
export function describePackage(dir, tree, fields) {
  const file = join(dir, PACKAGE_JSON);
  const set = (openArtifacts) => {
    const pkg = JSON.parse(readFileSync(file, 'utf8'));
    pkg.openArtifacts = { ...pkg.openArtifacts, ...openArtifacts };
    const data = Buffer.from(`${JSON.stringify(pkg, null, 2)}\n`);
    writeFileSync(file, data);
    tree.set(PACKAGE_JSON, { ...tree.get(PACKAGE_JSON), data, sha256: sha256(data) });
    return pkg;
  };
  set(fields);
  return set({ content: contentOf(tree) });
}
