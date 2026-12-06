/**
 * Stand-ins for the command lines of Claude Code, Codex, GitHub Copilot CLI, Grok Build, Hermes Agent, Pi, OMP, Devin,
 * Orca and DeepSeek Harness, as far as their plugin commands go, and for `node` rendering a skill and `ps`: each writes
 * its registry the way the real one does (the shapes and the exit codes measured on macOS where the app was there,
 * `packages/daemon/test/fixtures/agent-apps/`), under the home folder it is given, and nothing else.
 *
 *   fakeAgentApp({ app, args, home, env })  →  { code, stdout, stderr }
 *
 * The `agents` engine's unit tests run it in process (as their `exec`); the e2e suite `agents` runs it as programs
 * (`fake-agent-bin.mjs`, behind a `claude`, `codex`, … script on PATH, or inside a fake `.app`).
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
 *   hermes   plugins enable|disable of a name with no folder in plugins/ exits 1; enable of one already on exits 0;
 *            config set writes plugins.entries (config.yaml, plus a JSON copy of the entries beside it)
 *   node     <launcher> skill install --command X --dir D: writes D/X/SKILL.md (generated-by: the version in the
 *            launcher's ../../vendor/runtime.json); a launcher that is not there exits 1
 *   pi       install <source> replaces the settings.json entry of the same package; remove of one not listed exits 1
 *   omp      plugin install <name>@<version>; plugin uninstall of one not installed exits 1 (from its source, not run)
 *   devin    signed out (no ~/.config/devin/fake-signed-in) every plugins command exits 1 with Devin's sentence;
 *            signed in, what it installed is in fake-plugins.json (where the real one keeps it is not known)
 *   orca     not running (no orca-runtime.json) exits 1 with runtime_unavailable; an install exits 3 with
 *            approval_required and the fingerprint until run again with --approve <it> (then kept for updates)
 *   dsh      plugin --profile <p> add|remove <package>: the profile's package.json and node_modules; the desktop
 *            profile must exist; remove of a missing package exits 1
 *   dsh-cli  npm's dsh (`@deepseek-ai/dsh`) on PATH: as dsh, but it refuses the desktop profile, and without a pnpm on
 *            PATH it exits 127 and says so
 *   ps       the lines of ~/.fake-ps
 */

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, delimiter, join, resolve } from 'node:path';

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

/** Hermes's `config.yaml`: the plugin lists (block lists, as Hermes writes them) and the entries set. */
function readHermes(file) {
  const lines = existsSync(file) ? readFileSync(file, 'utf8').split(/\r?\n/) : [];
  const list = (key) => {
    const at = lines.findIndex((line) => line === `  ${key}:`);
    const out = [];
    for (let i = at + 1; at >= 0 && i < lines.length && lines[i].startsWith('    - '); i++) out.push(lines[i].slice(6).trim());
    return out;
  };
  const entries = readJson(`${file}.entries.json`, {});
  return { enabled: list('enabled'), disabled: list('disabled'), entries };
}
function writeHermes(file, config) {
  const block = (key, items) => (items.length ? [`  ${key}:`, ...items.map((item) => `    - ${item}`)] : [`  ${key}: []`]);
  const entries = Object.entries(config.entries).flatMap(([name, values]) => [`    ${name}:`, ...Object.entries(values).map(([k, v]) => `      ${k}: ${v}`)]);
  mkdirSync(resolve(file, '..'), { recursive: true });
  writeFileSync(file, ['plugins:', ...block('enabled', config.enabled), ...block('disabled', config.disabled), ...(entries.length ? ['  entries:', ...entries] : []), ''].join('\n'));
  writeJsonFile(`${file}.entries.json`, config.entries);
}

