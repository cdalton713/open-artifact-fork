/**
 * GitHub Copilot CLI: installs from a local marketplace folder, and runs the plugin from that folder (nothing is
 * copied).
 *
 * Its file, `~/.copilot/settings.json`:
 *   extraKnownMarketplaces["<name>"].source = { source: "directory", path }
 *   enabledPlugins["<plugin>@<marketplace>"] = true | false
 * It keeps no version: the plugin's own is `<marketplace folder>/copilot/plugin.json`.
 *
 * Measured (1.0.128): `plugin uninstall` only sets the plugin's entry to `false` (the key stays, even after the
 * marketplace is removed), so `false` reads as not installed, and it exits 1 when the marketplace's folder is gone or
 * no longer holds the plugin; `marketplace add` refuses a registered name even with the same folder; `marketplace
 * remove` exits 1 while a plugin from it is installed, and when the registered folder is broken: with `--force` it
 * does both, and takes the entries of every plugin installed from it away. It has no `--json`.
 */

import { join } from 'node:path';
import type { AgentsContext } from '../context.ts';
import { nothingFound, type AgentDriver, type Detection, type FoundPlugin } from '../driver.ts';
import { LEGACY_NAME, PLUGIN_NAME, readJsonFile, readPluginFolder, record, text } from '../files.ts';
import { ensureMarketplace, folderSource, manualSteps, managedRoot, pluginAt } from './shared.ts';

const configDir = (ctx: AgentsContext): string => join(ctx.userHome, '.copilot');

function settings(ctx: AgentsContext): Record<string, unknown> | null {
  return record(readJsonFile(join(configDir(ctx), 'settings.json')));
}

function marketplaceOf(ctx: AgentsContext, name: string): { path: string; kind: 'directory' | 'git' | 'unknown' } | null {
  const entry = record(record(settings(ctx)?.extraKnownMarketplaces)?.[name]);
  if (!entry) return null;
  const source = record(entry.source);
  const kind = text(source?.source);
  return { path: text(source?.path) ?? text(source?.url) ?? text(source?.repo) ?? '', kind: kind === 'directory' ? 'directory' : kind === 'github' || kind === 'git' ? 'git' : 'unknown' };
}

const enabledOf = (ctx: AgentsContext, name: string): unknown => record(settings(ctx)?.enabledPlugins)?.[`${name}@${name}`];

function found(ctx: AgentsContext, name: string): FoundPlugin | null {
  const enabled = enabledOf(ctx, name) === true;
  const market = marketplaceOf(ctx, name);
  if (!enabled) {
    if (!market) return null;
    return { version: null, path: market.path || null, source: market.kind === 'directory' ? folderSource(ctx, market.path) : market.kind, leftover: { what: `marketplace ${name}`, path: market.path } };
  }
  if (!market) return { version: null, path: null, source: 'unknown', dangling: true, problem: { code: 'broken-marketplace-missing', args: { name } } };
  if (market.kind !== 'directory') return { version: null, path: null, source: market.kind };
  const dir = join(market.path, 'copilot');
  const source = folderSource(ctx, market.path);
  // The folder's plugin must be this name: an old marketplace folder now holding the renamed plugin leaves the old
  // name enabled with nothing to load.
  const said = readPluginFolder(dir, 'plugin.json');
  if (said.readable && said.name !== name) return { version: null, path: dir, source, dangling: true, problem: { code: 'broken-folder-missing', args: { path: dir } } };
  const plugin = pluginAt(dir, 'plugin.json', source);
  if (plugin.problem?.code === 'broken-folder-missing') plugin.dangling = true;
  return plugin;
}

function detect(ctx: AgentsContext): Detection {
  const detection = nothingFound();
  const current = found(ctx, PLUGIN_NAME);
  detection.current = current?.leftover ? null : current;
  detection.legacy = found(ctx, LEGACY_NAME);
  const market = marketplaceOf(ctx, PLUGIN_NAME);
  if (market && !(market.kind === 'directory' && folderSource(ctx, market.path) === 'managed')) {
    detection.conflict = { path: market.path, source: market.kind === 'directory' ? 'directory' : market.kind };
  }
  for (const name of [PLUGIN_NAME, LEGACY_NAME]) {
    const m = marketplaceOf(ctx, name);
    if (m?.kind === 'directory' && m.path) detection.folders.push(join(m.path, 'copilot'));
  }
  return detection;
}

