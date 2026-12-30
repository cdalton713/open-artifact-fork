// What the end-to-end tests run against, and the throwaway folders they work in.
//
// E2E_DIR       the folder holding the built types: artifact-types/ (default), or a copy of it (run.mjs --dir)
// E2E_BROWSER=0 skip the Chrome checks
// E2E_KEEP=1    keep the temporary folders (their paths are printed)
// OPEN_ARTIFACTS_DOWNLOADS  set to `folder` here unless you set it: see below
// OPEN_ARTIFACTS_GITHUB_API, OPEN_ARTIFACTS_GITHUB_RAW  set to a port nobody listens on unless you set them: see below
// OPEN_ARTIFACTS_HOME_WORKSPACE, OPEN_ARTIFACTS_APP_HOME  empty temporary folders unless you set them: see below
// OPEN_ARTIFACTS_PASEO, OPEN_ARTIFACTS_ORCA, OPEN_ARTIFACTS_APP_LINKS, OPEN_ARTIFACTS_RELEASE_NOTES  `off` unless you set them: see below
// OPEN_ARTIFACTS_STATISTICS  always `off`: see below
// OPEN_ARTIFACTS_BROWSER, OPEN_ARTIFACTS_DESKTOP_LAUNCH  always `none` and `off`: nothing opens on your screen (no-browser.mjs)
//
// These are set here, which every suite imports, rather than in run.mjs: a suite run by hand
// (`node --test e2e/<suite>.test.mjs`) is kept from this computer's own folders, apps and the web as one run there is.
//
// Every type is copied out of the tree into a temporary folder before it runs, as someone who installs the skill
// would have it: outside this repository, so nothing resolves from its node_modules. Each test file gets a server
// state folder of its own (OPEN_ARTIFACTS_TYPE_SERVER_HOME) and a HOME of its own, so it never meets the server you use, nor
// another test file's, and downloads land in a folder the test reads.
//
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { alive } from './http.mjs';
import './no-browser.mjs';

export const e2eRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const repoRoot = path.dirname(e2eRoot);
export const fixtures = path.join(e2eRoot, 'fixtures');
export const target = path.resolve(process.env.E2E_DIR || path.join(repoRoot, 'artifact-types'));
export const browserOff = process.env.E2E_BROWSER === '0';
export const keep = process.env.E2E_KEEP === '1';

// The tests are the person at the computer that runs Open Artifacts, on a machine without a screen too (a container, a
// server): a file a page exports is saved in that computer's Downloads folder, where the tests read it. Without this a
// Shell on such a machine takes its browser for one on another device and hands it the file as a download. A suite that
// tests that case starts its daemon without the variable (shell-away-export.test.mjs).
process.env.OPEN_ARTIFACTS_DOWNLOADS ??= 'folder';

// The official marketplace is in a daemon's settings by default, and its home page reads it (from GitHub) to show its
// templates under the new tiles: no test reaches the real GitHub. A suite that needs one starts its own stand-in
// (lib/fake-github.mjs) and points these at it.
process.env.OPEN_ARTIFACTS_GITHUB_API ??= 'http://127.0.0.1:9/api';
process.env.OPEN_ARTIFACTS_GITHUB_RAW ??= 'http://127.0.0.1:9/raw';
// The suites' own official lists carry no signature; the one about signatures sets its key.
process.env.OPEN_ARTIFACTS_OFFICIAL_KEYS ??= '[]';

// Nor the release notes of a newer runtime on offer, which the library page would ask of the web: `off` asks nowhere.
// The installed version's notes still come from the CHANGELOG.md the daemon carries.
process.env.OPEN_ARTIFACTS_RELEASE_NOTES ??= 'off';

// Nor the anonymous statistics: nothing is counted or sent, and no page shows their notice. The suite that tests them
// (statistics.test.mjs) gives its daemon a server of its own.
process.env.OPEN_ARTIFACTS_STATISTICS = 'off';

/** Folders made for this file's whole process (processDir), removed as it exits: removeTmp in a suite's `after` leaves them. */
const processDirs = [];

/** Sets the variable `name` to a new empty temporary folder, unless it is set. */
function processDir(name, prefix) {
  if (process.env[name]) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  processDirs.push(dir);
  process.env[name] = dir;
}