/** Hermes Agent 0.23.4: `plugins enable|disable` of a name with a folder in `plugins/` (else exit 1), `config set`. */
function hermes(args, home, env) {
  const dir = env.HERMES_HOME || join(home, '.hermes');
  const file = join(dir, 'config.yaml');
  const [group, sub, name, value] = args;
  const config = readHermes(file);
  if (group === 'plugins' && (sub === 'enable' || sub === 'disable')) {
    if (!existsSync(join(dir, 'plugins', name))) return fail(`No plugin named '${name}'. Run \`hermes plugins list\` to see the exact names.`);
    const on = sub === 'enable';
    if ((on ? config.enabled : config.disabled).includes(name)) return ok(`Plugin '${name}' is already ${on ? 'enabled' : 'disabled'}.`);
    config.enabled = on ? [...config.enabled, name] : config.enabled.filter((item) => item !== name);
    config.disabled = on ? config.disabled.filter((item) => item !== name) : [...config.disabled, name];
    writeHermes(file, config);
    return ok(on ? `✓ Plugin ${name} enabled.\n  Non-interactive session: capabilities NOT granted (fail closed).` : `⊘ Plugin ${name} disabled.`);
  }
  if (group === 'config' && sub === 'set') {
    const match = /^plugins\.entries\.([^.]+)\.(.+)$/.exec(name ?? '');
    if (!match) return fail(`unknown key ${name}`);
    config.entries[match[1]] = { ...(config.entries[match[1]] ?? {}), [match[2]]: value };
    writeHermes(file, config);
    return ok(`✓ Set ${name} = ${value} in ${file}`);
  }
  return fail('unknown command', 2);
}

/** `node <launcher> skill install --command X --dir D --harness H`: the skill the launcher's runtime renders. */
function node(args) {
  const [script, group, sub, ...rest] = args;
  if (!script || !existsSync(script)) return fail(`Error: Cannot find module '${script}'`);
  if (group !== 'skill' || sub !== 'install') return fail('unknown command');
  const flag = (name) => rest[rest.indexOf(`--${name}`) + 1];
  const version = readJson(join(script, '..', '..', 'vendor', 'runtime.json'), {})?.version ?? '0.0.0';
  const file = join(flag('dir'), flag('command'), 'SKILL.md');
  if (existsSync(file) && !/^generated-by:/m.test(readFileSync(file, 'utf8'))) return fail(`${file} was not written by Open Artifacts: it stays.`);
  mkdirSync(resolve(file, '..'), { recursive: true });
  writeFileSync(file, `---\nname: ${flag('command')}\ndescription: Open Artifacts for ${flag('harness')}\ngenerated-by: open-artifacts ${version}\netag: fake\n---\n\nThe skill.\n`);
  return ok(`Wrote ${file} (etag fake).`);
}

/** An npm source's name and version (`npm:pi-open-artifacts@0.25.0`, `omp-open-artifacts@0.25.0`). */
const npmSpec = (source) => {
  const spec = String(source ?? '').replace(/^npm:/, '');
  const at = spec.indexOf('@', 1);
  return at > 0 ? [spec.slice(0, at), spec.slice(at + 1)] : [spec, null];
};
const placePackage = (modules, name, version) => {
  rmSync(join(modules, name), { recursive: true, force: true });
  writeJsonFile(join(modules, name, 'package.json'), { name, version: version ?? '0.0.0' });
};

/** Pi: `install <source>` replaces the settings entry of the same package; `remove` of what is not listed exits 1. */
function pi(args, home, env) {
  const dir = env.PI_CODING_AGENT_DIR || join(home, '.pi', 'agent');
  const settings = join(dir, 'settings.json');
  const [sub, source] = args;
  const s = readJson(settings, {});
  const packages = Array.isArray(s.packages) ? s.packages : [];
  const [name, version] = npmSpec(source);
  const same = (entry) => npmSpec(typeof entry === 'string' ? entry : entry?.source)[0] === name;
  if (sub === 'install') {
    writeJsonFile(settings, { ...s, packages: [...packages.filter((entry) => !same(entry)), source] });
    placePackage(join(dir, 'npm', 'node_modules'), name, version);
    return ok(`Installing ${source}...\nInstalled ${source}`);
  }
  if (sub === 'remove' || sub === 'uninstall') {
    if (!packages.some(same)) return fail(`No matching package found for ${source}`);
    writeJsonFile(settings, { ...s, packages: packages.filter((entry) => !same(entry)) });
    rmSync(join(dir, 'npm', 'node_modules', name), { recursive: true, force: true });
    return ok(`Removed ${source}`);
  }
  return fail('unknown command');
}

