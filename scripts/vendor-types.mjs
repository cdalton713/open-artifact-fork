/**
 * Vendors the built-in types with one shared type server, for the bundles that carry the daemon (the skill, so the
 * plugins and @openartifactsai/cli, and the DSH plugin):
 *
 *   vendor/type-server/                       the built server (scripts/build.mjs's dist/server/): cli.mjs, every
 *                                             editor, support.js, sheets.wasm, motion-tools.html, the PDF reader
 *   vendor/type-server/shared/                the editors' files that several of them have, each once
 *   vendor/type-server/files.json             where the files taken out of their place are (`moved`), and which types
 *                                             the engines are for (`types`): see `keepOnce`
 *   vendor/artifact-types/<type>/             each type's own files (manifest, SKILL.md, references), without scripts/
 *   vendor/artifact-types/<type>/scripts/cli.mjs
 *                                             a few lines that run the shared server's CLI (not for a page type:
 *                                             frame-host, vendored beside the daemon, runs its artifacts)
 *
 * In the repository each type's scripts/ is a whole copy of dist/server/, so a type folder works on its own once
 * installed; every copy carries every editor, as one background server serves every type. Seven such copies made the
 * bundles over 300 MB, so here they share one. The server finds its editors and engines beside its own file
 * (import.meta.url), and starts its background server from that file, so the shared copy serves every type.
 */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, posix, relative, sep } from 'node:path';
import { LEGACY_RUNTIME_FILES } from './legacy-runtime.mjs';
import { requiredAgentPluginEntries } from './plugin-wrappers.mjs';

const isDir = (path) => existsSync(path) && statSync(path).isDirectory();
const isFile = (path) => existsSync(path) && statSync(path).isFile();

/** Reads `BUILTIN_TYPE_IDS` from `packages/protocol/src/type-authoring.ts` as the single source of truth. */
export function readBuiltinTypeIds(repo) {
  const file = join(repo, 'packages', 'protocol', 'src', 'type-authoring.ts');
  const match = /BUILTIN_TYPE_IDS[^=]*=\s*(?:Object\.freeze\()?(\[[^\]]*\])/.exec(readFileSync(file, 'utf8'));
  if (!match) throw new Error(`Could not read BUILTIN_TYPE_IDS from ${relative(repo, file)}`);
  return JSON.parse(match[1].replace(/'/g, '"'));
}

/** Whether the type folder is a page type: its artifact-type.json says openArtifacts.style "page". */
export function isPageType(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, 'artifact-type.json'), 'utf8'))?.openArtifacts?.style === 'page';
  } catch {
    return false;
  }
}

/** The built-in types served by `type-server/` (every non-page built-in type). */
export function serverTypeIds(repo, types = readBuiltinTypeIds(repo)) {
  return types.filter((type) => !isPageType(join(repo, 'artifact-types', type)));
}

/**
 * Every file and folder `dist/server/` (and `vendor/type-server/`) must carry for all server-backed types to work.
 * `types`: the types an engine is for, when it is not for all of them. `files.json` carries this to the package, where
 * `open-artifacts runtime pack` leaves an engine out with its types.
 */
export function requiredTypeServerEntries(serverTypes) {
  return [
    { path: 'cli.mjs', kind: 'file' },
    { path: 'support.js', kind: 'file' },
    { path: 'sheets.wasm', kind: 'file', types: ['sheets'] },
    { path: 'motion-tools.html', kind: 'file', types: ['motion'] },
    { path: 'pdf-reader.mjs', kind: 'file', types: ['docs'] },
    { path: 'pdf-cmaps', kind: 'dir', types: ['docs'] },
    { path: 'shell/index.html', kind: 'file' },
    ...serverTypes.map((type) => ({ path: `editors/${type}/index.html`, kind: 'file' })),
    ...(serverTypes.includes('docs') ? [{ path: 'editors/docs/draw.html', kind: 'file' }] : []),
  ];
}

/** `files.json` in the type server's folder: the name `packages/type-server/src/page-files.ts` reads. */
export const PAGE_FILES = 'files.json';

/** The places of a type server's files that are kept elsewhere (`moved` in its `files.json`); none in `dist/server/`. */
export function movedFiles(serverDir) {
  try {
    return JSON.parse(readFileSync(join(serverDir, PAGE_FILES), 'utf8')).moved ?? {};
  } catch {
    return {};
  }
}

