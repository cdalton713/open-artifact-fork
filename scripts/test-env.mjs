/**
 * Preloaded by `npm test` (`node --import ./scripts/test-env.mjs --test …`): what every test process must have set
 * before it runs, whatever package it is in.
 *
 * `OPEN_ARTIFACTS_HOME_WORKSPACE`: the person's Open Artifacts folder (`homeWorkspace`), where a session's artifacts go
 * when nothing says otherwise. A test that starts a daemon without naming one would write into the real
 * `~/OpenArtifacts`; here it is a temporary folder, removed when the run ends.
 *
 * `OPEN_ARTIFACTS_APP_HOME`, and the variables' names before 0.23: see below.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Our variables by their names before 0.23 (`OPEN_ARTIFACT_*`), from an older plugin's session or a shell profile:
// every process still reads them (harness-kit's `adoptLegacyEnv`), so one would point a test at this computer's own
// home or daemon. A test of them sets them itself.
for (const name of Object.keys(process.env)) if (name.startsWith('OPEN_ARTIFACT_')) delete process.env[name];

// `OPEN_ARTIFACTS_APP_HOME`: where a profile's `nudge` and `start` look for an agent app's program and the files it
// writes while it runs (`~/…`). Left at the real home, a daemon under test would offer, wake or start a session of an
// app that happens to run on this computer; here it is a temporary folder with no app in it.
if (!process.env.OPEN_ARTIFACTS_APP_HOME) {
  const dir = mkdtempSync(join(tmpdir(), 'open-artifacts-app-home-'));
  process.env.OPEN_ARTIFACTS_APP_HOME = dir;
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
}

// `OPEN_ARTIFACTS_PASEO`, `OPEN_ARTIFACTS_ORCA`: the command lines of Paseo and Orca, apps that host several agents,
// which a daemon offers to start a session in. `off` here: a daemon under test does not look for them (a test that
// needs one gives the daemon its own stand-in).
process.env.OPEN_ARTIFACTS_PASEO ??= 'off';
process.env.OPEN_ARTIFACTS_ORCA ??= 'off';
// `OPEN_ARTIFACTS_APP_LINKS`: opening the agent apps installed here by their links (`claude://…`, `codex://…`).
process.env.OPEN_ARTIFACTS_APP_LINKS ??= 'off';
// `OPEN_ARTIFACTS_BROWSER`, `OPEN_ARTIFACTS_DESKTOP_LAUNCH`: no test opens a page in the browser of the person who runs
// it, or starts their Desktop. Set, not defaulted: a test of opening sets them itself.
process.env.OPEN_ARTIFACTS_BROWSER = 'none';
process.env.OPEN_ARTIFACTS_DESKTOP_LAUNCH = 'off';
// Tests never fetch release notes from the web unless a test sets its own source.
process.env.OPEN_ARTIFACTS_RELEASE_NOTES ??= 'off';

// Anonymous statistics (`packages/daemon/src/statistics.ts`) are off: no test counts anything or reaches the service.
// Set, not defaulted: a test of them takes this out and names a server of its own (OPEN_ARTIFACTS_STATISTICS_ENDPOINT).
process.env.OPEN_ARTIFACTS_STATISTICS = 'off';

// `OPEN_ARTIFACTS_LOADING`: when agent apps' sessions get the artifact tools. A test starts from each plugin's default.
delete process.env.OPEN_ARTIFACTS_LOADING;

if (!process.env.OPEN_ARTIFACTS_HOME_WORKSPACE) {
  const dir = mkdtempSync(join(tmpdir(), 'open-artifacts-home-workspace-'));
  process.env.OPEN_ARTIFACTS_HOME_WORKSPACE = dir;
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
}
