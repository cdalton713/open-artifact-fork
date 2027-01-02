/**
 * A fake npm registry on 127.0.0.1 for the runtime update tests (the daemon's own fixture, runtime-fixtures.ts), and a
 * tarball of a newer runtime that really runs: a copy of the runtime this app carries with its version raised. The
 * daemon switches to a newer runtime by itself once nothing is open, so a tarball that only looked like a runtime would
 * leave the app with a daemon that never starts.
 *
 * No test reaches the real registry: `cleanEnv` points OPEN_ARTIFACTS_REGISTRY at a closed loopback port by default.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeDelta, treeOf } from '../../../../packages/daemon/src/runtime-delta-build.ts';
import { readTarball } from '../../../../packages/daemon/src/runtime-download.ts';
import { deltaPackage } from '../../../../packages/daemon/test/runtime-delta-fixtures.ts';
import { describePackage } from '../../../../scripts/cli-metadata.mjs';
import { RUNTIME, windowsTool } from './env.ts';

export { startRegistry } from '../../../../packages/daemon/test/runtime-fixtures.ts';

/** The version of the runtime this app carries. */
export const CARRIED = (JSON.parse(readFileSync(join(RUNTIME, 'package.json'), 'utf8')) as { version: string }).version;

/** A copy of the carried runtime in `dir`, saying `version` everywhere it says its own. */
export function runtimeFolderOf(version: string, dir: string) {
  cpSync(RUNTIME, dir, { recursive: true, verbatimSymlinks: true });
  const swap = (file: string) => writeFileSync(file, readFileSync(file, 'utf8').replaceAll(`"${CARRIED}"`, `"${version}"`));
  swap(join(dir, 'package.json'));
  swap(join(dir, 'vendor', 'runtime.json'));
  swap(join(dir, 'vendor', 'open-artifacts.mjs'));
}

/** A gzipped npm tarball (`package/…`) of {@link runtimeFolderOf}; `finish` may still change the folder. */
export function runtimeTarballOf(version: string, scratch: string, finish: (dir: string) => void = () => {}) {
  const work = mkdtempSync(join(scratch, 'runtime-'));
  const pkg = join(work, 'package');
  try {
    runtimeFolderOf(version, pkg);
    finish(pkg);
    const out = join(work, 'package.tgz');
    if (process.platform === 'win32') {
      // Windows' own bsdtar (`System32\tar.exe`); its entries use `/`, as npm's do.
      execFileSync(windowsTool('tar.exe'), ['-czf', out, '-C', work, 'package'], { windowsHide: true });
    } else {
      // No macOS metadata (AppleDouble files, extended attributes) in the archive.
      execFileSync('/usr/bin/tar', ['--no-mac-metadata', '--no-xattrs', '-czf', out, '-C', work, 'package'], {
        env: { PATH: '/usr/bin:/bin', COPYFILE_DISABLE: '1' },
      });
    }
    return readFileSync(out);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * {@link runtimeTarballOf} as a release publishes it: its package.json says its size and digest, and there is a delta from
 * the runtime the app carries.
 */
export async function runtimeReleaseOf(version: string, scratch: string) {
  const read = (gz: Buffer) => treeOf(readTarball(gz));
  const target = read(runtimeTarballOf(version, scratch));
  let says: Record<string, unknown> = {};
  // About the size of the delta, as in a release: one is listed before the last one is made.
  const tarball = runtimeTarballOf(version, scratch, (dir) => {
    says = describePackage(dir, target, { size: 40_000_000, deltas: { [CARRIED]: 300_000 } }).openArtifacts;
  });
  const delta = await makeDelta({ from: CARRIED, to: version, base: read(runtimeTarballOf(CARRIED, scratch)), target: read(tarball) });
  return { release: { version, tarball, says }, delta: deltaPackage(delta) };
}
