/**
 * Orca: its plugins are listed in `~/Library/Application Support/orca/plugins/plugins.lock.json`
 * (`{ "version": 1, "plugins": { "<publisher>.<id>": { "version", "source": { "kind", "url", "ref" }, … } } }`); each
 * is a folder `plugins/<key>/<content hash>/` with an `orca-plugin.json`, the hash named by `plugins/<key>/current`.
 * Ours is the key ending in `.open-artifacts` (before 0.23, `.open-artifact`). Orca's command line works only while Orca
 * runs and asks the person to approve a fingerprint, so this only detects the plugin and gives the steps.
 *
 * macOS only: where Orca keeps its folder on other systems is not known here, so there it is never found.
 */

import { join } from 'node:path';
import type { AgentsContext } from '../context.ts';
import { nothingFound, type AgentDriver, type Detection, type FoundPlugin } from '../driver.ts';
import type { AgentPluginSource } from '../contract.ts';
import { LEGACY_NAME, PLUGIN_NAME, present, readJsonFile, readText, record, text } from '../files.ts';
import { runStep } from './shared.ts';

/** The repository the plugin is installed from. */
const SOURCE = 'openartifactsai/open-artifacts-orca';

const configDir = (ctx: AgentsContext): string | null => (ctx.platform === 'darwin' ? join(ctx.userHome, 'Library', 'Application Support', 'orca') : null);

/** The lock file's plugins, by key. */
function locked(ctx: AgentsContext): Array<{ key: string; entry: Record<string, unknown> }> {
  const dir = configDir(ctx);
  if (!dir) return [];
  const plugins = record(record(readJsonFile(join(dir, 'plugins', 'plugins.lock.json')))?.plugins) ?? {};
  const out: Array<{ key: string; entry: Record<string, unknown> }> = [];
  for (const [key, value] of Object.entries(plugins)) {
    const entry = record(value);
    if (entry) out.push({ key, entry });
  }
  return out;
}

/** The key of the plugin named `name` (`<publisher>.<name>`), or `null`. */
function keyOf(ctx: AgentsContext, name: string): string | null {
  return locked(ctx).find(({ key }) => key === name || key.endsWith(`.${name}`))?.key ?? null;
}

function sourceOf(kind: string | null): AgentPluginSource {
  if (kind === 'git') return 'git';
  if (kind === 'directory' || kind === 'dir' || kind === 'local') return 'directory';
  return 'unknown';
}

function found(ctx: AgentsContext, name: string): FoundPlugin | null {
  const key = keyOf(ctx, name);
  const entry = locked(ctx).find((item) => item.key === key)?.entry;
  if (!key || !entry) return null;
  const version = text(entry.version);
  const source = sourceOf(text(record(entry.source)?.kind));
  const folder = join(configDir(ctx)!, 'plugins', key);
  const hash = readText(join(folder, 'current'))?.trim();
  const current = hash ? join(folder, hash) : null;
  if (!current || !present(current)) return { version, path: folder, source, problem: { code: 'broken-folder-missing', args: { path: current ?? folder } } };
  const manifest = record(readJsonFile(join(current, 'orca-plugin.json')));
  if (!manifest) return { version, path: current, source, problem: { code: 'broken-manifest-unreadable', args: { path: join(current, 'orca-plugin.json') } } };
  const said = text(manifest.version);
  return { version: version ?? said, path: current, source, ...(version && said && version !== said ? { problem: { code: 'broken-version-mismatch' as const, args: { manifest: said, runtime: version } } } : {}) };
}

function detect(ctx: AgentsContext): Detection {
  const detection = nothingFound();
  detection.current = found(ctx, PLUGIN_NAME);
  detection.legacy = found(ctx, LEGACY_NAME);
  return detection;
}

export const orca: AgentDriver = {
  id: 'orca',
  title: 'Orca',
  method: 'guide',
  bundles: ['Orca.app'],
  configDir,
  detect,
  guide: (ctx, status) => {
    const { state } = status.plugin;
    const steps: ReturnType<AgentDriver['guide']> = [];
    const currentKey = keyOf(ctx, PLUGIN_NAME);
    const legacyKey = keyOf(ctx, LEGACY_NAME);
    const install = state === 'absent' || state === 'legacy' || state === 'broken';
    const command = install ? runStep(['orca', 'plugin', 'install', SOURCE], ctx.platform) : runStep(['orca', 'plugin', 'update', currentKey ?? PLUGIN_NAME], ctx.platform);
    steps.push(install ? { code: 'guide-orca-add-plugin', args: { source: SOURCE } } : { code: 'guide-orca-update-plugin', args: { plugin: currentKey ?? PLUGIN_NAME } });
    steps.push({ code: 'guide-orca-running' }, command, { code: 'guide-orca-approve' });
    if (legacyKey) {
      const remove = runStep(['orca', 'plugin', 'uninstall', legacyKey], ctx.platform);
      steps.push({ code: 'guide-orca-remove-legacy', args: { plugin: legacyKey, command: remove.command ?? '' }, ...(remove.command ? { command: remove.command } : {}) });
    }
    return steps;
  },
};
