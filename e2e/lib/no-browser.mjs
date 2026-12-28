// The suites open nothing on the screen of the person who runs them: no tab in their browser, no app of theirs. The
// pages a suite looks at are in the headless Chrome it starts itself (browser.mjs) and closes.
//
// Importing this (target.mjs does, so every suite has it) does two things to the suite's own environment, which what it
// starts inherits:
//
//   1. OPEN_ARTIFACTS_BROWSER=none and OPEN_ARTIFACTS_DESKTOP_LAUNCH=off: the product opens no page by itself.
//   2. `opener/` comes first on PATH: its `open` and `xdg-open` open nothing and write down what they were asked to
//      open. When something did ask, the suite fails as it ends and names the link, so a path of the product that does
//      not heed the variable shows as a failure, not as a tab in someone's browser. (Not on Windows, whose `start` is
//      part of cmd: there the variable alone holds.)
//
// A suite that gives a process an environment of its own, not this process's, adds `quietEnv` to it, and OPENER_DIR
// before the system's folders on its PATH. A test of opening itself names a log of its own in OA_E2E_OPENED
// (quiet.test.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The folder of the stand-ins for the system's opener. */
export const OPENER_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'opener');

/** What a process started with an environment of its own needs besides OPENER_DIR on its PATH. */
export const quietEnv = {
  OPEN_ARTIFACTS_BROWSER: 'none',
  OPEN_ARTIFACTS_DESKTOP_LAUNCH: 'off',
  OA_E2E_OPENED: process.env.OA_E2E_OPENED || path.join(os.tmpdir(), `open-artifacts-e2e-opened-${process.pid}-${Date.now()}.log`),
};
Object.assign(process.env, quietEnv);
if (process.platform !== 'win32') process.env.PATH = [OPENER_DIR, process.env.PATH].filter(Boolean).join(path.delimiter);

/** What the stand-ins were asked to open, one call a line (`log`: a test's own OA_E2E_OPENED). */
export function openedLinks(log = quietEnv.OA_E2E_OPENED) {
  try {
    return fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

process.on('exit', () => {
  const links = openedLinks();
  if (!links.length) return;
  fs.rmSync(quietEnv.OA_E2E_OPENED, { force: true });
  console.error(`e2e: this suite would have opened on the screen of the person running it:\n${links.map(link => `  ${link}`).join('\n')}\nWhat opened it does not heed OPEN_ARTIFACTS_BROWSER=none (see e2e/lib/no-browser.mjs).`);
  process.exitCode = 1;
});
