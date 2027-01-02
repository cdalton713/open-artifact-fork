/**
 * Packaging a runtime for an app that offers some of the built-in types only: a copy of an `@openartifactsai/cli` folder
 * with the types the app lists (`open-artifacts runtime pack`). A step of the app's own build; nothing of it runs where
 * the app is installed.
 *
 * Most of a runtime is the types' pages: each has an editor, and some an engine. What belongs to a type that is not
 * listed stays out, except its `artifact-type.json`, by which the daemon knows the type and can say why it does not open
 * here. `vendor/runtime.json` says which types there are (`types`), and that this is a packaged copy (`packed`).
 *
 * A list that grows later is packed again from the whole runtime: nothing is added on the person's computer.
 */

import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, posix, resolve } from 'node:path';
import { BUILTIN_TYPE_IDS, OpenArtifactsError } from '@openartifactsai/protocol';
import { copiedFromRuntime, isWholeRuntime } from './runtime-copy.ts';
import { realOrResolved, runtimeInfo, within } from './runtimes.ts';

/** Options of {@link packRuntime}. */
export interface PackRuntimeOptions {
  /** The runtime to take from: the folder of `@openartifactsai/cli`, or what an earlier call made of it. */
  from: string;
  /** Where the copy goes: a folder that is not there yet, is empty, or holds an earlier copy, which is replaced. */
  to: string;
  /** The built-in types to put in, by id. One that a listed type uses goes in with it. */
  types: readonly string[];
  /** Keep the types the copy in `to` has, too. */
  add?: boolean;
}

/** What {@link packRuntime} made. */
export interface PackedRuntime {
  dir: string;
  version: string;
  /** The built-in types in it. */
  types: string[];
  /** Those of them that nobody listed: a listed type uses them. */
  added: string[];
  /** The built-in types of `from` that are not in it. */
  left: string[];
  files: number;
  bytes: number;
  /** The size of `from`, to compare. */
  sourceBytes: number;
}

const TYPES = 'vendor/artifact-types';
const PAGES = 'vendor/type-server';
const MANIFEST = 'artifact-type.json';
/** In {@link PAGES}: where the files are that several types share, and which engine is whose (`scripts/vendor-types.mjs`). */
const PAGE_FILES = 'files.json';
const ABOUT = 'vendor/runtime.json';

const invalid = (message: string, fix?: string): OpenArtifactsError => new OpenArtifactsError('invalid_argument', `runtime pack: ${message}`, fix ? { fix } : {});

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

/** The files below `root`, as `/` paths from it, without a `node_modules` of the runtime's own. */
function filesOf(root: string, below = ''): string[] {
  return readdirSync(join(root, below), { withFileTypes: true }).flatMap((entry) => {
    const path = posix.join(below, entry.name);
    if (!copiedFromRuntime(root, join(root, path))) return [];
    return entry.isDirectory() ? filesOf(root, path) : [path];
  });
}

const inOrder = (ids: Iterable<string>): string[] => {
  const place = (id: string): number => (BUILTIN_TYPE_IDS.includes(id) ? BUILTIN_TYPE_IDS.indexOf(id) : BUILTIN_TYPE_IDS.length);
  return [...new Set(ids)].sort((a, b) => place(a) - place(b) || a.localeCompare(b));
};

/** The built-in types a runtime has everything of. */
function typesIn(dir: string): string[] {
  const packed = runtimeInfo(dir)?.types;
  return inOrder(readdirSync(join(dir, TYPES)).filter((id) => existsSync(join(dir, TYPES, id, MANIFEST)) && (!packed || packed.includes(id))));
}

/** The listed types with the ones they use (`openArtifacts.uses` of their manifests), and those one uses in turn. */
function withUsed(from: string, listed: readonly string[], there: readonly string[]): string[] {
  const types = new Set(listed);
  for (const id of types) {
    const uses = readJson<{ openArtifacts?: { uses?: unknown } }>(join(from, TYPES, id, MANIFEST))?.openArtifacts?.uses;
    for (const used of Array.isArray(uses) ? uses : []) if (there.includes(used)) types.add(used);
  }
  return inOrder(types);
}

/** `files.json` for the types kept, and which files of the pages' folder are not needed. */
function pagesFor(from: string, types: ReadonlySet<string>): { list: { moved: Record<string, string>; types: Record<string, string[]> }; keeps: (place: string) => boolean } {
  const list = readJson<{ moved?: Record<string, string>; types?: Record<string, string[]> }>(join(from, PAGES, PAGE_FILES));
  if (!list?.moved || !list.types) {
    throw new OpenArtifactsError('unsupported', `runtime pack: ${from} does not say which of its files belong to which type (${PAGES}/${PAGE_FILES}).`, { fix: 'Take the runtime from a newer @openartifactsai/cli.' });
  }
  const owners = (place: string): readonly string[] | null => {
    const [top = '', second = ''] = place.split('/');
    return top === 'editors' ? [second] : (list.types![top] ?? null);
  };
  const wanted = (place: string): boolean => owners(place)?.some((id) => types.has(id)) ?? true;
  const moved = Object.fromEntries(Object.entries(list.moved).filter(([place]) => wanted(place)));
  const pointedAt = new Set(Object.values(moved));
  // A file of `shared/` has no place of its own: it is there for those that point to it.
  const keeps = (place: string): boolean => pointedAt.has(place) || (!place.startsWith('shared/') && wanted(place));
  const engines = Object.entries(list.types).map(([name, ids]): [string, string[]] => [name, ids.filter((id) => types.has(id))]);
  return { list: { moved, types: Object.fromEntries(engines.filter(([, ids]) => ids.length)) }, keeps };
}

