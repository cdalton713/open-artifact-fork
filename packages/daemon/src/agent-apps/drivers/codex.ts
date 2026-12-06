/**
 * Codex (and the ChatGPT desktop app, which carries its command line): installs from a local marketplace folder.
 *
 * Its files (`$CODEX_HOME`, else `~/.codex`):
 *   config.toml   [marketplaces.<name>] source_type = "local", source = "<folder>"
 *                 [plugins."<plugin>@<marketplace>"] enabled = true
 *   plugins/cache/<marketplace>/<plugin>/<version>/   its copy of the plugin (`plugin.json` says the version)
 *
 * Measured: `plugin remove` exits 0 even for a name never installed, so only detection says whether it worked;
 * `marketplace add` refuses a name already added from another folder (exit 1: remove it first); `plugin add` again
 * replaces the cached version. On Windows (0.154) it writes the folder it registers as `\\?\C:\…`, which `samePath`
 * reads without the prefix.
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { compareVersions } from '@openartifactsai/harness-kit';
import type { AgentsContext } from '../context.ts';
import { nothingFound, type AgentDriver, type Detection, type FoundPlugin } from '../driver.ts';
import { LEGACY_NAME, PLUGIN_NAME, readText } from '../files.ts';
import { readToml, tomlTable } from '../toml.ts';
import { ensureMarketplace, folderSource, manualSteps, managedRoot, pluginAt } from './shared.ts';

const configDir = (ctx: AgentsContext): string => ctx.env.CODEX_HOME || join(ctx.userHome, '.codex');

function config(ctx: AgentsContext): ReturnType<typeof readToml> {
  return readToml(readText(join(configDir(ctx), 'config.toml')) ?? '');
}

/** Where marketplace `name` points, and its kind. */
function marketplaceOf(ctx: AgentsContext, name: string): { path: string; kind: 'local' | 'git' | 'unknown' } | null {
  const table = tomlTable(config(ctx), 'marketplaces', name);
  if (!table) return null;
  const type = typeof table.source_type === 'string' ? table.source_type : '';
  const path = typeof table.source === 'string' ? table.source : '';
  return { path, kind: type === 'local' ? 'local' : type === 'git' ? 'git' : 'unknown' };
}

/** `[plugins."<name>@<name>"]`, or `null`. */
const pluginTable = (ctx: AgentsContext, name: string) => tomlTable(config(ctx), 'plugins', `${name}@${name}`);

/** The cached version folders of `<name>@<name>`, newest first. */
function cached(ctx: AgentsContext, name: string): string[] {
  const dir = join(configDir(ctx), 'plugins', 'cache', name, name);
  let versions: string[] = [];
  try {
    versions = readdirSync(dir);
  } catch {
    return [];
  }
  return versions
    .filter((v) => !v.startsWith('.'))
    .sort((a, b) => compareVersions(b, a))
    .map((v) => join(dir, v));
}

function found(ctx: AgentsContext, name: string): FoundPlugin | null {
  const table = pluginTable(ctx, name);
  const market = marketplaceOf(ctx, name);
  if (!table) {
    if (!market) return null;
    return { version: null, path: market.path || null, source: market.kind === 'local' ? folderSource(ctx, market.path) : market.kind, leftover: { what: `marketplace ${name}`, path: market.path } };
  }
  const source = market ? (market.kind === 'local' ? folderSource(ctx, market.path) : market.kind) : 'unknown';
  const [newest] = cached(ctx, name);
  const plugin: FoundPlugin = newest ? pluginAt(newest, 'plugin.json', source) : { version: null, path: null, source, problem: { code: 'broken-folder-missing', args: { path: join(configDir(ctx), 'plugins', 'cache', name, name) } } };
  if (!market && !plugin.problem) plugin.problem = { code: 'broken-marketplace-missing', args: { name } };
  if (table.enabled === false) plugin.disabled = true;
  return plugin;
}

function detect(ctx: AgentsContext): Detection {
  const detection = nothingFound();
  const current = found(ctx, PLUGIN_NAME);
  detection.current = current?.leftover ? null : current;
  detection.legacy = found(ctx, LEGACY_NAME);
  const market = marketplaceOf(ctx, PLUGIN_NAME);
  if (market && !(market.kind === 'local' && folderSource(ctx, market.path) === 'managed')) {
    detection.conflict = { path: market.path, source: market.kind === 'local' ? 'directory' : market.kind };
  }
  for (const name of [PLUGIN_NAME, LEGACY_NAME]) detection.folders.push(...cached(ctx, name));
  return detection;
}

const PLUGIN = `${PLUGIN_NAME}@${PLUGIN_NAME}`;
const LEGACY = `${LEGACY_NAME}@${LEGACY_NAME}`;

export const codex: AgentDriver = {
  id: 'codex',
  title: 'Codex',
  method: 'cli',
  program: 'codex',
  programPlaces: (ctx) => ctx.appDirs.map((dir) => join(dir, 'ChatGPT.app', 'Contents', 'Resources', 'codex-cli', 'bin', 'codex')),
  bundles: ['ChatGPT.app', 'Codex.app'],
  configDir,
  wrapper: 'codex',
  marketplaceFiles: [join('.agents', 'plugins', 'marketplace.json')],
  detect,
  cli: {
    async install(io) {
      await ensureMarketplace(io, {
        name: PLUGIN_NAME,
        registered: marketplaceOf(io.ctx, PLUGIN_NAME)?.path ?? null,
        add: ['plugin', 'marketplace', 'add', io.managed],
        remove: ['plugin', 'marketplace', 'remove', PLUGIN_NAME],
      });
      await io.run('step-plugin-install', ['plugin', 'add', PLUGIN, '--json']);
    },
    async update(io) {
      await ensureMarketplace(io, {
        name: PLUGIN_NAME,
        registered: marketplaceOf(io.ctx, PLUGIN_NAME)?.path ?? null,
        add: ['plugin', 'marketplace', 'add', io.managed],
        remove: ['plugin', 'marketplace', 'remove', PLUGIN_NAME],
      });
      // Adding it again replaces the cached version with the folder's.
      await io.run('step-plugin-update', ['plugin', 'add', PLUGIN, '--json']);
    },
    async uninstall(io) {
      await io.run('step-plugin-uninstall', ['plugin', 'remove', PLUGIN, '--json'], { tolerate: true });
      const market = marketplaceOf(io.ctx, PLUGIN_NAME);
      if (market?.kind === 'local' && folderSource(io.ctx, market.path) === 'managed') {
        await io.run('step-marketplace-remove', ['plugin', 'marketplace', 'remove', PLUGIN_NAME], { tolerate: true });
      }
    },
    async removeLegacy(io) {
      if (pluginTable(io.ctx, LEGACY_NAME)) await io.run('step-legacy-uninstall', ['plugin', 'remove', LEGACY, '--json'], { tolerate: true });
      if (marketplaceOf(io.ctx, LEGACY_NAME)) await io.run('step-legacy-marketplace-remove', ['plugin', 'marketplace', 'remove', LEGACY_NAME], { tolerate: true });
    },
  },
  next: { install: ['codex-restart', 'codex-approve-hooks'], uninstall: ['codex-restart'], 'remove-legacy': ['codex-restart'] },
  guide: (ctx) => manualSteps('codex', [`codex plugin marketplace add ${managedRoot(ctx)}`, `codex plugin add ${PLUGIN}`]),
};
