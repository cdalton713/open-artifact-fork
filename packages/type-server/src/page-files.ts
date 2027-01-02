/**
 * The files of the built pages (`assetsDir`: `editors/<type>/`, `shell/`, `support.js`), wherever a package keeps them.
 *
 * `dist/server/` holds every file in its place, and so does a host's or a Worker's copy of it. A package that carries
 * the runtime keeps each file once: many editors have the same fonts, workers and engines, and the daemon beside this
 * server has the same Shell. `scripts/vendor-types.mjs` takes the copies away and writes down in `files.json`, beside
 * `cli.mjs`, where the one that stays is. A file that is in its place is always the one read.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** The list's name, in the folder of the built pages. */
export const PAGE_FILES = 'files.json';

/** `files.json`: `moved` maps a file's place to where it is, both from the folder of the built pages, with `/`. */
export interface PageFiles {
  moved?: Record<string, string>;
}

const lists = new Map<string, Promise<Map<string, string>>>();

function movedIn(dir: string): Promise<Map<string, string>> {
  let list = lists.get(dir);
  if (!list) {
    list = readFile(join(dir, PAGE_FILES), 'utf8').then(
      (text) => new Map(Object.entries((JSON.parse(text) as PageFiles).moved ?? {})),
      () => new Map<string, string>(),
    );
    lists.set(dir, list);
  }
  return list;
}

/** Reads a file of the built pages in `dir` by its place there (`editors/docs/assets/x.js`); throws when it has none. */
export async function readPageFile(dir: string, place: string): Promise<Buffer> {
  try {
    return await readFile(join(dir, place));
  } catch (error) {
    const kept = (await movedIn(dir)).get(place.replaceAll('\\', '/'));
    if (kept === undefined) throw error;
    return readFile(join(dir, kept));
  }
}
