/**
 * The packaged app's entry (bundled into out/boot.mjs): runs the app's code, `out/main.mjs`, either its own or that of a
 * newer code pack (`code-state.ts` says which). A development run starts `out/main.mjs` itself and never comes here.
 *
 * It is part of the app's `shell` with `code-state.ts`, the only file of the repository it uses: changing what either
 * does makes the next release a whole app for everyone, so nothing that changes with the app belongs here.
 *
 * - The import is awaited: Electron waits for its entry before it is ready, and the app's code has things to do before
 *   that (its folders, the single-instance lock, Chromium's switches).
 * - Whatever goes wrong here, the app's own code runs: it is inside the app's signature and came up before.
 * - A pack that throws while it is imported may have done some of those things already, so the app's own code gets a
 *   process of its own. The start after that one is told by OWN_CODE rather than by the state file, so that a folder
 *   nothing can be written to does not start the app over and over.
 */
import { app } from 'electron';
import { existsSync, lstatSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkSeal, chooseCode, markBad, ownApp, packCodeOf, packDirOf, readPack, readState, runsIn, userDataOf, writeState } from './code-state.ts';

const OWN_CODE = 'OA_DESKTOP_OWN_CODE';
const root = join(import.meta.dirname, '..');
const log = (line: string) => console.log(`[boot] ${line}`);
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const run = (dir: string) => import(pathToFileURL(join(dir, 'out', 'main.mjs')).href);

/** An artifact installed as an app is a copy of this package with that file in it, and keeps the code it was made with. */
function isArtifactApp() {
  try {
    lstatSync(join(process.resourcesPath, 'artifact-app.json'));
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

/** The pack to run, and Electron's folder it is in; null: the app's own code. */
function choose(): { version: string; userData: string } | null {
  const again = process.env[OWN_CODE] !== undefined;
  // Read once: nothing the app starts, itself included, gets it.
  delete process.env[OWN_CODE];
  const own = ownApp(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')));
  const ownCode = (why: string) => {
    log(`the app's own code ${own.version}: ${why}`);
    return null;
  };
  if (own.shell === null) return ownCode('this build takes no code pack');
  if (isArtifactApp()) return ownCode('an artifact installed as an app');
  const userData = userDataOf({ argv: process.argv.slice(1), env: process.env, appData: app.getPath('appData'), name: app.name });
  if (userData === null) return ownCode('a test run with no home');
  if (again) return ownCode('the code pack failed a moment ago');
  const choice = chooseCode({
    own,
    state: readState(userData),
    exists: (version) => existsSync(packDirOf(userData, version)),
    seal: (version) => checkSeal(packDirOf(userData, version), own.requirement),
    read: (version) => readPack(packDirOf(userData, version)),
    handsOver: runsIn(userData),
  });
  // Written before the pack runs, or a pack that takes the whole app down would be tried for ever: with a state that
  // cannot be written, no pack runs.
  if (choice.state) writeState(userData, choice.state);
  if (choice.remove) rmSync(packDirOf(userData, choice.remove), { recursive: true, force: true });
  if (choice.pack === null) return ownCode(choice.why);
  log(`code pack ${choice.pack}: ${choice.why}`);
  return { version: choice.pack, userData };
}

let pack: ReturnType<typeof choose> = null;
try {
  pack = choose();
} catch (error) {
  log(`the app's own code: ${message(error)}`);
}

if (pack) {
  const { version, userData } = pack;
  try {
    await run(packCodeOf(packDirOf(userData, version)));
  } catch (error) {
    log(`code pack ${version} did not start, the app's own code does: ${error instanceof Error ? error.stack : String(error)}`);
    try {
      writeState(userData, markBad(readState(userData), version));
    } catch (failure) {
      log(`code pack ${version} could not be marked: ${message(failure)}`);
    }
    process.env[OWN_CODE] = '1';
    app.relaunch({ args: process.argv.slice(1) });
    app.exit(0);
  }
} else await run(root);