/** Paths missing from a built type server directory (`dist/server/` or `vendor/type-server/`). */
export function missingTypeServerFiles(serverDir, serverTypes) {
  const moved = movedFiles(serverDir);
  return requiredTypeServerEntries(serverTypes)
    .filter(({ path, kind }) => (kind === 'dir' ? !isDir(join(serverDir, path)) : !isFile(join(serverDir, path)) && !(moved[path] && isFile(join(serverDir, moved[path])))))
    .map(({ path }) => path);
}

/** Paths missing from a built skill folder (`skills/open-artifacts/`) before it can be packaged or shipped. */
export function missingSkillVendorFiles(skillDir, { repo, types = readBuiltinTypeIds(repo) }) {
  const serverTypes = serverTypeIds(repo, types);
  const required = [
    { path: 'scripts/open-artifacts.mjs', kind: 'file' },
    { path: 'vendor/open-artifacts.mjs', kind: 'file' },
    { path: 'vendor/runtime.json', kind: 'file' },
    { path: 'vendor/CHANGELOG.md', kind: 'file' },
    // The old entry and bundle, so the harness-kit and daemon of 0.22 still take the folder for a runtime.
    ...LEGACY_RUNTIME_FILES.map((path) => ({ path, kind: 'file' })),
    { path: 'vendor/shell/index.html', kind: 'file' },
    { path: 'vendor/home/index.html', kind: 'file' },
    { path: 'vendor/frame-host/frame-host.mjs', kind: 'file' },
    { path: 'vendor/harnesses', kind: 'dir' },
    ...types.map((type) => ({ path: `vendor/artifact-types/${type}/artifact-type.json`, kind: 'file' })),
    ...serverTypes.map((type) => ({ path: `vendor/artifact-types/${type}/scripts/cli.mjs`, kind: 'file' })),
    // The agent apps' plugins without the skill, which the `agents` command assembles (scripts/plugin-wrappers.mjs).
    ...requiredAgentPluginEntries().map((path) => ({ path, kind: 'dir' })),
  ];
  return [
    ...required.filter(({ path, kind }) => (kind === 'dir' ? !isDir(join(skillDir, path)) : !isFile(join(skillDir, path)))).map(({ path }) => path),
    ...missingTypeServerFiles(join(skillDir, 'vendor', 'type-server'), serverTypes).map((path) => `vendor/type-server/${path}`),
  ];
}

/** Fails fast when a built skill folder is missing any daemon, Shell, frame-host, editor or type file. */
export function assertSkillVendorComplete(skillDir, { repo, types = readBuiltinTypeIds(repo), label = 'build' }) {
  const missing = missingSkillVendorFiles(skillDir, { repo, types });
  if (missing.length > 0) {
    throw new Error(
      `${label}: ${relative(repo, skillDir) || skillDir} is incomplete (missing ${missing.join(', ')}). Run npm run build, then node scripts/build-skill.mjs.`,
    );
  }
}

/** What a type's scripts/cli.mjs says: run the shared server's CLI (vendor/type-server/cli.mjs). */
const SHIM = `#!/usr/bin/env node
// The built-in types share one type server, ../../../type-server/ (its editors, engines and pages), instead of a copy
// each. Written by scripts/vendor-types.mjs; do not edit.
import { main } from '../../../type-server/cli.mjs';

try {
  const code = await main(process.argv.slice(2));
  if (code >= 0) process.exit(code);
} catch (error) {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exit(1);
}
`;

/** The files under `dir`, from it, with `/`; none when it is not there. */
const filesUnder = (dir) =>
  isDir(dir)
    ? readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/'))
        .sort()
    : [];

/**
 * Keeps each file of the vendored type server once, and writes `files.json`, by which the server finds the others
 * (`packages/type-server/src/page-files.ts`). Only what is the same byte for byte goes, never a file by its name:
 *
 * - a file of the server's Shell that the daemon's Shell (`vendor/shell/`) has too: the daemon's stays;
 * - a file of an editor's `assets/` that a file beside `cli.mjs` or of the daemon's Shell is already: that one stays;
 * - one that several editors have: it goes to `shared/`, named by what it holds.
 *
 * An editor's own pages (`editors/<type>/*.html`) stay in place: that they are there is how a reader knows the editor is.
 */
