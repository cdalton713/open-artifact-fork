/**
 * Preloaded by `npm test` (`node --import ./scripts/test-env.mjs --test …`): what every test process must have set
 * before it runs, whatever package it is in.
 *
 * `OPEN_ARTIFACT_HOME_WORKSPACE`: the person's Open Artifact folder (`homeWorkspace`), where a session's artifacts go
 * when nothing says otherwise. A test that starts a daemon without naming one would write into the real
 * `~/OpenArtifact`; here it is a temporary folder, removed when the run ends.
 *
 * `OPEN_ARTIFACT_APP_HOME`: see below.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// `OPEN_ARTIFACT_APP_HOME`: where a profile's `nudge` and `start` look for an agent app's program and the files it
// writes while it runs (`~/…`). Left at the real home, a daemon under test would offer, wake or start a session of an
// app that happens to run on this computer; here it is a temporary folder with no app in it.
if (!process.env.OPEN_ARTIFACT_APP_HOME) {
  const dir = mkdtempSync(join(tmpdir(), 'open-artifact-app-home-'));
  process.env.OPEN_ARTIFACT_APP_HOME = dir;
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
}

// `OPEN_ARTIFACT_PASEO`, `OPEN_ARTIFACT_ORCA`: the command lines of Paseo and Orca, apps that host several agents,
// which a daemon offers to start a session in. `off` here: a daemon under test does not look for them (a test that
// needs one gives the daemon its own stand-in).
process.env.OPEN_ARTIFACT_PASEO ??= 'off';
process.env.OPEN_ARTIFACT_ORCA ??= 'off';

if (!process.env.OPEN_ARTIFACT_HOME_WORKSPACE) {
  const dir = mkdtempSync(join(tmpdir(), 'open-artifact-home-workspace-'));
  process.env.OPEN_ARTIFACT_HOME_WORKSPACE = dir;
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
}
