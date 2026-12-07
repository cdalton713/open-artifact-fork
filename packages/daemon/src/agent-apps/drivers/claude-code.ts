/**
 * Claude Code: its command line installs from a local marketplace folder.
 *
 * Its files (`$CLAUDE_CONFIG_DIR`, else `~/.claude`):
 *   plugins/installed_plugins.json   {"version":2,"plugins":{"<plugin>@<marketplace>":[{scope, installPath, version, …}]}}
 *                                    (an array: one entry per scope; `user` is the one this installs)
 *   plugins/known_marketplaces.json  {"<marketplace>":{"source":{"source":"directory","path"},"installLocation",…}}
 *   settings.json                    `enabledPlugins["<plugin>@<marketplace>"]` (false: turned off)
 * It copies the plugin into `plugins/cache/<marketplace>/<plugin>/<version>/` and never removes an old one, so the cache
 * says nothing about what is installed. A directory marketplace is also read live from its folder.
 *
 * Measured: installing twice exits 0, uninstalling what is not installed exits 1, and `marketplace add` with a name
 * already added from another folder repoints it without asking (so the engine reads the registry first and asks the
 * person). `plugin update` takes a replaced folder without `marketplace update`.
 */

import { join } from 'node:path';
import type { AgentsContext } from '../context.ts';
import { nothingFound, type AgentDriver, type Detection, type FoundPlugin } from '../driver.ts';
import { LEGACY_NAME, PLUGIN_NAME, readJsonFile, record, text } from '../files.ts';
import { ensureMarketplace, folderSource, manualSteps, managedRoot, pluginAt } from './shared.ts';

const MANIFEST = join('.claude-plugin', 'plugin.json');

const configDir = (ctx: AgentsContext): string => ctx.env.CLAUDE_CONFIG_DIR || join(ctx.userHome, '.claude');

/** Where marketplace `name` points (a directory's path, or a git source's address), and what kind of source it is. */
function marketplaceOf(ctx: AgentsContext, name: string): { path: string; kind: 'directory' | 'git' | 'unknown' } | null {
  const entry = record(record(readJsonFile(join(configDir(ctx), 'plugins', 'known_marketplaces.json')))?.[name]);
  if (!entry) return null;
  const source = record(entry.source);
  const kind = text(source?.source);
  const path = text(source?.path) ?? text(source?.url) ?? text(source?.repo) ?? text(entry.installLocation) ?? '';
  return { path, kind: kind === 'directory' ? 'directory' : kind === 'github' || kind === 'git' || kind === 'url' ? 'git' : 'unknown' };
}

/** The installed entry of `<name>@<name>` (the `user` scope's, else the first). */
function installedOf(ctx: AgentsContext, name: string): { installPath: string | null; version: string | null } | null {
  const entries = record(record(readJsonFile(join(configDir(ctx), 'plugins', 'installed_plugins.json')))?.plugins)?.[`${name}@${name}`];
  if (!Array.isArray(entries) || !entries.length) return null;
  const entry = record(entries.find((e) => record(e)?.scope === 'user') ?? entries[0]);
  return { installPath: text(entry?.installPath), version: text(entry?.version) };
}

/** The plugin of `name` (from the marketplace of the same name), as installed. */
function found(ctx: AgentsContext, name: string): FoundPlugin | null {
  const installed = installedOf(ctx, name);
  const market = marketplaceOf(ctx, name);
  if (!installed) {
    if (!market) return null;
    return { version: null, path: market.path || null, source: market.kind === 'directory' ? folderSource(ctx, market.path) : market.kind, leftover: { what: `marketplace ${name}`, path: market.path } };
  }
  const source = market ? (market.kind === 'directory' ? folderSource(ctx, market.path) : market.kind) : 'unknown';
  const plugin: FoundPlugin = installed.installPath ? pluginAt(installed.installPath, MANIFEST, source, installed.version) : { version: installed.version, path: null, source };
  if (!market && !plugin.problem) plugin.problem = { code: 'broken-marketplace-missing', args: { name } };
  const enabled = record(record(readJsonFile(join(configDir(ctx), 'settings.json')))?.enabledPlugins)?.[`${name}@${name}`];
  if (enabled === false) plugin.disabled = true;
  return plugin;
}

