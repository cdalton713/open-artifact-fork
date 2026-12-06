/**
 * DeepSeek Harness: its plugin is the npm package `dsh-open-artifacts` (before 0.23, `dsh-open-artifact`) in a profile.
 * The app's Plugins → Add plugin and its command line, `dsh plugin --profile <profile> add|remove <package>`, do the
 * same: pnpm in the profile's folder, DSH's compatibility check, under the profile's lock (the app's Plugins page takes
 * it too), put back when it fails. An install or an update runs `add dsh-open-artifacts@<version carried here>`; an
 * uninstall `remove dsh-open-artifacts`; the old name `remove dsh-open-artifact`.
 *
 * There are two command lines, and the app's own is looked at first (`programPlacesFirst`):
 *
 *   - the app's own, `DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh` (`/usr/local/bin/dsh`, when the app
 *     put it there, is a link to it; on Windows the app puts its `resources\runtime\cli\bin` on PATH). It carries the
 *     app's pnpm and is the only one that may change the desktop profile, once the app has made it (else it says to
 *     open the app once). It runs while the app is open.
 *   - npm's `@deepseek-ai/dsh` on PATH, for the command line's own profiles (`dsh web`). It refuses the desktop profile,
 *     makes another profile the first time it adds to it, and needs `pnpm` on PATH (else `cli_not_found`).
 *
 * An action works on the profile the package is in, else the desktop profile with the app's command line and the web
 * profile with npm's; the package in the desktop profile and only npm's command line is `dsh_desktop_profile`. Whether a
 * running app (or `dsh <profile>`) loads the change by itself is not known, so the next step says to start it again.
 * Measured with DeepSeek Harness in a throwaway `DSH_HOME` (macOS): `add` of another version replaces the dependency;
 * `remove` of a package the profile does not have exits 1 (tolerated). npm's command line as `@deepseek-ai/dsh`
 * 0.2.2-rc.5 has it (the app carries the same package), read, not run.
 *
 * Each profile is `<DSH_HOME or ~/.dsh>/profiles/<profile>/` with a `package.json` whose `dependencies` name the
 * package: a version range (from npm; the installed version is `node_modules/<package>/package.json`'s), or
 * `link:<folder>` (a checkout, state `dev`, never changed here). The desktop profile is looked at first.
 */

import { readdirSync, realpathSync } from 'node:fs';
import { join, posix } from 'node:path';
import type { AgentMessage } from '../contract.ts';
import type { AgentsContext } from '../context.ts';
import { expandTilde } from '../context.ts';
import { nothingFound, type AgentDriver, type Detection, type FoundPlugin, type RunOptions, type StepIo } from '../driver.ts';
import { AgentsError } from '../errors.ts';
import { dependencyAt, engineStep } from './shared.ts';

const TITLE = 'DeepSeek Harness';
const BUNDLE = 'DeepSeek Harness.app';
const PACKAGE = 'dsh-open-artifacts';
const LEGACY_PACKAGE = 'dsh-open-artifact';
const DESKTOP = 'desktop';
/** npm's command line's profile for the web UI, where it adds the package. */
const WEB = 'web';
/** The command line inside the `.app`. */
const CLI = ['Contents', 'Resources', 'runtime', 'cli', 'bin', 'dsh'];

const configDir = (ctx: AgentsContext): string => (ctx.env.DSH_HOME?.trim() ? expandTilde(ctx, ctx.env.DSH_HOME.trim()) : join(ctx.userHome, '.dsh'));

/** The profiles' names, the desktop profile first. */
function profiles(ctx: AgentsContext): string[] {
  try {
    const names = readdirSync(join(configDir(ctx), 'profiles')).filter((name) => !name.startsWith('.'));
    return names.sort((a, b) => (a === DESKTOP ? -1 : b === DESKTOP ? 1 : a.localeCompare(b)));
  } catch {
    return [];
  }
}

/** The package `name` in the first profile that depends on it, and that profile. */
function found(ctx: AgentsContext, name: string): { plugin: FoundPlugin; profile: string } | null {
  for (const profile of profiles(ctx)) {
    const plugin = dependencyAt(join(configDir(ctx), 'profiles', profile), name);
    if (plugin) return { plugin, profile };
  }
  return null;
}

function detect(ctx: AgentsContext): Detection {
  const detection = nothingFound();
  detection.current = found(ctx, PACKAGE)?.plugin ?? null;
  detection.legacy = found(ctx, LEGACY_PACKAGE)?.plugin ?? null;
  return detection;
}