const PLUGIN = `${PLUGIN_NAME}@${PLUGIN_NAME}`;
const LEGACY = `${LEGACY_NAME}@${LEGACY_NAME}`;

/**
 * Removes marketplace `name` with what is installed from it, which Copilot refuses without `--force`. When a plugin
 * that is not ours came from it too, `--force` would uninstall that one as well: then Copilot decides, and its refusal
 * names the plugin.
 */
function marketplaceRemove(ctx: AgentsContext, name: string): string[] {
  const ours = [`${PLUGIN_NAME}@${name}`, `${LEGACY_NAME}@${name}`];
  const others = Object.keys(record(settings(ctx)?.enabledPlugins) ?? {}).some((key) => key.endsWith(`@${name}`) && !ours.includes(key));
  return ['plugin', 'marketplace', 'remove', name, ...(others ? [] : ['--force'])];
}

/** Registers the managed folder unless it already is (Copilot refuses a registered name, even the same folder). */
async function marketplace(io: Parameters<NonNullable<AgentDriver['cli']>['install']>[0]): Promise<void> {
  await ensureMarketplace(io, {
    name: PLUGIN_NAME,
    registered: marketplaceOf(io.ctx, PLUGIN_NAME)?.path ?? null,
    add: ['plugin', 'marketplace', 'add', io.managed],
    remove: marketplaceRemove(io.ctx, PLUGIN_NAME),
  });
}

export const copilot: AgentDriver = {
  id: 'copilot',
  title: 'GitHub Copilot',
  method: 'cli',
  program: 'copilot',
  configDir,
  wrapper: 'copilot',
  marketplaceFiles: [join('.github', 'plugin', 'marketplace.json')],
  detect,
  cli: {
    async install(io) {
      await marketplace(io);
      await io.run('step-plugin-install', ['plugin', 'install', PLUGIN]);
    },
    async update(io) {
      // It runs the plugin from the folder, which has just been replaced: nothing to tell it, unless it pointed
      // elsewhere or was turned off.
      const before = marketplaceOf(io.ctx, PLUGIN_NAME)?.path ?? null;
      await marketplace(io);
      if (!before || folderSource(io.ctx, before) !== 'managed' || enabledOf(io.ctx, PLUGIN_NAME) !== true) {
        await io.run('step-plugin-install', ['plugin', 'install', PLUGIN]);
      }
    },
    async uninstall(io) {
      if (enabledOf(io.ctx, PLUGIN_NAME) !== undefined) await io.run('step-plugin-uninstall', ['plugin', 'uninstall', PLUGIN], { tolerate: true });
      const market = marketplaceOf(io.ctx, PLUGIN_NAME);
      if (market?.kind === 'directory' && folderSource(io.ctx, market.path) === 'managed') {
        await io.run('step-marketplace-remove', marketplaceRemove(io.ctx, PLUGIN_NAME), { tolerate: true });
      }
    },
    async removeLegacy(io) {
      if (enabledOf(io.ctx, LEGACY_NAME) === true) await io.run('step-legacy-uninstall', ['plugin', 'uninstall', LEGACY], { tolerate: true });
      if (marketplaceOf(io.ctx, LEGACY_NAME)) await io.run('step-legacy-marketplace-remove', marketplaceRemove(io.ctx, LEGACY_NAME), { tolerate: true });
    },
  },
  next: { install: ['copilot-new-session'], uninstall: ['copilot-new-session'], 'remove-legacy': ['copilot-new-session'] },
  guide: (ctx) => manualSteps('copilot', [`copilot plugin marketplace add ${managedRoot(ctx)}`, `copilot plugin install ${PLUGIN}`]),
};
