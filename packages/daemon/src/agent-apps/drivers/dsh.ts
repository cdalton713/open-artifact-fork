/**
 * DeepSeek Harness: its plugin is the npm package `dsh-open-artifacts` (before 0.23, `dsh-open-artifact`) in a profile.
 * The app's Plugins → Add plugin and the command line inside the app,
 * `DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh plugin --profile desktop add|remove <package>`, do the
 * same: the app's own pnpm in the profile's folder, its compatibility check, under the profile's lock, put back when it
 * fails. An install or an update runs `add dsh-open-artifacts@<version carried here>`; an uninstall `remove
 * dsh-open-artifacts`; the old name `remove dsh-open-artifact`. A `dsh` on PATH is not used: one that is not the app's
 * refuses the desktop profile (`programInPlacesOnly`).
 *
 * That command line says to quit the app fully first (and refuses a desktop profile the app never made): an action finds
 * the app's own process (`ps`, the app's executable with no arguments) and stops with `app_running` while it runs.
 * Measured with DeepSeek Harness in a throwaway `DSH_HOME` (macOS): `add` of another version replaces the dependency;
 * `remove` of a package the profile does not have exits 1 (tolerated).
 *
 * Each profile is `<DSH_HOME or ~/.dsh>/profiles/<profile>/` with a `package.json` whose `dependencies` name the
 * package: a version range (from npm; the installed version is `node_modules/<package>/package.json`'s), or
 * `link:<folder>` (a checkout, state `dev`, never changed here). The desktop profile is looked at first, and an action
 * works on the profile the package was found in (else `desktop`).
 */

import { readdirSync } from 'node:fs';
import { join, posix } from 'node:path';
import type { AgentsContext } from '../context.ts';
import { expandTilde } from '../context.ts';
import { nothingFound, type AgentDriver, type Detection, type FoundPlugin, type StepIo } from '../driver.ts';
import { AgentsError } from '../errors.ts';
import { findBundle } from '../programs.ts';
import { dependencyAt, engineStep } from './shared.ts';

const TITLE = 'DeepSeek Harness';
const BUNDLE = 'DeepSeek Harness.app';
const PACKAGE = 'dsh-open-artifacts';
const LEGACY_PACKAGE = 'dsh-open-artifact';
const DESKTOP = 'desktop';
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

/** Stops while the app runs: its command line says to quit it fully first (its own process: its executable, alone). */
async function quitFirst(io: StepIo): Promise<void> {
  if (io.ctx.platform !== 'darwin') return;
  const bundle = /^(.*\.app)\/Contents\/Resources\/runtime\/cli\/bin\/dsh$/.exec(io.cli)?.[1] ?? findBundle(io.ctx, [BUNDLE]);
  if (!bundle) return;
  const executable = posix.join(bundle, 'Contents', 'MacOS', 'DeepSeek Harness');
  const ps = await io.ctx.exec('/bin/ps', ['-axo', 'args='], { env: { PATH: '/usr/bin:/bin' }, timeoutMs: 5000 });
  if (ps.code === 0 && ps.stdout.split(/\r?\n/).some((line) => line.trim() === executable)) {
    throw new AgentsError('app_running', { title: TITLE }, 'Quit DeepSeek Harness (DeepSeek Harness → Quit), then run again.');
  }
}

/** Adds the package at the version carried here, in the profile that has it (else the desktop one). */
async function add(io: StepIo, label: 'step-plugin-install' | 'step-plugin-update'): Promise<void> {
  await quitFirst(io);
  const profile = found(io.ctx, PACKAGE)?.profile ?? DESKTOP;
  await io.run(label, ['plugin', '--profile', profile, 'add', `${PACKAGE}@${io.ctx.version}`]);
}

/** Removes `name` from the profile that has it. */
async function remove(io: StepIo, name: string): Promise<void> {
  const where = found(io.ctx, name);
  if (!where) return;
  await quitFirst(io);
  await io.run(name === PACKAGE ? 'step-plugin-uninstall' : 'step-legacy-uninstall', ['plugin', '--profile', where.profile, 'remove', name], { tolerate: true });
}

export const dsh: AgentDriver = {
  id: 'dsh',
  title: TITLE,
  method: 'cli',
  program: 'dsh',
  programPlaces: (ctx) => (ctx.platform === 'darwin' ? ctx.appDirs.map((dir) => posix.join(dir, BUNDLE, ...CLI)) : []),
  programInPlacesOnly: true,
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
  next: { install: ['dsh-open'], uninstall: ['dsh-open'], 'remove-legacy': ['dsh-open'] },
  guide: (_ctx, status) => {
    const { state, path } = status.plugin;
    if (state === 'dev') return [{ code: 'guide-dev-link', args: { path: path ?? '' }, ...(path ? { path } : {}) }];
    const steps: ReturnType<AgentDriver['guide']> = [...engineStep(dsh.id, status), { code: 'guide-dsh-open-plugins' }];
    if (state === 'outdated' || state === 'broken') steps.push({ code: 'guide-dsh-update-plugin', args: { package: PACKAGE } });
    else steps.push({ code: 'guide-dsh-add-plugin', args: { package: PACKAGE } });
    if (status.plugin.legacy) steps.push({ code: 'guide-dsh-remove-legacy', args: { package: LEGACY_PACKAGE } });
    steps.push({ code: 'guide-restart-app', args: { title: status.title } });
    return steps;
  },
};