/** Whether `cli` is the app's own command line (or a link to it), the one that may change the desktop profile. */
function appsOwn(cli: string): boolean {
  let real = cli;
  try {
    real = realpathSync(cli);
  } catch {
    // as found
  }
  return /[\\/]resources[\\/]runtime[\\/]cli[\\/]bin[\\/]dsh(?:\.cmd)?$/i.test(real);
}

/** The profile `where` the package is, unless only the app's command line may change it. */
function changeable(io: StepIo, where: string): string {
  if (where === DESKTOP && !appsOwn(io.cli)) {
    throw new AgentsError('dsh_desktop_profile', { title: TITLE }, `Use Plugins in ${TITLE}.`);
  }
  return where;
}

/** What to do once the profile changed: start what runs it again. */
const restart = (profile: string): AgentMessage => (profile === DESKTOP ? { code: 'dsh-restart' } : { code: 'dsh-profile-restart', args: { profile } });

/** npm's command line without pnpm on PATH says so (exit 127). */
const pnpmMissing: RunOptions['check'] = (run) =>
  /pnpm was not found/.test(`${run.stderr}\n${run.stdout}`) ? new AgentsError('cli_not_found', { program: 'pnpm' }, 'Install pnpm (npm install -g pnpm), then run again.') : null;

/** Adds the package at the version carried here, in the profile that has it (else the desktop one, or npm's web one). */
async function add(io: StepIo, label: 'step-plugin-install' | 'step-plugin-update'): Promise<void> {
  const where = found(io.ctx, PACKAGE)?.profile;
  const profile = where ? changeable(io, where) : appsOwn(io.cli) ? DESKTOP : WEB;
  await io.run(label, ['plugin', '--profile', profile, 'add', `${PACKAGE}@${io.ctx.version}`], { check: pnpmMissing });
  io.next(restart(profile));
}

/** Removes `name` from the profile that has it. */
async function remove(io: StepIo, name: string): Promise<void> {
  const where = found(io.ctx, name);
  if (!where) return;
  const profile = changeable(io, where.profile);
  await io.run(name === PACKAGE ? 'step-plugin-uninstall' : 'step-legacy-uninstall', ['plugin', '--profile', profile, 'remove', name], { tolerate: true, check: pnpmMissing });
  io.next(restart(profile));
}

export const dsh: AgentDriver = {
  id: 'dsh',
  title: TITLE,
  method: 'cli',
  program: 'dsh',
  programPlaces: (ctx) => (ctx.platform === 'darwin' ? ctx.appDirs.map((dir) => posix.join(dir, BUNDLE, ...CLI)) : []),
  programPlacesFirst: true,
  bundles: [BUNDLE],
  configDir,
  installs: 'npm',
  byHand: true,
  detect,
  cli: {
    install: (io) => add(io, 'step-plugin-install'),
    update: (io) => add(io, 'step-plugin-update'),
    uninstall: (io) => remove(io, PACKAGE),
    removeLegacy: (io) => remove(io, LEGACY_PACKAGE),
    repair: (io) => add(io, 'step-plugin-install'),
    async migrate(io) {
      await add(io, 'step-plugin-install');
      await remove(io, LEGACY_PACKAGE).catch(() => undefined);
    },
  },
  guide: (_ctx, status) => {
    const { state, path } = status.plugin;
    if (state === 'dev') return [{ code: 'guide-dev-link', args: { path: path ?? '' }, ...(path ? { path } : {}) }];
    const steps: ReturnType<AgentDriver['guide']> = [...engineStep(dsh.id, status), { code: 'guide-dsh-open-plugins' }];
    if (state === 'outdated' || state === 'broken') steps.push({ code: 'guide-dsh-update-plugin', args: { package: PACKAGE } });
    else steps.push({ code: 'guide-dsh-add-plugin', args: { package: PACKAGE } });
    if (status.plugin.legacy) steps.push({ code: 'guide-dsh-remove-legacy', args: { package: LEGACY_PACKAGE } });
    steps.push({ code: 'guide-restart-app', args: { title: status.title } });
    const cli = `dsh plugin --profile ${WEB} add ${PACKAGE}`;
    steps.push({ code: 'guide-dsh-cli', args: { command: cli }, command: cli });
    const npx = `npx -p @deepseek-ai/dsh ${cli}`;
    steps.push({ code: 'guide-dsh-npx', args: { command: npx }, command: npx });
    return steps;
  },
};