/** OMP (as read from its source): `plugin install <name>@<version>`, `plugin uninstall <name>` (not installed: exit 1). */
function omp(args, home) {
  const dir = join(home, '.omp', 'plugins');
  const [group, sub, spec] = args;
  if (group !== 'plugin') return fail('unknown command');
  const pkg = readJson(join(dir, 'package.json'), {});
  const deps = pkg.dependencies ?? {};
  if (sub === 'install') {
    const [name, version] = npmSpec(spec);
    writeJsonFile(join(dir, 'package.json'), { ...pkg, dependencies: { ...deps, [name]: version ?? 'latest' } });
    placePackage(join(dir, 'node_modules'), name, version);
    return ok(`✓ Installed ${name}@${version}`);
  }
  if (sub === 'uninstall') {
    if (!(spec in deps)) return fail(`✗ ${spec} is not installed`);
    delete deps[spec];
    writeJsonFile(join(dir, 'package.json'), { ...pkg, dependencies: deps });
    rmSync(join(dir, 'node_modules', spec), { recursive: true, force: true });
    return ok(`✓ Uninstalled ${spec}`);
  }
  return fail('unknown plugin command');
}

/** Devin: signed in when `~/.config/devin/fake-signed-in` is there (the real one: exit 1 and the sentence below). */
function devin(args, home) {
  const dir = join(home, '.config', 'devin');
  const state = join(dir, 'fake-plugins.json');
  if (args[0] !== 'plugins') return fail('unknown command');
  if (!existsSync(join(dir, 'fake-signed-in'))) return fail('Error: You must be logged in to manage plugins. Run `devin auth login` first.');
  const plugins = readJson(state, {});
  const [, sub] = args;
  const rest = args.slice(2).filter((arg) => !arg.startsWith('-'));
  if (sub === 'install') {
    const manifest = readJson(join(rest[0], 'plugin.json'), null);
    if (!manifest?.name) return fail(`No plugin manifest in ${rest[0]}`);
    plugins[manifest.name] = { path: resolve(rest[0]), version: manifest.version };
    writeJsonFile(state, plugins);
    return ok(`Installed ${manifest.name} ${manifest.version} (local)`);
  }
  if (sub === 'remove') {
    if (!plugins[rest[0]]) return fail(`Plugin ${rest[0]} is not installed`);
    delete plugins[rest[0]];
    writeJsonFile(state, plugins);
    return ok(`Removed ${rest[0]}`);
  }
  return fail('unknown plugins command');
}

/** Orca: only while it runs (`orca-runtime.json`); a plugin that runs code needs `--approve <fingerprint>` once. */
function orca(args, home) {
  const dir = join(home, 'Library', 'Application Support', 'orca');
  const lockFile = join(dir, 'plugins', 'plugins.lock.json');
  const answer = (code, error) => ({ code, stdout: JSON.stringify({ id: 'local', ok: false, error, _meta: { runtimeId: null } }, null, 2), stderr: '' });
  if (args[0] !== 'plugin') return fail('unknown command');
  if (!existsSync(join(dir, 'orca-runtime.json'))) return answer(1, { code: 'runtime_unavailable', message: `Could not read Orca runtime metadata at ${join(dir, 'orca-runtime.json')}.` });
  const [, sub, target] = args;
  const approve = args.includes('--approve') ? args[args.indexOf('--approve') + 1] : null;
  const lock = readJson(lockFile, { version: 1, plugins: {} });
  if (sub === 'install') {
    const match = /^([\w.-]+)\/([\w.-]+)@v?(.+)$/.exec(target ?? '');
    if (!match) return answer(1, { code: 'invalid_argument', message: `Cannot install ${target}` });
    const [, owner, repo, version] = match;
    const id = repo === 'open-artifacts-orca' ? 'open-artifacts' : repo;
    const key = `${owner.toLowerCase()}.${id}`;
    const fingerprint = `ap1-${Buffer.from(`${key}@${version}`).toString('hex').slice(0, 32)}`;
    const kept = lock.plugins[key]?.approved === true;
    if (!kept && approve !== fingerprint) {
      return answer(3, {
        code: 'approval_required',
        message: `Installing ${key} ${version} needs approval.\nTo approve, run the same command again with --approve ${fingerprint}`,
        data: { pluginKey: key, version, approvalFingerprint: fingerprint, grants: { execution: 'trusted-worker', capabilities: [{ kind: 'agent:read' }, { kind: 'workspace:read' }] } },
      });
    }
    const hash = Buffer.from(`${key}${version}`).toString('hex').padEnd(64, '0').slice(0, 64);
    rmSync(join(dir, 'plugins', key), { recursive: true, force: true });
    writeJsonFile(join(dir, 'plugins', key, hash, 'orca-plugin.json'), { id, version });
    writeFileSync(join(dir, 'plugins', key, 'current'), hash);
    lock.plugins[key] = { pluginKey: key, version, source: { kind: 'git', url: `https://github.com/${owner}/${repo}`, ref: `v${version}` }, approved: true };
    writeJsonFile(lockFile, lock);
    return ok(JSON.stringify({ id: 'local', ok: true, result: { pluginKey: key, version, approval: kept ? 'kept' : 'approve-flag' } }));
  }
  if (sub === 'uninstall') {
    if (!lock.plugins[target]) return answer(1, { code: 'plugin_not_found', message: `No plugin ${target}` });
    delete lock.plugins[target];
    writeJsonFile(lockFile, lock);
    rmSync(join(dir, 'plugins', target), { recursive: true, force: true });
    return ok(JSON.stringify({ id: 'local', ok: true, result: { pluginKey: target } }));
  }
  return fail('unknown plugin command');
}