/** A path with the links of what is there of it resolved: a folder to be made may be named through one. */
function realPlace(path: string): string {
  if (existsSync(path) || dirname(path) === path) return realOrResolved(path);
  return join(realPlace(dirname(path)), basename(path));
}

/** Whether `to` may be written: nothing there, an empty folder, or an earlier copy. */
function checkTarget(from: string, to: string): void {
  if (within(from, realPlace(to)) || within(realPlace(to), from)) throw invalid(`${to} and the runtime it is made from (${from}) must not be inside one another.`);
  if (!existsSync(to)) return;
  if (!lstatSync(to).isDirectory()) throw invalid(`${to} is there and is not a folder.`);
  if (readdirSync(to).length && !packedAt(to)) throw invalid(`${to} is not empty, and holds no runtime that runtime pack made.`, 'Name a new folder.');
}

const packedAt = (dir: string): boolean => !!runtimeInfo(dir) && readJson<{ packed?: unknown }>(join(dir, ABOUT))?.packed === true;

/**
 * Makes a runtime with the built-in types `types` out of the runtime `from`, in `to`. The copy is written beside `to` and
 * moved there whole. Refused (`invalid_argument`) for a type `from` does not have and for a folder with anything else in
 * it.
 */
export function packRuntime(options: PackRuntimeOptions): PackedRuntime {
  const from = resolve(options.from);
  const to = resolve(options.to);
  const info = runtimeInfo(from);
  if (!info?.version || !isWholeRuntime(from) || !existsSync(join(from, ABOUT)) || !existsSync(join(from, TYPES))) {
    throw invalid(`${from} is not the folder of an @openartifactsai/cli.`, 'Name one: npm install @openartifactsai/cli, then node_modules/@openartifactsai/cli.');
  }
  checkTarget(from, to);
  if (options.add && !packedAt(to)) throw invalid(`${to} holds no runtime that runtime pack made, to add types to.`, 'List every type the app needs (--types).');

  const there = typesIn(from);
  const listed = options.types.map((id) => id.trim()).filter(Boolean);
  const unknown = listed.filter((id) => !there.includes(id));
  if (unknown.length) throw invalid(`${from} has no ${unknown.join(', ')}.`, `It has ${there.join(', ')}.`);
  if (!listed.length) throw invalid('no type is listed.', `List the ones the app offers, of ${there.join(', ')}.`);
  const before = options.add ? typesIn(to) : [];
  const gone = before.filter((id) => !there.includes(id));
  if (gone.length) throw invalid(`${to} has ${gone.join(', ')}, which ${from} has not.`, 'Take the runtime from the whole @openartifactsai/cli.');
  const asked = inOrder([...before, ...listed]);
  const types = withUsed(from, asked, there);
  const kept = new Set(types);

  const pages = pagesFor(from, kept);
  const keeps = (path: string): boolean => {
    if (path.startsWith(`${PAGES}/`)) return pages.keeps(path.slice(PAGES.length + 1));
    const [id = '', ...file] = path.startsWith(`${TYPES}/`) ? path.slice(TYPES.length + 1).split('/') : [];
    return !id || !there.includes(id) || kept.has(id) || file.join('/') === MANIFEST;
  };

  mkdirSync(dirname(to), { recursive: true });
  const aside = (what: string): string => join(dirname(to), `.${basename(to)}.${what}-${process.pid}-${randomBytes(4).toString('hex')}`);
  const staging = aside('packing');
  const result: PackedRuntime = { dir: to, version: info.version, types, added: types.filter((id) => !asked.includes(id)), left: there.filter((id) => !kept.has(id)), files: 0, bytes: 0, sourceBytes: 0 };
  const about = readJson<Record<string, unknown>>(join(from, ABOUT)) ?? {};
  // A copy with every type is a whole runtime: it says no types, as one that was never packed.
  const whole = !result.left.length && !info.types;
  const written: Record<string, unknown> = {
    [ABOUT]: { ...about, packed: true, ...(whole ? {} : { types }) },
    [`${PAGES}/${PAGE_FILES}`]: pages.list,
  };
  try {
    for (const path of filesOf(from)) {
      const source = join(from, path);
      const { size } = lstatSync(source);
      result.sourceBytes += size;
      if (!keeps(path)) continue;
      const target = join(staging, path);
      mkdirSync(dirname(target), { recursive: true });
      if (written[path]) writeFileSync(target, `${JSON.stringify(written[path], null, 2)}\n`);
      else if (lstatSync(source).isSymbolicLink()) symlinkSync(readlinkSync(source), target);
      else copyFileSync(source, target);
      result.files += 1;
      result.bytes += lstatSync(target).size;
    }
    if (existsSync(to)) {
      const old = aside('old');
      renameSync(to, old);
      try {
        renameSync(staging, to);
      } catch (error) {
        renameSync(old, to);
        throw error;
      }
      rmSync(old, { recursive: true, force: true });
    } else renameSync(staging, to);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  return result;
}