// The person's Open Artifacts folder (`homeWorkspace`), where a session's artifacts go when nothing says otherwise:
// a temporary one, so no suite writes into the real ~/OpenArtifacts. A suite that tests where artifacts go names its own.
processDir('OPEN_ARTIFACTS_HOME_WORKSPACE', 'open-artifacts-e2e-home-workspace-');

// Nor does a test meet the agent apps of the computer it runs on: a daemon offers, starts and wakes sessions in the ones
// it finds, and a running Antigravity would be offered as "New session in Antigravity" beside a suite's own app. A
// profile's `nudge` and `start` look for an app's program and the files it writes while it runs under `~/`, which is
// OPEN_ARTIFACTS_APP_HOME when it is set: here a folder with no app in it. Paseo's and Orca's command lines, apps that
// host several agents, are not looked for at all. A suite that needs an app gives its daemon a stand-in: an app home of
// its own, or the variable pointed at a script.
processDir('OPEN_ARTIFACTS_APP_HOME', 'open-artifacts-e2e-app-home-');
process.env.OPEN_ARTIFACTS_PASEO ??= 'off';
process.env.OPEN_ARTIFACTS_ORCA ??= 'off';
// Nor is an app installed here opened by its link (`claude://…`, `codex://…`): a suite that tests it names a script.
process.env.OPEN_ARTIFACTS_APP_LINKS ??= 'off';

export const typePath = type => path.join(target, type);

/** false when the type can be tested, else why not (a `describe` skip reason). */
export function skipFor(type) {
  const dir = typePath(type);
  if (!fs.existsSync(path.join(dir, 'SKILL.md'))) return `${type} is not in ${target}`;
  const built = ['scripts/cli.mjs', 'scripts/support.js', 'scripts/editors/design/index.html', 'scripts/editors/design-system/index.html'];
  const missing = built.filter(f => !fs.existsSync(path.join(dir, f)));
  if (missing.length) return `${type} is not built (npm run build): no ${missing.join(', ')}`;
  return false;
}

const made = [];

/** A new empty folder under the system's temp folder (its real path: macOS's /var is /private/var). */
export function tmpDir(label) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `open-artifacts-e2e-${label}-`)));
  made.push(dir);
  return dir;
}

/**
 * End every process started from or for these folders. `open` starts the server detached, so nothing else ends it: one
 * a test did not get as far as recording would outlive its folders. It runs the installed copy's cli.mjs, so its
 * command line names the folder.
 */
function stopServers(dirs) {
  let listing;
  try {
    listing = execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return;
  }
  const pids = [];
  for (const line of listing.split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m && Number(m[1]) !== process.pid && dirs.some(dir => m[2].includes(dir))) pids.push(Number(m[1]));
  }
  const signal = (pid, name) => {
    try {
      process.kill(pid, name);
    } catch {}
  };
  for (const pid of pids) signal(pid, 'SIGTERM');
  // Synchronous, since this also runs while the process exits: the folders must not go while a server still writes to them.
  const end = Date.now() + 2000;
  while (pids.some(alive) && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  for (const pid of pids.filter(alive)) signal(pid, 'SIGKILL');
}

/** Stop what still runs from the folders tmpDir made, and remove them (or print them with E2E_KEEP=1). */
export function removeTmp() {
  const dirs = made.splice(0);
  if (dirs.length) stopServers(dirs);
  for (const dir of dirs) {
    if (keep) console.log(`# kept ${dir}`);
    else fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

// A test file that is signalled (Ctrl-C, `timeout`, node --test cancelling it) runs no `after` hook. SIGKILL can't be
// caught: after one, `pgrep -fl open-artifacts-e2e` finds what is left. The process's own folders go last, once nothing
// started for the file runs any more.
process.on('exit', () => {
  removeTmp();
  for (const dir of processDirs.splice(0)) {
    if (keep) console.log(`# kept ${dir}`);
    else fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});
// `on`, not `once`: node --test passes a signal on, and a second one must not end the process halfway through the clean-up.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(128 + os.constants.signals[signal]));

/** Copy a type folder out of the tree: returns {work, dir}, the copy at <work>/<name>. */
export function install(from, label = path.basename(from)) {
  const work = tmpDir(label);
  const dir = path.join(work, path.basename(from));
  fs.cpSync(from, dir, { recursive: true });
  return { work, dir };
}

/** Copy e2e/fixtures/<name> to `dest`. */
export function copyFixture(name, dest) {
  fs.cpSync(path.join(fixtures, name), dest, { recursive: true });
}
