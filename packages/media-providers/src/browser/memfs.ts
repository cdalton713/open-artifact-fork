/**
 * The files of a run in a web page: in memory, by absolute path. A site's Shell runs the providers in the viewer's
 * browser (`browser.ts`), which has no folder; the build there points `node:fs/promises` here (`browser-build.mjs`),
 * so the providers read their inputs and write what they make exactly as they do on a computer.
 */

const files = new Map<string, Uint8Array>();

const missing = (path: string): Error => Object.assign(new Error(`ENOENT: no such file, '${path}'`), { code: 'ENOENT' });

/** Puts a file. */
export function putFile(path: string, bytes: Uint8Array): void {
  files.set(path, bytes);
}

/** The files under a folder (its path and `/`), each taken out. */
export function takeFiles(dir: string): Map<string, Uint8Array> {
  const prefix = dir.endsWith('/') ? dir : `${dir}/`;
  const out = new Map<string, Uint8Array>();
  for (const [path, bytes] of files) {
    if (!path.startsWith(prefix)) continue;
    out.set(path, bytes);
    files.delete(path);
  }
  return out;
}

/** Forgets the files under a folder. */
export function dropFiles(dir: string): void {
  takeFiles(dir);
}

// ---- what `node:fs/promises` gives the providers ----------------------------------------------------------------------

export async function readFile(path: string): Promise<Uint8Array> {
  const bytes = files.get(String(path));
  if (!bytes) throw missing(String(path));
  return bytes;
}

export async function writeFile(path: string, data: Uint8Array | string): Promise<void> {
  files.set(String(path), typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data));
}

export async function stat(path: string): Promise<{ size: number; isFile(): boolean; isDirectory(): boolean }> {
  const bytes = files.get(String(path));
  if (!bytes) throw missing(String(path));
  return { size: bytes.length, isFile: () => true, isDirectory: () => false };
}

/** Folders need no making here. */
export async function mkdir(): Promise<void> {}