/** DeepSeek Harness's own command line: `plugin --profile <p> add|remove <package>` (pnpm in the profile's folder). */
function dsh(args, home, env) {
  const root = env.DSH_HOME || join(home, '.dsh');
  if (args[0] !== 'plugin' || args[1] !== '--profile') return fail('unknown command');
  const [, , profile, sub, spec] = args;
  const dir = join(root, 'profiles', profile);
  if (profile === 'desktop' && !existsSync(join(dir, 'package.json'))) return fail('dsh: Error: Open DeepSeek Harness Desktop once to initialize its profile, then fully quit it before running dsh plugin --profile desktop.');
  const pkg = readJson(join(dir, 'package.json'), { name: `dsh-profile-${profile}`, private: true });
  const deps = pkg.dependencies ?? {};
  const [name, version] = npmSpec(spec);
  if (sub === 'add') {
    writeJsonFile(join(dir, 'package.json'), { ...pkg, dependencies: { ...deps, [name]: version ?? 'latest' } });
    placePackage(join(dir, 'node_modules'), name, version);
    return ok(`dependencies:\n+ ${name} ${version}\n\nDone`);
  }
  if (sub === 'remove') {
    if (!(name in deps)) return { code: 1, stdout: `[ERR_PNPM_CANNOT_REMOVE_MISSING_DEPS] Cannot remove '${name}': project has no dependencies of any kind`, stderr: 'dsh: plugin command failed' };
    delete deps[name];
    writeJsonFile(join(dir, 'package.json'), { ...pkg, dependencies: deps });
    rmSync(join(dir, 'node_modules', name), { recursive: true, force: true });
    return ok(`dependencies:\n- ${name}\n\nDone`);
  }
  return fail('unknown plugin command');
}

/** npm's dsh: the app's own reserves the desktop profile, and it runs the pnpm on PATH, not the app's. */
function dshCli(args, home, env) {
  if (args[0] === 'plugin' && args[1] === '--profile' && String(args[2]).toLowerCase() === 'desktop') return fail('error: profile "desktop" is managed exclusively by the Electron application');
  const dirs = String(env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean);
  if (!dirs.some((dir) => ['pnpm', 'pnpm.cmd', 'pnpm.exe'].some((file) => existsSync(join(dir, file))))) {
    return fail('dsh: pnpm was not found; install pnpm and make it available on PATH.\ndsh: plugin command failed; diagnostics: dsh-plugin.log', 127);
  }
  return dsh(args, home, env);
}

/** `ps -axo args=`: the lines of `~/.fake-ps` (the processes a test says run). */
function ps(_args, home) {
  return ok(existsSync(join(home, '.fake-ps')) ? readFileSync(join(home, '.fake-ps'), 'utf8').trim() : '');
}

const APPS = { claude, codex, copilot, grok, hermes, node, pi, omp, devin, orca, dsh, 'dsh-cli': dshCli, ps };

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