function detect(ctx: AgentsContext): Detection {
  const detection = nothingFound();
  const current = found(ctx, PLUGIN_NAME);
  // A marketplace of the name with no plugin is not an install of it; it only matters to an install that adds it.
  detection.current = current?.leftover ? null : current;
  detection.legacy = found(ctx, LEGACY_NAME);
  const market = marketplaceOf(ctx, PLUGIN_NAME);
  if (market && !(market.kind === 'directory' && folderSource(ctx, market.path) === 'managed')) {
    detection.conflict = { path: market.path, source: market.kind === 'directory' ? 'directory' : market.kind };
  }
  // A directory marketplace's plugin is read live from its folder too.
  for (const name of [PLUGIN_NAME, LEGACY_NAME]) {
    const m = marketplaceOf(ctx, name);
    if (m?.kind === 'directory' && m.path) detection.folders.push(join(m.path, 'claude-code'));
  }
  return detection;
}

const PLUGIN = `${PLUGIN_NAME}@${PLUGIN_NAME}`;
const LEGACY = `${LEGACY_NAME}@${LEGACY_NAME}`;

export const claudeCode: AgentDriver = {
  id: 'claude-code',
  title: 'Claude Code',
  method: 'cli',
  program: 'claude',
  configDir,
  wrapper: 'claude-code',
  marketplaceFiles: [join('.claude-plugin', 'marketplace.json')],
  detect,
  cli: {
    async install(io) {
      // It repoints a name added from another folder by itself, keeping what is installed from it.
      await ensureMarketplace(io, {
        name: PLUGIN_NAME,
        registered: marketplaceOf(io.ctx, PLUGIN_NAME)?.path ?? null,
        add: ['plugin', 'marketplace', 'add', io.managed, '--json'],
        remove: ['plugin', 'marketplace', 'remove', PLUGIN_NAME, '--json'],
        repoints: true,
      });
      await io.run('step-plugin-install', ['plugin', 'install', PLUGIN, '--json']);
    },
    async update(io) {
      await ensureMarketplace(io, {
        name: PLUGIN_NAME,
        registered: marketplaceOf(io.ctx, PLUGIN_NAME)?.path ?? null,
        add: ['plugin', 'marketplace', 'add', io.managed, '--json'],
        remove: ['plugin', 'marketplace', 'remove', PLUGIN_NAME, '--json'],
        repoints: true,
      });
      await io.run('step-plugin-update', ['plugin', 'update', PLUGIN, '--json']);
    },
    async uninstall(io) {
      if (installedOf(io.ctx, PLUGIN_NAME)) await io.run('step-plugin-uninstall', ['plugin', 'uninstall', PLUGIN, '--json'], { tolerate: true });
      // Only the managed marketplace is removed: another folder registered by the person stays theirs.
      const market = marketplaceOf(io.ctx, PLUGIN_NAME);
      if (market?.kind === 'directory' && folderSource(io.ctx, market.path) === 'managed') {
        await io.run('step-marketplace-remove', ['plugin', 'marketplace', 'remove', PLUGIN_NAME, '--json'], { tolerate: true });
      }
    },
    async removeLegacy(io) {
      // Uninstalling what is not installed exits 1: only what the registry lists.
      if (installedOf(io.ctx, LEGACY_NAME)) await io.run('step-legacy-uninstall', ['plugin', 'uninstall', LEGACY, '--json'], { tolerate: true });
      if (marketplaceOf(io.ctx, LEGACY_NAME)) await io.run('step-legacy-marketplace-remove', ['plugin', 'marketplace', 'remove', LEGACY_NAME, '--json'], { tolerate: true });
    },
  },
  next: { install: ['claude-reload'], uninstall: ['claude-reload'], 'remove-legacy': ['claude-reload'] },
  guide: (ctx) =>
    manualSteps('claude-code', [
      `claude plugin marketplace add ${managedRoot(ctx)}`,
      `claude plugin install ${PLUGIN}`,
    ]),
};
