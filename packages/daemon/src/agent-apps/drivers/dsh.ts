/**
 * DeepSeek Harness: its plugin is the npm package `dsh-open-artifacts` (before 0.23, `dsh-open-artifact`), added in the
 * app (Plugins → Add plugin) to a profile, so this only detects it and gives the steps.
 *
 * Each profile is `~/.dsh/profiles/<profile>/` with a `package.json` whose `dependencies` name the package: a version
 * range (from npm; the installed version is `node_modules/<package>/package.json`'s), or `link:<folder>` (a checkout,
 * state `dev`, never changed here).
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentsContext } from '../context.ts';
import { nothingFound, type AgentDriver, type Detection, type FoundPlugin } from '../driver.ts';
import { dependencyAt } from './shared.ts';

const PACKAGE = 'dsh-open-artifacts';
const LEGACY_PACKAGE = 'dsh-open-artifact';

const configDir = (ctx: AgentsContext): string => join(ctx.userHome, '.dsh');

/** The profiles' folders, by name. */
function profiles(ctx: AgentsContext): string[] {
  const dir = join(configDir(ctx), 'profiles');
  try {
    return readdirSync(dir)
      .filter((name) => !name.startsWith('.'))
      .sort()
      .map((name) => join(dir, name));
  } catch {
    return [];
  }
}

/** The package `name` in the first profile that depends on it. */
function found(ctx: AgentsContext, name: string): FoundPlugin | null {
  for (const profile of profiles(ctx)) {
    const plugin = dependencyAt(profile, name);
    if (plugin) return plugin;
  }
  return null;
}

function detect(ctx: AgentsContext): Detection {
  const detection = nothingFound();
  detection.current = found(ctx, PACKAGE);
  detection.legacy = found(ctx, LEGACY_PACKAGE);
  return detection;
}

export const dsh: AgentDriver = {
  id: 'dsh',
  title: 'DeepSeek Harness',
  method: 'guide',
  bundles: ['DeepSeek Harness.app'],
  configDir,
  detect,
  guide: (_ctx, status) => {
    const { state, path } = status.plugin;
    if (state === 'dev') return [{ code: 'guide-dev-link', args: { path: path ?? '' }, ...(path ? { path } : {}) }];
    const steps: ReturnType<AgentDriver['guide']> = [{ code: 'guide-dsh-open-plugins' }];
    if (state === 'outdated' || state === 'broken') steps.push({ code: 'guide-dsh-update-plugin', args: { package: PACKAGE } });
    else steps.push({ code: 'guide-dsh-add-plugin', args: { package: PACKAGE } });
    if (status.plugin.legacy) steps.push({ code: 'guide-dsh-remove-legacy', args: { package: LEGACY_PACKAGE } });
    steps.push({ code: 'guide-restart-app', args: { title: status.title } });
    return steps;
  },
};
