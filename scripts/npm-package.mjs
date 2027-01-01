/**
 * What the npm packages have in common, for the scripts that stage them (build-npm.mjs, build-deltas.mjs): the fields of
 * every package.json, the license files, and how npm packs a staged folder.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export const REPOSITORY = 'https://github.com/openartifactsai/open-artifacts';

/** The fields every published package.json shares. npm's provenance needs `repository` to be the one that publishes. */
export function common(pkg, directory) {
  return {
    license: pkg.license ?? 'Apache-2.0',
    author: { name: 'openartifactsai', url: 'https://github.com/openartifactsai' },
    homepage: `${REPOSITORY}#readme`,
    repository: { type: 'git', url: `git+${REPOSITORY}.git`, directory },
    bugs: { url: `${REPOSITORY}/issues` },
    publishConfig: { access: 'public' },
  };
}

export function copyLegal(dir) {
  for (const file of ['LICENSE', 'NOTICE']) cpSync(join(ROOT, file), join(dir, file));
}

/** The tarball `npm publish` would send of a staged folder. Asks no registry. */
export function npmPack(dir) {
  const into = mkdtempSync(join(tmpdir(), 'oa-npm-pack-'));
  try {
    // npm is a .cmd on Windows, which only a shell starts, and a shell splits a path at its spaces.
    const windows = process.platform === 'win32';
    const path = (value) => (windows ? `"${value}"` : value);
    const run = spawnSync(windows ? 'npm.cmd' : 'npm', ['pack', path(dir), '--ignore-scripts', '--silent', '--pack-destination', path(into)], { encoding: 'utf8', shell: windows, maxBuffer: 64 << 20 });
    const packed = readdirSync(into).find((name) => name.endsWith('.tgz'));
    if (run.status !== 0 || !packed) throw new Error(`npm pack ${dir} failed: ${run.stderr || run.error?.message || run.status}`);
    return readFileSync(join(into, packed));
  } finally {
    rmSync(into, { recursive: true, force: true });
  }
}
