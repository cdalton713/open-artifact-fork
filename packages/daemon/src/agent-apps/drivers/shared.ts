/**
 * What the drivers share: telling the managed folder from another, reading a plugin folder into a {@link FoundPlugin},
 * and registering a marketplace only when it is not already this one.
 */

import { join } from 'node:path';
import { agentPluginsOf, samePath } from '../../paths.ts';
import type { AgentGuide, AgentPluginSource } from '../contract.ts';
import type { AgentsContext } from '../context.ts';
import type { FoundPlugin, StepIo } from '../driver.ts';
import { isLink, present, readPluginFolder } from '../files.ts';

/** `<home>/agent-plugins`. */
export const managedRoot = (ctx: AgentsContext): string => agentPluginsOf(ctx.home);

/** Whether `path` is the managed folder, or (with `sub`) the folder of that name in it. */
export function isManaged(ctx: AgentsContext, path: string, sub?: string): boolean {
  return samePath(path, sub ? join(managedRoot(ctx), sub) : managedRoot(ctx));
}

/** A local folder's source: the managed one, or another. */
export const folderSource = (ctx: AgentsContext, path: string, sub?: string): AgentPluginSource => (isManaged(ctx, path, sub) ? 'managed' : 'directory');

/**
 * The plugin in `dir` (its manifest at `manifest`), with what it says, or what is wrong: the folder gone, the manifest
 * unreadable, or its manifest and its runtime disagreeing. `version` is the registry's when the app keeps one.
 */
export function pluginAt(dir: string, manifest: string, source: AgentPluginSource, version: string | null = null): FoundPlugin {
  if (!present(dir)) return { version, path: dir, source, problem: { code: 'broken-folder-missing', args: { path: dir } } };
  const found = readPluginFolder(dir, manifest);
  const dev = isLink(dir);
  if (!found.readable) return { version, path: dir, source, ...(dev ? { dev } : {}), problem: { code: 'broken-manifest-unreadable', args: { path: join(dir, manifest) } } };
  const plugin: FoundPlugin = { version: found.version ?? version, path: dir, source, ...(dev ? { dev } : {}) };
  if (found.version && found.runtime && found.version !== found.runtime) {
    plugin.problem = { code: 'broken-version-mismatch', args: { manifest: found.version, runtime: found.runtime } };
  }
  return plugin;
}

/**
 * Registers the managed folder as the marketplace `name`, unless it already is: `registered` is where the app says
 * that name points now (`null`: not registered). Another folder is removed first (the person agreed: `--replace`;
 * the engine refused otherwise) unless the app repoints by itself (`repoints`).
 */
export async function ensureMarketplace(
  io: StepIo,
  options: { name: string; registered: string | null; add: string[]; remove: string[]; repoints?: boolean },
): Promise<void> {
  if (options.registered && samePath(options.registered, io.managed)) return;
  if (options.registered && !options.repoints) await io.run('step-marketplace-remove', options.remove);
  await io.run('step-marketplace-add', options.add);
}

/** The guide steps of an app the engine installs itself: the command, then what it does, by hand. */
export function manualSteps(id: string, commands: string[]): AgentGuide['steps'] {
  return [{ code: 'guide-use-install', args: { command: `open-artifacts agents install ${id}` }, command: `open-artifacts agents install ${id}` }, ...commands.map((command) => ({ code: 'guide-run' as const, args: { command }, command }))];
}
