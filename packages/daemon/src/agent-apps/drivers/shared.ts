/**
 * What the drivers share: telling the managed folder from another, reading a plugin folder into a {@link FoundPlugin},
 * registering a marketplace only when it is not already this one, reading an npm package a `package.json` depends on,
 * and the plugin folder a `guide` app is given (`agents prepare`).
 */

import { isAbsolute, join, resolve } from 'node:path';
import { compareVersions } from '@openartifactsai/harness-kit';
import { agentPluginsOf, samePath, shellWord } from '../../paths.ts';
import type { AgentAppStatus, AgentGuide, AgentPluginSource } from '../contract.ts';
import type { AgentsContext } from '../context.ts';
import type { AgentDriver, FoundPlugin, StepIo } from '../driver.ts';
import { PLUGIN_NAME, isLink, present, readJsonFile, readPluginFolder, record, text, type PluginFolder } from '../files.ts';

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
export function pluginAt(dir: string, manifest: string, source: AgentPluginSource, version: string | null = null, read: (dir: string) => PluginFolder = (folder) => readPluginFolder(folder, manifest)): FoundPlugin {
  if (!present(dir)) return { version, path: dir, source, problem: { code: 'broken-folder-missing', args: { path: dir } } };
  const found = read(dir);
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

/**
 * The first guide step of an app the engine can also set up: the command that does it, when the first action offered
 * now is one that puts the plugin in place (install, update, migrate, repair); else none.
 */
export function engineStep(id: string, status: AgentAppStatus): AgentGuide['steps'] {
  const action = status.actions[0];
  if (action !== 'install' && action !== 'update' && action !== 'migrate' && action !== 'repair') return [];
  const command = `open-artifacts agents ${action} ${id}`;
  return [{ code: 'guide-use-install', args: { command }, command }];
}

/** An installed npm package's folder (`…/node_modules/<name>`): its version, or what is wrong; a link there is `dev`. */
export function npmPackageAt(folder: string): FoundPlugin {
  if (!present(folder)) return { version: null, path: folder, source: 'npm', problem: { code: 'broken-folder-missing', args: { path: folder } } };
  const version = text(record(readJsonFile(join(folder, 'package.json')))?.version);
  return { version, path: folder, source: 'npm', ...(isLink(folder) ? { dev: true } : {}), ...(version ? {} : { problem: { code: 'broken-manifest-unreadable', args: { path: join(folder, 'package.json') } } }) };
}

/** The package `name` that the `package.json` in `folder` depends on (`link:` and `file:` are links to a folder elsewhere: `dev`). */
export function dependencyAt(folder: string, name: string): FoundPlugin | null {
  const spec = text(record(record(readJsonFile(join(folder, 'package.json')))?.dependencies)?.[name]);
  if (!spec) return null;
  const link = /^(?:link|file):(.*)$/.exec(spec);
  if (link) {
    const target = link[1]!;
    const linked = isAbsolute(target) ? target : resolve(folder, target);
    return { version: text(record(readJsonFile(join(linked, 'package.json')))?.version), path: linked, source: 'directory', dev: true };
  }
  return npmPackageAt(join(folder, 'node_modules', name));
}

/** What `agents prepare` made for an app: the folder, and whether it is there at the version carried here. */
export interface PreparedFolder {
  /** `<home>/agent-plugins/<wrapper>`. */
  path: string;
  state: 'missing' | 'current' | 'outdated' | 'newer' | 'broken';
  version: string | null;
}

/** The plugin folder of a `guide` app that is given one (`null`: it is not given one). */
export function preparedFolder(ctx: AgentsContext, driver: Pick<AgentDriver, 'wrapper' | 'prepare'>): PreparedFolder | null {
  if (!driver.prepare || !driver.wrapper) return null;
  const path = join(managedRoot(ctx), driver.wrapper);
  if (!present(path)) return { path, state: 'missing', version: null };
  const { manifest, read } = driver.prepare;
  const found = (read ?? ((dir: string) => readPluginFolder(dir, manifest)))(path);
  if (!found.readable || !found.version || found.name !== PLUGIN_NAME || (found.runtime && found.runtime !== found.version)) return { path, state: 'broken', version: found.version };
  const order = compareVersions(found.version, ctx.version);
  return { path, state: order === 0 ? 'current' : order < 0 ? 'outdated' : 'newer', version: found.version };
}

/** The first guide step of an app given a folder: prepare it, when it is not there at the version carried here. */
export function prepareSteps(id: string, prepared: PreparedFolder | null): AgentGuide['steps'] {
  if (!prepared || prepared.state === 'current' || prepared.state === 'newer') return [];
  const command = `open-artifacts agents prepare ${id}`;
  return [{ code: 'guide-prepare', args: { command }, command, path: prepared.path }];
}

/** A guide step that runs `command` (words quoted for `platform`), with `path` when it works on a folder. */
export function runStep(words: readonly string[], platform: NodeJS.Platform, path?: string): AgentGuide['steps'][number] {
  const command = words.map((word) => shellWord(word, platform)).join(' ');
  return { code: 'guide-run', args: { command }, command, ...(path ? { path } : {}) };
}
