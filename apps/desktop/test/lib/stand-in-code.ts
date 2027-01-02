/**
 * A tiny app code for a code pack (`test/packaged/code-pack.test.ts` bundles it as a pack's `out/main.mjs`): it does what
 * every code of the app does first (Electron's folders in the home it was given, the single-instance lock), says one line
 * and, by its mode, goes on:
 *
 *   works    says that it works (`CodePacks.confirm`, the app's own) and leaves
 *   silent   leaves without saying so
 *   stays    runs until it is ended
 *   throws   throws while it is imported, after the lock
 */
import { app } from 'electron';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { codePacks } from '../../src/code-pack.ts';
import { resolveProfile } from '../../src/profile.ts';

declare const STAND_IN_MODE: 'works' | 'silent' | 'stays' | 'throws';

const say = (line: string) => console.log(`[stand-in] ${line}`);
const profile = resolveProfile({ argv: process.argv.slice(1), env: process.env, packaged: app.isPackaged });
// Only ever in a test's own folders.
if (!profile.testMode || !profile.paths || profile.problems.length) {
  say(`refused: ${profile.problems.join(' ')}`);
  app.exit(2);
  process.exit(2);
}
for (const dir of Object.values(profile.paths)) mkdirSync(dir, { recursive: true });
app.setPath('userData', profile.paths.userData);
app.setPath('sessionData', profile.paths.sessionData);
app.setAppLogsPath(profile.paths.logs);
app.setPath('crashDumps', profile.paths.crashDumps);
app.setActivationPolicy?.('accessory');
if (!app.requestSingleInstanceLock()) {
  say('handed over');
  app.exit(0);
  process.exit(0);
}
if (STAND_IN_MODE === 'throws') throw new Error('this stand-in throws');

const packs = codePacks({ userData: profile.paths.userData, appDir: app.getAppPath(), log: say });
const loaded = { current: packs.current, around: app.getVersion(), beforeReady: !app.isReady() };
void app.whenReady().then(() => {
  say(`ready ${JSON.stringify(loaded)}`);
  if (STAND_IN_MODE === 'works') packs.confirm();
  if (STAND_IN_MODE !== 'stays') app.exit(0);
});
