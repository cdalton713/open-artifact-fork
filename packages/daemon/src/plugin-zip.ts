/**
 * A plugin folder as the ZIP a person gives an app (Doubao Work's upload, the message to a Grok Bot): its files at the
 * top of the ZIP (`plugin.json`, `skills/…`), sorted, with their permissions and one date, so the same folder zips to
 * the same bytes.
 */

import { lstat, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { zipBytes, type ArchiveEntry, type ZipEntry } from '@openartifactsai/server-sdk/zip';

/** Names a package never carries, at any depth. */
const JUNK = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);
/** The date every file of a package has. */
const ZIP_DATE = new Date(2000, 0, 1, 0, 0, 0);

/** Zips the plugin folder `dir`; `.DS_Store` and the like are left out. Throws on a symbolic link (`app` in the message). */
export async function pluginZipBytes(dir: string, app: string): Promise<Buffer> {
  const entries: ArchiveEntry[] = [];
  const walk = async (folder: string, rel: string): Promise<void> => {
    const names = (await readdir(folder)).sort();
    for (const name of names) {
      if (JUNK.has(name)) continue;
      const file = join(folder, name);
      const inner = rel ? `${rel}/${name}` : name;
      const info = await lstat(file);
      if (info.isSymbolicLink()) throw new Error(`${inner} is a symbolic link: the ${app} package holds plain files only`);
      if (info.isDirectory()) await walk(file, inner);
      else if (info.isFile()) entries.push({ name: inner, file, size: info.size, mode: info.mode & 0o777, mtime: ZIP_DATE });
    }
  };
  await walk(dir, '');
  return zipBytes(entries);
}

/** Writes a package to `out` through a temp file beside it, so a failure leaves nothing. */
export async function saveZip(zip: Uint8Array, out: string): Promise<void> {
  const temp = join(dirname(out), `.${basename(out)}.${process.pid}.tmp`);
  try {
    await writeFile(temp, zip);
    await rename(temp, out);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/** Whether a zip entry is a symbolic link (Unix mode in its external attributes). */
export const isLinkEntry = (entry: ZipEntry): boolean => entry.madeBy >> 8 === 3 && ((entry.externalAttributes >>> 16) & 0o170000) === 0o120000;

/** Whether a zip entry's name is a plain path inside the folder it is unpacked to. */
export function isPlainEntryPath(name: string): boolean {
  const parts = name.replace(/\/$/, '').split('/');
  return !!name && !name.startsWith('/') && !name.includes('\\') && !/^[A-Za-z]:/.test(name) && !parts.some((part) => part === '..' || part === '.' || part === '');
}
