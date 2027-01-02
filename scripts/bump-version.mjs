#!/usr/bin/env node
/**
 * The one version of a release, in every file that keeps it: the workspace packages and what they pin of each other,
 * the agent plugins' manifests, the built-in types (`artifact-types/<type>/artifact-type.json`), Desktop, the
 * Cloudflare package, and the three lockfiles. The places are found by their paths ({@link PLACES}), so a new package,
 * plugin or type is taken along without a change here.
 *
 *   node scripts/bump-version.mjs <x.y.z> [--dry-run]   set it everywhere; an older version than the one here is refused
 *   node scripts/bump-version.mjs --check [<x.y.z>]     say which places have another version than packages/daemon
 *                                                       (or than the one given); exits 1 when any has
 *   node scripts/bump-version.mjs --list                each place and the version it has
 *
 * Every new text is made before the first file is written, so a file it cannot read changes nothing. It runs again on a
 * half-raised checkout: the version that is here already is taken too. It does not write CHANGELOG.md, commit or tag.
 *
 * A type's `formatVersion` stays: raise that one by hand, to the release that changes how the type writes its files
 * (docs/references/artifact-types.md).
 *
 * OPEN_ARTIFACTS_BUMP_ROOT points the script at another repository (its tests).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
/** The package whose version the release is named by. */
const RELEASE = 'packages/daemon/package.json';

/** Whether `version` is an x.y.z, with or without a pre-release part. */
export const isVersion = (version) => VERSION.test(version);

