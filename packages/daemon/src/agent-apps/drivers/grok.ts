/**
 * Grok Build: installs a plugin from a local folder (or a git repository), copying it into
 * `~/.grok/installed-plugins/<repo key>/`.
 *
 * Its file, `~/.grok/installed-plugins/registry.json`:
 *   {"version":1,"repos":{"<key>":{"kind":{"type":"Local","source_path"} | {"type":"Git","url"}, "path",
 *    "plugins":{"<name>":{"version"}}}}}
 * is what is installed. `~/.grok/config.toml`'s `[plugins] enabled` keeps a name after its uninstall, so it is not read.
 *
 * Measured: installing what is installed exits 1 ("already installed"), and `plugin update` exits 0 without changing
 * a local install: an update is an uninstall and an install.
 */

import { join } from 'node:path';
import type { AgentsContext } from '../context.ts';
import { nothingFound, type AgentDriver, type Detection, type FoundPlugin, type StepIo } from '../driver.ts';
import { LEGACY_NAME, PLUGIN_NAME, readJsonFile, record, text } from '../files.ts';
import { folderSource, manualSteps, managedRoot, pluginAt } from './shared.ts';

const configDir = (ctx: AgentsContext): string => join(ctx.userHome, '.grok');
const MANIFEST = join('.grok-plugin', 'plugin.json');

/** The repository a plugin of `name` was installed from, or `null`. */
function repoOf(ctx: AgentsContext, name: string): { path: string | null; version: string | null; kind: string | null; source: string | null } | null {
  const repos = record(record(readJsonFile(join(configDir(ctx), 'installed-plugins', 'registry.json')))?.repos) ?? {};
  for (const value of Object.values(repos)) {
    const repo = record(value);
    const plugin = record(record(repo?.plugins)?.[name]);
    if (!repo || !plugin) continue;
    const kind = record(repo.kind);
    return { path: text(repo.path), version: text(plugin.version), kind: text(kind?.type), source: text(kind?.source_path) ?? text(kind?.url) };
  }
  return null;
}

function found(ctx: AgentsContext, name: string): FoundPlugin | null {
  const repo = repoOf(ctx, name);
  if (!repo) return null;
  const source = repo.kind === 'Local' && repo.source ? folderSource(ctx, repo.source, 'grok') : repo.kind === 'Git' ? 'git' : 'unknown';
  return repo.path ? pluginAt(repo.path, MANIFEST, source, repo.version) : { version: repo.version, path: null, source };
}

function detect(ctx: AgentsContext): Detection {
  const detection = nothingFound();
  detection.current = found(ctx, PLUGIN_NAME);
  detection.legacy = found(ctx, LEGACY_NAME);
  return detection;
}

/** The install from the managed folder (`--trust`: its hooks and MCP server run without asking). */
const install = (io: StepIo): Promise<unknown> => io.run('step-plugin-install', ['plugin', 'install', join(io.managed, 'grok'), '--trust']);

export const grok: AgentDriver = {
  id: 'grok',
  title: 'Grok Build',
  method: 'cli',
  program: 'grok',
  programPlaces: (ctx) => [join(ctx.userHome, '.grok', 'bin', 'grok')],
  configDir,
  wrapper: 'grok',
  detect,
  cli: {
    async install(io) {
      // One from elsewhere is taken off first (the person agreed): installing over it fails.
      if (repoOf(io.ctx, PLUGIN_NAME)) await io.run('step-plugin-uninstall', ['plugin', 'uninstall', PLUGIN_NAME], { tolerate: true });
      await install(io);
    },
    async update(io) {
      if (repoOf(io.ctx, PLUGIN_NAME)) await io.run('step-plugin-uninstall', ['plugin', 'uninstall', PLUGIN_NAME], { tolerate: true });
      await install(io);
    },
    async uninstall(io) {
      await io.run('step-plugin-uninstall', ['plugin', 'uninstall', PLUGIN_NAME], { tolerate: true });
    },
    async removeLegacy(io) {
      if (repoOf(io.ctx, LEGACY_NAME)) await io.run('step-legacy-uninstall', ['plugin', 'uninstall', LEGACY_NAME], { tolerate: true });
    },
  },
  next: { install: ['grok-new-session'], uninstall: ['grok-new-session'], 'remove-legacy': ['grok-new-session'] },
  guide: (ctx) => manualSteps('grok', [`grok plugin install ${join(managedRoot(ctx), 'grok')} --trust`]),
};
