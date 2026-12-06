/**
 * Pi: its plugin is the npm package `pi-open-artifacts` (before 0.23, `pi-open-artifact`). An install or an update runs
 * `pi install npm:pi-open-artifacts@<version carried here>` (pinned: Pi's own `pi update` then leaves it, and Open
 * Artifacts moves it with the runtime); an uninstall `pi remove npm:pi-open-artifacts`; the old name `pi remove
 * npm:pi-open-artifact`. Pi fetches the package from npm.
 *
 * Measured with Pi in a throwaway `$PI_CODING_AGENT_DIR`: `pi install` of another version replaces the settings entry
 * (`npm:pi-open-artifacts@0.24.0` becomes `…@0.25.0`) and the package; `pi remove npm:pi-open-artifacts` removes a
 * pinned entry; removing what is not listed exits 1 ("No matching package found"), so it is tolerated.
 *
 * Pi's own files (read from its documentation and bundle): `~/.pi/agent/settings.json` (`$PI_CODING_AGENT_DIR` moves the
 * folder) lists `packages` as strings or `{ "source": … }`: `npm:<name>[@<version>]`, `git:…`, or a local path (relative
 * to the settings file; loaded where it is, never copied: `dev`). An npm package is installed in
 * `<agent folder>/npm/node_modules/<name>`, and its `package.json` has the version. Packages Pi installed under an
 * older layout (in the global npm folder) are not looked for: they show as `broken`.
 */

import { isAbsolute, join, resolve } from 'node:path';
import type { AgentsContext } from '../context.ts';
import { expandTilde } from '../context.ts';
import { nothingFound, type AgentDriver, type Detection, type FoundPlugin } from '../driver.ts';
import { readJsonFile, record, text } from '../files.ts';
import { engineStep, npmPackageAt, runStep } from './shared.ts';

const PACKAGE = 'pi-open-artifacts';
const LEGACY_PACKAGE = 'pi-open-artifact';

const agentDir = (ctx: AgentsContext): string => (ctx.env.PI_CODING_AGENT_DIR?.trim() ? expandTilde(ctx, ctx.env.PI_CODING_AGENT_DIR.trim()) : join(ctx.userHome, '.pi', 'agent'));
const configDir = (ctx: AgentsContext): string => (ctx.env.PI_CODING_AGENT_DIR?.trim() ? agentDir(ctx) : join(ctx.userHome, '.pi'));

/** The sources listed in `settings.json`'s `packages`. */
function sources(ctx: AgentsContext): string[] {
  const list = record(readJsonFile(join(agentDir(ctx), 'settings.json')))?.packages;
  const out: string[] = [];
  for (const entry of Array.isArray(list) ? list : []) {
    const source = text(entry) ?? text(record(entry)?.source);
    if (source) out.push(source);
  }
  return out;
}

/** `npm:<name>@<version>` as its name (no version: `null` when it is not an npm source). */
function npmName(source: string): string | null {
  if (!source.startsWith('npm:')) return null;
  const spec = source.slice('npm:'.length);
  const at = spec.indexOf('@', 1);
  return at > 0 ? spec.slice(0, at) : spec;
}

/** Whether a source is a local path (Pi resolves a relative one from the settings file's folder). */
const isLocal = (source: string): boolean => /^(?:\.{1,2}[\\/]|[\\/]|~[\\/]|[A-Za-z]:[\\/])/.test(source) || source === '.' || source === '..';

/** The plugin named `name` among the settings' packages. */
function found(ctx: AgentsContext, name: string): FoundPlugin | null {
  for (const source of sources(ctx)) {
    if (npmName(source) === name) return npmPackageAt(join(agentDir(ctx), 'npm', 'node_modules', name));
    if (!isLocal(source)) continue;
    const expanded = expandTilde(ctx, source);
    const folder = isAbsolute(expanded) ? expanded : resolve(agentDir(ctx), expanded);
    const manifest = record(readJsonFile(join(folder, 'package.json')));
    if (text(manifest?.name) === name) return { version: text(manifest?.version), path: folder, source: 'directory', dev: true };
  }
  return null;
}

function detect(ctx: AgentsContext): Detection {
  const detection = nothingFound();
  detection.current = found(ctx, PACKAGE);
  detection.legacy = found(ctx, LEGACY_PACKAGE);
  return detection;
}

/** The package pinned to the version carried here. */
const pinned = (ctx: AgentsContext): string => `npm:${PACKAGE}@${ctx.version}`;

export const pi: AgentDriver = {
  id: 'pi',
  title: 'Pi',
  method: 'cli',
  program: 'pi',
  configDir,
  installs: 'npm',
  byHand: true,
  detect,
  cli: {
    install: async (io) => void (await io.run('step-plugin-install', ['install', pinned(io.ctx)])),
    update: async (io) => void (await io.run('step-plugin-update', ['install', pinned(io.ctx)])),
    uninstall: async (io) => void (await io.run('step-plugin-uninstall', ['remove', `npm:${PACKAGE}`], { tolerate: true })),
    removeLegacy: async (io) => void (await io.run('step-legacy-uninstall', ['remove', `npm:${LEGACY_PACKAGE}`], { tolerate: true })),
    // Installing again puts the package back; the new name before the old one goes.
    repair: async (io) => void (await io.run('step-plugin-install', ['install', pinned(io.ctx)])),
    async migrate(io) {
      await io.run('step-plugin-install', ['install', pinned(io.ctx)]);
      await io.run('step-legacy-uninstall', ['remove', `npm:${LEGACY_PACKAGE}`], { tolerate: true });
    },
  },
  next: { install: ['pi-reload'], uninstall: ['pi-reload'], 'remove-legacy': ['pi-reload'] },
  guide: (ctx, status) => {
    const { state, path } = status.plugin;
    if (state === 'dev') return [{ code: 'guide-dev-link', args: { path: path ?? '' }, ...(path ? { path } : {}) }];
    const steps: ReturnType<AgentDriver['guide']> = [...engineStep(pi.id, status)];
    if (state !== 'current' && state !== 'newer') steps.push(runStep(['pi', 'install', pinned(ctx)], ctx.platform));
    if (status.plugin.legacy || state === 'legacy') steps.push(runStep(['pi', 'remove', `npm:${LEGACY_PACKAGE}`], ctx.platform));
    steps.push({ code: 'guide-restart-app', args: { title: status.title } });
    return steps;
  },
};