/** Below 0, 0 or above 0, as semver orders two versions. */
export function compareVersions(a, b) {
  const [left, right] = [a, b].map((version) => {
    const match = VERSION.exec(version);
    if (!match) throw new Error(`not a version: ${version}`);
    return { core: match.slice(1, 4).map(Number), pre: match[4]?.split('.') ?? [] };
  });
  for (let i = 0; i < 3; i++) if (left.core[i] !== right.core[i]) return left.core[i] - right.core[i];
  if (!left.pre.length || !right.pre.length) return right.pre.length - left.pre.length;
  for (let i = 0; i < Math.max(left.pre.length, right.pre.length); i++) {
    const [x, y] = [left.pre[i], right.pre[i]];
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    if (x === y) continue;
    const [nx, ny] = [x, y].map((part) => /^\d+$/.test(part));
    if (nx && ny) return Number(x) - Number(y);
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/** A place kept by a pattern of one line: group 1 is what goes before the version, group 2 the version. */
const line = (pattern, what) => ({
  read: (text) => [...text.matchAll(pattern)].map((match) => ({ what, version: match[2] })),
  write: (text, next) => text.replace(pattern, (all, before, version) => before + next + all.slice(before.length + version.length)),
});

/** Both of several kinds, one after the other. */
const all = (...kinds) => ({
  read: (text) => kinds.flatMap((kind) => kind.read(text)),
  write: (text, next) => kinds.reduce((now, kind) => kind.write(now, next), text),
});

const OURS = '@openartifactsai/';
const EXACT = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?`;
/** The file's own `"version"`: the one key of that name. */
const manifest = line(/("version":\s*")([^"]*)(?=")/g, 'version');
/** A package.json: its version, and the exact versions it pins of the others here. A range or a path stays. */
const pkg = all(line(/^( {2}"version":\s*")([^"]*)(?=")/gm, 'version'), line(new RegExp(`("${OURS}[\\w-]+":\\s*")(${EXACT})(?=")`, 'g'), 'pin'));

const DEPENDENCIES = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
/** A lockfile's own packages (`""` and the workspace folders), and what anything in it pins of them. */
function* lockVersions(lock) {
  if (typeof lock.version === 'string') yield { at: lock, key: 'version', what: 'version' };
  for (const [path, entry] of Object.entries(lock.packages ?? {})) {
    if (!/(^|\/)node_modules\//.test(path) && typeof entry.version === 'string') yield { at: entry, key: 'version', what: path || 'the root package' };
    for (const field of DEPENDENCIES) {
      for (const [name, wanted] of Object.entries(entry[field] ?? {})) {
        if (name.startsWith(OURS) && isVersion(wanted)) yield { at: entry[field], key: name, what: `${path || 'the root package'} pins ${name}` };
      }
    }
  }
}
const lockfile = {
  read: (text) => [...lockVersions(JSON.parse(text))].map(({ at, key, what }) => ({ what, version: at[key] })),
  write: (text, next) => {
    const lock = JSON.parse(text);
    for (const { at, key } of [...lockVersions(lock)]) at[key] = next;
    return `${JSON.stringify(lock, null, 2)}\n`;
  },
};

/** Where the version is kept: files by path, and how it is written in them. */
const PLACES = [
  { path: /^(?:packages\/[^/]+|plugins\/[^/]+|apps\/desktop|deploy\/cloudflare)\/package\.json$/, kind: pkg },
  // plugin.json, kimi.plugin.json, orca-plugin.json, .claude-plugin/plugin.json…
  { path: /^plugins\/[^/_][^/]*\/(?:\.[\w-]+\/)?(?:[\w-]+[.-])?plugin\.json$/, kind: manifest },
  { path: /^plugins\/zcode\/marketplace\.json$/, kind: manifest },
  { path: /^plugins\/[^/]+\/plugin\.yaml$/, kind: line(/^(version:\s*)(\S+)/gm, 'version') },
  { path: /^plugins\/[^/]+\/skills\/open-artifacts\/SKILL\.md$/, kind: line(/^(generated-by: open-artifacts )(\S+)/gm, 'generated-by') },
  { path: /^artifact-types\/[^/]+\/artifact-type\.json$/, kind: manifest },
  { path: /^(?:apps\/desktop\/|deploy\/cloudflare\/)?package-lock\.json$/, kind: lockfile },
];

/** The files of the repository that keep the version, each with its text and the versions in it. */
export function places(root) {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
  return [...new Set(files.split('\0'))].sort().flatMap((file) => {
    const place = PLACES.find(({ path }) => path.test(file));
    if (!place || !existsSync(join(root, file))) return [];
    const text = readFileSync(join(root, file), 'utf8');
    const versions = place.kind.read(text);
    if (!versions.length) throw new Error(`${file}: no version in it`);
    return [{ file, text, versions, kind: place.kind }];
  });
}

/** The version of the release here. */
export const currentVersion = (root) => JSON.parse(readFileSync(join(root, RELEASE), 'utf8')).version;

/** What has another version than `version`, as `file: what is x.y.z`. */
export function differences(root, version = currentVersion(root)) {
  return places(root).flatMap(({ file, versions }) => versions.filter((found) => found.version !== version).map((found) => `${file}: ${found.what} is ${found.version}`));
}

/** Sets `next` everywhere; `write: false` only says what would change. Returns the changed files. */
export function bump(root, next, { write = true } = {}) {
  if (!isVersion(next)) throw new Error(`not a version: ${next} (x.y.z)`);
  const here = currentVersion(root);
  if (compareVersions(next, here) < 0) throw new Error(`${next} is older than ${here}, the version here`);
  const changed = places(root).flatMap(({ file, text, kind }) => {
    const raised = kind.write(text, next);
    const wrong = kind.read(raised).find(({ version }) => version !== next);
    if (wrong) throw new Error(`${file}: ${wrong.what} would stay ${wrong.version}`);
    return raised === text ? [] : [{ file, raised }];
  });
  if (write) for (const { file, raised } of changed) writeFileSync(join(root, file), raised);
  return { from: here, files: changed.map(({ file }) => file) };
}

/** The tracked files that still say `version` after a bump, but for the changelog and lockfiles: a place this script may not know. */
export function leftovers(root, version) {
  try {
    const found = execFileSync('git', ['grep', '-lIF', '-e', version, '--', '.', ':!CHANGELOG.md', ':!*package-lock.json'], { cwd: root, encoding: 'utf8' });
    return found.split('\n').filter(Boolean);
  } catch {
    return []; // git grep exits 1 when nothing matches
  }
}

function main(args) {
  const root = process.env.OPEN_ARTIFACTS_BUMP_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..');
  const flags = args.filter((arg) => arg.startsWith('--'));
  const [given, ...more] = args.filter((arg) => !arg.startsWith('--')).map((arg) => arg.replace(/^v(?=\d)/, ''));
  const unknown = flags.find((flag) => !['--check', '--list', '--dry-run'].includes(flag));
  if (unknown || more.length || (!given && !flags.includes('--check') && !flags.includes('--list'))) {
    throw new Error(`${unknown ? `unknown option ${unknown}\n` : ''}usage: node scripts/bump-version.mjs <x.y.z> [--dry-run] | --check [<x.y.z>] | --list`);
  }
  if (flags.includes('--list')) {
    for (const { file, versions } of places(root)) console.log(`${file}  ${[...new Set(versions.map(({ version }) => version))].join(', ')}`);
    return;
  }
  if (flags.includes('--check')) {
    const wanted = given ?? currentVersion(root);
    const wrong = differences(root, wanted);
    if (wrong.length) throw new Error(`not ${wanted}:\n  ${wrong.join('\n  ')}\nSet one version everywhere with node scripts/bump-version.mjs <x.y.z>.`);
    console.log(`bump-version: ${wanted} in all ${places(root).length} files`);
    return;
  }
  const dryRun = flags.includes('--dry-run');
  const { from, files } = bump(root, given, { write: !dryRun });
  for (const file of files) console.log(`  ${file}`);
  console.log(`bump-version: ${from} -> ${given}, ${files.length} file${files.length === 1 ? '' : 's'}${dryRun ? ' to change (dry run)' : ' changed'}`);
  if (dryRun || from === given) return;
  const left = leftovers(root, from);
  if (left.length) console.log(`bump-version: ${from} is still in these; change them by hand if they mean the release:\n  ${left.join('\n  ')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`bump-version: ${error.message}`);
    process.exit(1);
  }
}
