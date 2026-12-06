/**
 * Stand-ins for the command lines of Claude Code, Codex, GitHub Copilot CLI and Grok Build, as far as their `plugin`
 * commands go: each writes its registry the way the real one does (the shapes and the exit codes measured on macOS,
 * `packages/daemon/test/fixtures/agent-apps/`), under the home folder it is given, and nothing else.
 *
 *   fakeAgentApp({ app, args, home, env })  →  { code, stdout, stderr }
 *
 * The `agents` engine's unit tests run it in process (as their `exec`); the e2e suite `agents` runs it as programs
 * (`fake-agent-bin.mjs`, behind a `claude`, `codex`, `copilot` or `grok` script on PATH).
 *
 * What each does, as the real one measured:
 *   claude   marketplace add repoints a name already added from another folder; install twice exits 0; uninstall of
 *            what is not installed exits 1; the cache (plugins/cache/<m>/<p>/<version>) is never cleaned
 *   codex    marketplace add of a name from another folder exits 1; plugin add again replaces the cached version;
 *            plugin remove always exits 0 and removes the cache
 *   copilot  marketplace add of a registered name exits 1 (even the same folder); uninstall leaves the key, false;
 *            marketplace remove exits 1 when the registered folder is gone
 *   grok     install of an installed name exits 1; update exits 0 and changes nothing; uninstall keeps the name in
 *            config.toml's enabled list
 */

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const readJson = (file, fallback) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
};
const writeJsonFile = (file, value) => {
  mkdirSync(resolve(file, '..'), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
const fail = (stderr, code = 1) => ({ code, stdout: '', stderr });
const now = () => new Date().toISOString();
const versionOf = (dir, manifest) => readJson(join(dir, manifest), {})?.version ?? null;

/** A marketplace folder's file and its plugin's folder. */
function marketOf(path, file) {
  const market = readJson(join(path, file), null);
  if (!market?.name) return null;
  return market;
}
function pluginSource(path, market, name) {
  const entry = (market.plugins ?? []).find((p) => p.name === name);
  if (!entry) return null;
  const source = typeof entry.source === 'string' ? entry.source : entry.source?.path;
  return source ? resolve(path, source) : null;
}
/** `p@m` → [p, m]. */
const split = (ref) => {
  const at = String(ref ?? '').lastIndexOf('@');
  return at > 0 ? [ref.slice(0, at), ref.slice(at + 1)] : [ref, null];
};

function claude(args, home, env) {
  const dir = env.CLAUDE_CONFIG_DIR || join(home, '.claude');
  const known = join(dir, 'plugins', 'known_marketplaces.json');
  const installed = join(dir, 'plugins', 'installed_plugins.json');
  const settings = join(dir, 'settings.json');
  const [, sub, a, b] = args;
  if (args[0] !== 'plugin') return fail('unknown command');
  if (sub === 'marketplace' && a === 'add') {
    const path = resolve(b);
    const market = marketOf(path, join('.claude-plugin', 'marketplace.json'));
    if (!market) return fail(`No marketplace at ${path}`);
    const k = readJson(known, {});
    k[market.name] = { source: { source: 'directory', path }, installLocation: path, lastUpdated: now() };
    writeJsonFile(known, k);
    const s = readJson(settings, {});
    s.extraKnownMarketplaces = { ...(s.extraKnownMarketplaces ?? {}), [market.name]: { source: { source: 'directory', path } } };
    writeJsonFile(settings, s);
    return ok(JSON.stringify({ name: market.name }));
  }
  if (sub === 'marketplace' && a === 'remove') {
    const k = readJson(known, {});
    if (!k[b]) return fail(`Marketplace ${b} not found`);
    delete k[b];
    writeJsonFile(known, k);
    const s = readJson(settings, {});
    if (s.extraKnownMarketplaces) delete s.extraKnownMarketplaces[b];
    writeJsonFile(settings, s);
    return ok();
  }
  if (sub === 'install' || sub === 'update') {
    const [name, marketName] = split(a);
    const k = readJson(known, {});
    const path = k[marketName]?.source?.path;
    const market = path ? marketOf(path, join('.claude-plugin', 'marketplace.json')) : null;
    const from = market ? pluginSource(path, market, name) : null;
    if (!from || !existsSync(from)) return fail(`Plugin ${a} not found`);
    const reg = readJson(installed, { version: 2, plugins: {} });
    if (sub === 'update' && !reg.plugins[a]) return fail(`Plugin ${a} is not installed`);
    const version = versionOf(from, join('.claude-plugin', 'plugin.json')) ?? '0.0.0';
    const installPath = join(dir, 'plugins', 'cache', marketName, name, version);
    rmSync(installPath, { recursive: true, force: true });
    cpSync(from, installPath, { recursive: true });
    reg.plugins[a] = [{ scope: 'user', installPath, version, installedAt: now(), lastUpdated: now() }];
    writeJsonFile(installed, reg);
    const s = readJson(settings, {});
    s.enabledPlugins = { ...(s.enabledPlugins ?? {}), [a]: true };
    writeJsonFile(settings, s);
    return ok(JSON.stringify({ installed: a, version }));
  }
  if (sub === 'uninstall') {
    const reg = readJson(installed, { version: 2, plugins: {} });
    if (!reg.plugins[a]) return fail(`Plugin ${a} is not installed`);
    delete reg.plugins[a];
    writeJsonFile(installed, reg);
    const s = readJson(settings, {});
    if (s.enabledPlugins) delete s.enabledPlugins[a];
    writeJsonFile(settings, s);
    return ok();
  }
  return fail('unknown plugin command');
}

/** Codex's config.toml, as the few tables the fake writes. */
function readCodex(file) {
  const tables = {};
  let current = null;
  for (const line of (existsSync(file) ? readFileSync(file, 'utf8') : '').split(/\r?\n/)) {
    const header = /^\[(.+)\]$/.exec(line.trim());
    if (header) {
      current = header[1];
      tables[current] = tables[current] ?? {};
      continue;
    }
    const pair = /^(\w+)\s*=\s*(.+)$/.exec(line.trim());
    if (pair && current) tables[current][pair[1]] = JSON.parse(pair[2]);
  }
  return tables;
}
function writeCodex(file, tables) {
  mkdirSync(resolve(file, '..'), { recursive: true });
  const text = Object.entries(tables)
    .map(([name, values]) => `[${name}]\n${Object.entries(values).map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join('\n')}\n`)
    .join('\n');
  writeFileSync(file, text);
}

function codex(args, home, env) {
  const dir = env.CODEX_HOME || join(home, '.codex');
  const config = join(dir, 'config.toml');
  const [, sub, a, b] = args;
  if (args[0] !== 'plugin') return fail('unknown command');
  const tables = readCodex(config);
  if (sub === 'marketplace' && a === 'add') {
    const path = resolve(b);
    const market = marketOf(path, join('.agents', 'plugins', 'marketplace.json'));
    if (!market) return fail(`No marketplace at ${path}`);
    const key = `marketplaces.${market.name}`;
    if (tables[key] && tables[key].source !== path) return fail(`marketplace ${market.name} is already added from ${tables[key].source}`);
    tables[key] = { source_type: 'local', source: path };
    writeCodex(config, tables);
    return ok(`Added marketplace ${market.name}`);
  }
  if (sub === 'marketplace' && a === 'remove') {
    if (!tables[`marketplaces.${b}`]) return fail(`marketplace ${b} not found`);
    delete tables[`marketplaces.${b}`];
    writeCodex(config, tables);
    return ok();
  }
  if (sub === 'add') {
    const [name, marketName] = split(a);
    const path = tables[`marketplaces.${marketName}`]?.source;
    const market = path ? marketOf(path, join('.agents', 'plugins', 'marketplace.json')) : null;
    const from = market ? pluginSource(path, market, name) : null;
    if (!from || !existsSync(from)) return fail(`plugin ${a} not found`);
    const version = versionOf(from, 'plugin.json') ?? '0.0.0';
    const cache = join(dir, 'plugins', 'cache', marketName, name);
    rmSync(cache, { recursive: true, force: true });
    cpSync(from, join(cache, version), { recursive: true });
    tables[`plugins."${a}"`] = { enabled: true };
    writeCodex(config, tables);
    return ok(JSON.stringify({ installed: a, version }));
  }
  if (sub === 'remove') {
    const [name, marketName] = split(a);
    delete tables[`plugins."${a}"`];
    writeCodex(config, tables);
    if (marketName) rmSync(join(dir, 'plugins', 'cache', marketName, name), { recursive: true, force: true });
    return ok();
  }
  return fail('unknown plugin command');
}

function copilot(args, home) {
  const settings = join(home, '.copilot', 'settings.json');
  const [, sub, a, b] = args;
  if (args[0] !== 'plugin') return fail('unknown command');
  const s = readJson(settings, {});
  s.extraKnownMarketplaces = s.extraKnownMarketplaces ?? {};
  s.enabledPlugins = s.enabledPlugins ?? {};
  if (sub === 'marketplace' && a === 'add') {
    const path = resolve(b);
    const market = marketOf(path, join('.github', 'plugin', 'marketplace.json'));
    if (!market) return fail(`No marketplace at ${path}`);
    if (s.extraKnownMarketplaces[market.name]) return fail(`Marketplace "${market.name}" is already registered`);
    s.extraKnownMarketplaces[market.name] = { source: { source: 'directory', path } };
    writeJsonFile(settings, s);
    return ok(`Marketplace "${market.name}" added`);
  }
  if (sub === 'marketplace' && a === 'remove') {
    const entry = s.extraKnownMarketplaces[b];
    if (!entry) return fail(`Marketplace "${b}" not found`);
    if (!marketOf(entry.source.path, join('.github', 'plugin', 'marketplace.json'))) return fail(`Failed to load marketplace "${b}"`);
    delete s.extraKnownMarketplaces[b];
    writeJsonFile(settings, s);
    return ok();
  }
  if (sub === 'install') {
    const [name, marketName] = split(a);
    const entry = s.extraKnownMarketplaces[marketName];
    const market = entry ? marketOf(entry.source.path, join('.github', 'plugin', 'marketplace.json')) : null;
    if (!market || !pluginSource(entry.source.path, market, name)) return fail(`Plugin "${a}" not found`);
    s.enabledPlugins[a] = true;
    writeJsonFile(settings, s);
    return ok(`Plugin "${a}" installed`);
  }
  if (sub === 'uninstall') {
    if (!(a in s.enabledPlugins)) return fail(`Plugin "${a}" is not installed`);
    s.enabledPlugins[a] = false;
    writeJsonFile(settings, s);
    return ok(`Plugin "${a}" uninstalled`);
  }
  return fail('unknown plugin command');
}

function grok(args, home) {
  const dir = join(home, '.grok');
  const registry = join(dir, 'installed-plugins', 'registry.json');
  const [, sub, a] = args;
  if (args[0] !== 'plugin') return fail('unknown command');
  const reg = readJson(registry, { version: 1, repos: {} });
  const holding = (name) => Object.keys(reg.repos).find((key) => reg.repos[key].plugins?.[name]);
  if (sub === 'install') {
    const from = resolve(a);
    const manifest = readJson(join(from, '.grok-plugin', 'plugin.json'), null);
    if (!manifest?.name) return fail(`No plugin at ${from}`);
    if (holding(manifest.name)) return fail(`Plugin ${manifest.name} is already installed`);
    const key = `${basename(from)}-${Math.random().toString(16).slice(2, 10)}`;
    const path = join(dir, 'installed-plugins', key);
    cpSync(from, path, { recursive: true });
    reg.repos[key] = { kind: { type: 'Local', source_path: from }, installed_at: now(), updated_at: now(), path, plugins: { [manifest.name]: { version: manifest.version } } };
    writeJsonFile(registry, reg);
    const config = join(dir, 'config.toml');
    const enabled = new Set([...(existsSync(config) ? readFileSync(config, 'utf8') : '').matchAll(/"([^"]+)"/g)].map((m) => m[1]));
    enabled.add(manifest.name);
    writeFileSync(config, `[plugins]\nenabled = ${JSON.stringify([...enabled])}\n`);
    return ok(`Installed ${manifest.name} ${manifest.version}`);
  }
  if (sub === 'uninstall') {
    const key = holding(a);
    if (!key) return fail(`Plugin ${a} is not installed`);
    rmSync(reg.repos[key].path, { recursive: true, force: true });
    delete reg.repos[key];
    writeJsonFile(registry, reg);
    return ok(`Uninstalled ${a}`);
  }
  if (sub === 'update') return ok('Everything is up to date');
  return fail('unknown plugin command');
}

const APPS = { claude, codex, copilot, grok };

/** Runs app `app`'s fake command line with `args` against the home folder `home`. */
export function fakeAgentApp({ app, args, home, env = {} }) {
  const run = APPS[app];
  if (!run) return fail(`no fake app ${app}`, 127);
  try {
    return run(args, home, env);
  } catch (error) {
    return fail(String(error?.stack ?? error));
  }
}
