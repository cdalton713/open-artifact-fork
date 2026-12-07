/**
 * The plugins' own files (their "wrappers"): what `plugins/<name>/` becomes in a built plugin before the skill is added.
 * Shared by the two builds that write them, so a plugin assembled on a person's computer from the skill's copy is the
 * same, byte for byte, as the one `dist/plugins/` holds:
 *
 *   scripts/build-plugins.mjs   dist/plugins/<name>/ = the wrapper + skills/open-artifacts/ (the skill)
 *   scripts/build-skill.mjs     skills/open-artifacts/vendor/agent-plugins/<name>/ = the wrapper alone, and
 *                               vendor/agent-plugins/marketplace/ = plugins/_marketplace/ (the marketplace files)
 *
 * The command line's `agents` engine (packages/daemon/src/agent-apps/) assembles a plugin from the second: the wrapper,
 * then the skill folder it runs from copied as `skills/open-artifacts/`.
 *
 * A wrapper is `plugins/<name>/` without its `test/` folder (and the plugin's `LEFT_OUT` folders), `node_modules` and
 * `__pycache__`, with its `BUNDLED` files bundled with esbuild into one dependency-free ES module (plugins/zcode's
 * extension, which imports @openartifactsai/harness-kit and which ZCode loads as it is; plugins/orca's `src/main.mjs`
 * into `dist/main.mjs`), and the repository's LICENSE and NOTICE.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, join, relative } from 'node:path';

/** Per plugin, the files bundled in place (paths inside the plugin folder), or `[from, to]`. */
export const BUNDLED = { zcode: ['extension/index.mjs'], orca: [['src/main.mjs', 'dist/main.mjs']] };
/** Plugins that carry no copy of the skill. */
export const NO_SKILL = new Set(['orca']);
/** Per plugin, folders (inside the plugin folder) left out of the build besides `test/`. */
export const LEFT_OUT = { orca: ['src'] };

/**
 * The wrappers the skill carries (`vendor/agent-plugins/<name>/`): the plugins a person's computer can install from a
 * local folder. Not Orca or ChatGPT (neither installs a local folder), nor DSH, Pi and OMP (npm packages).
 */
export const AGENT_PLUGIN_WRAPPERS = ['claude-code', 'codex', 'copilot', 'grok', 'cursor', 'antigravity', 'zcode', 'devin', 'hermes'];
/** The folder of marketplace files inside `vendor/agent-plugins/`. */
export const AGENT_PLUGINS_MARKETPLACE = 'marketplace';

/** The plugin folders `dist/plugins/` is built from: `plugins/<name>/` without a `package.json` (those are npm packages). */
export function pluginNames(repo) {
  const source = join(repo, 'plugins');
  return readdirSync(source)
    .filter((name) => !name.startsWith('_') && !name.startsWith('.') && statSync(join(source, name)).isDirectory() && !existsSync(join(source, name, 'package.json')))
    .sort();
}

/** esbuild, loaded when a wrapper has something to bundle (the vendor check imports this module without needing it). */
function buildSync(options) {
  return createRequire(import.meta.url)('esbuild').buildSync(options);
}

/** Writes the wrapper of `plugins/<name>/` to `target` (replaced when it is there). */
export function writeWrapper({ repo, name, target }) {
  const from = join(repo, 'plugins', name);
  if (!existsSync(from)) throw new Error(`plugin wrappers: plugins/${name} is not there`);
  rmSync(target, { recursive: true, force: true });
  const leftOut = new Set(['test', ...(LEFT_OUT[name] ?? [])]);
  cpSync(from, target, { recursive: true, filter: (path) => basename(path) !== 'node_modules' && basename(path) !== '__pycache__' && !leftOut.has(relative(from, path)) });
  for (const entry of BUNDLED[name] ?? []) {
    const [file, to] = Array.isArray(entry) ? entry : [entry, entry];
    buildSync({
      entryPoints: [join(from, file)],
      outfile: join(target, to),
      allowOverwrite: true,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      legalComments: 'none',
      logLevel: 'warning',
    });
  }
  for (const file of ['LICENSE', 'NOTICE']) cpSync(join(repo, file), join(target, file));
}

/** Writes `<vendor>/agent-plugins/`: the marketplace files and every wrapper of {@link AGENT_PLUGIN_WRAPPERS}. */
export function writeAgentPlugins({ repo, vendor }) {
  const out = join(vendor, 'agent-plugins');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  cpSync(join(repo, 'plugins', '_marketplace'), join(out, AGENT_PLUGINS_MARKETPLACE), { recursive: true });
  for (const name of AGENT_PLUGIN_WRAPPERS) writeWrapper({ repo, name, target: join(out, name) });
}

/** What a built skill's `vendor/agent-plugins/` must hold (paths inside the skill folder, all folders). */
export function requiredAgentPluginEntries() {
  return [AGENT_PLUGINS_MARKETPLACE, ...AGENT_PLUGIN_WRAPPERS].map((name) => `vendor/agent-plugins/${name}`);
}
