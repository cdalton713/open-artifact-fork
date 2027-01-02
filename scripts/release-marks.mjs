/**
 * What a person marks on a release by hand, in scripts/release-marks.json:
 *
 * - `importantSince`: the version below which a runtime should not stay as it is (a security fix, lost data). Everyone
 *   with an older one is told the update is important. It stays until a later release is important in turn.
 * - `minDesktop`: the oldest Open Artifacts Desktop the runtime works with.
 *
 * `null` is no mark. scripts/build-npm.mjs writes them into the published package.json of `@openartifactsai/cli`
 * (`openArtifacts.importantSince`, `openArtifacts.requires.desktop`).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareVersions, isVersion } from './bump-version.mjs';

const FILE = join(dirname(fileURLToPath(import.meta.url)), 'release-marks.json');

/** The marks as `openArtifacts` fields of release `version`. Throws when one is not `null` or a release up to this one. */
export function releaseMarks(version, marks = JSON.parse(readFileSync(FILE, 'utf8'))) {
  const unknown = Object.keys(marks).find((key) => !['importantSince', 'minDesktop'].includes(key));
  if (unknown) throw new Error(`release-marks.json: unknown mark ${unknown}`);
  for (const key of ['importantSince', 'minDesktop']) {
    const mark = marks[key];
    if (mark === null) continue;
    if (typeof mark !== 'string' || !isVersion(mark) || mark.includes('-')) throw new Error(`release-marks.json: ${key} is ${JSON.stringify(mark)}; it has to be null or the version of a release (x.y.z)`);
    if (compareVersions(mark, version) > 0) throw new Error(`release-marks.json: ${key} is ${mark}, newer than this release (${version})`);
  }
  return {
    ...(marks.importantSince ? { importantSince: marks.importantSince } : {}),
    ...(marks.minDesktop ? { requires: { desktop: marks.minDesktop } } : {}),
  };
}