export function keepOnce(server, vendor) {
  const hashOf = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
  const moved = {};
  const take = (place, to) => {
    moved[place] = to;
    rmSync(join(server, place));
  };

  /** What stays where it is, by its bytes. */
  const kept = new Map();
  for (const file of filesUnder(join(vendor, 'shell'))) kept.set(hashOf(join(vendor, 'shell', file)), `../shell/${file}`);
  for (const file of filesUnder(join(server, 'shell'))) {
    const beside = `../shell/${file}`;
    if (isFile(join(server, beside)) && hashOf(join(server, beside)) === hashOf(join(server, 'shell', file))) take(`shell/${file}`, beside);
  }
  for (const entry of readdirSync(server, { withFileTypes: true })) if (entry.isFile()) kept.set(hashOf(join(server, entry.name)), entry.name);

  const several = new Map();
  for (const type of isDir(join(server, 'editors')) ? readdirSync(join(server, 'editors')).sort() : []) {
    for (const file of filesUnder(join(server, 'editors', type, 'assets'))) {
      const place = posix.join('editors', type, 'assets', file);
      const hash = hashOf(join(server, place));
      if (kept.has(hash)) take(place, kept.get(hash));
      else several.set(hash, [...(several.get(hash) ?? []), place]);
    }
  }
  for (const [hash, places] of several) {
    if (places.length < 2) continue;
    const to = `shared/${hash.slice(0, 16)}${extname(places[0])}`;
    mkdirSync(join(server, 'shared'), { recursive: true });
    renameSync(join(server, places[0]), join(server, to));
    moved[places[0]] = to;
    for (const place of places.slice(1)) take(place, to);
  }

  // Folders this left empty.
  for (const dir of [...new Set(Object.keys(moved).map((place) => dirname(place)))].sort((a, b) => b.length - a.length)) {
    for (let at = dir; at !== '.' && isDir(join(server, at)) && readdirSync(join(server, at)).length === 0; at = dirname(at)) rmdirSync(join(server, at));
  }
  const types = Object.fromEntries(requiredTypeServerEntries([]).filter((entry) => entry.types).map((entry) => [entry.path, entry.types]));
  const list = { moved: Object.fromEntries(Object.entries(moved).sort(([a], [b]) => (a < b ? -1 : 1))), types };
  writeFileSync(join(server, PAGE_FILES), `${JSON.stringify(list, null, 1)}\n`);
  return list;
}

/**
 * Copies the built server once into `<vendor>/type-server/` and each type of `types` into
 * `<vendor>/artifact-types/<type>/` with a scripts/cli.mjs that runs it. `<vendor>/shell/` is there first: the server
 * keeps no second copy of it ({@link keepOnce}).
 *
 * Refuses an incomplete `dist/server/` (for example, a partial or interrupted editor build) by default so
 * packaged skills and plugins can never ship with missing editors.
 */
export function vendorTypes({ repo, vendor, types, warn = console.warn, log = () => {}, strict = true }) {
  const server = join(repo, 'dist', 'server');
  const shared = join(vendor, 'type-server');
  const serverTypes = serverTypeIds(repo, types);
  rmSync(shared, { recursive: true, force: true });
  const missingBefore = missingTypeServerFiles(server, serverTypes);
  const built = missingBefore.length === 0;
  if (built) {
    cpSync(server, shared, { recursive: true });
    // Re-check after copying to catch a concurrent build emptying an editor folder mid-copy.
    const missingAfter = missingTypeServerFiles(shared, serverTypes);
    if (missingAfter.length > 0) {
      rmSync(shared, { recursive: true, force: true });
      const message = `the type server (${relative(repo, server)}) changed during copy (missing ${missingAfter.join(', ')}); wait for npm run build to finish and retry.`;
      if (strict) throw new Error(message);
      warn(message);
      return;
    }
    const { moved } = keepOnce(shared, vendor);
    log(`vendor/type-server/ (${Object.keys(moved).length} files kept once)`);
  } else {
    const message = `the type server (${relative(repo, server)}) is incomplete (missing ${missingBefore.join(', ')}); run npm run build first.`;
    if (strict) throw new Error(message);
    warn(`${message} The types' pages will not open.`);
  }

  for (const type of types) {
    const from = join(repo, 'artifact-types', type);
    const to = join(vendor, 'artifact-types', type);
    if (!isDir(from)) {
      const message = `the ${type} type: ${relative(repo, from)} is not there.`;
      if (strict) throw new Error(message);
      warn(`${message} Skipped.`);
      continue;
    }
    rmSync(to, { recursive: true, force: true });
    const ownScripts = join(from, 'scripts') + sep;
    cpSync(from, to, {
      recursive: true,
      filter: (path) => basename(path) !== 'node_modules' && !(path + sep).startsWith(ownScripts),
    });
    // A page type (openArtifacts.style "page") has no CLI of its own: frame-host runs its artifacts.
    if (built && !isPageType(from)) {
      mkdirSync(join(to, 'scripts'), { recursive: true });
      writeFileSync(join(to, 'scripts', 'cli.mjs'), SHIM, { mode: 0o755 });
    }
  }
}
