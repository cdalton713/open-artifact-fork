/** The files of a run: inputs the daemon hands over by name, outputs written into `outDir` and nowhere else. */

import { readFile, stat, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { mediaExtension as extensionOf, sniffAudio, sniffImage, sniffVideo, type MediaCommandInput } from '@openartifactsai/protocol';
import { base64ToBytes } from './base64.ts';
import { MediaFailure } from './failure.ts';

export { extensionOf, sniffAudio, sniffImage, sniffVideo };

/** An input file read: its bytes, type and name. */
export interface InputFile {
  name: string;
  path: string;
  mime: string;
  bytes: Uint8Array;
  /** The file's own name (what a multipart upload calls it). */
  fileName: string;
}

/** The input a request names (`audio: "audio"`), read; `invalid_request` when there is none or it is too large. */
export async function readInput(inputs: readonly MediaCommandInput[], name: string, most: number, what: string): Promise<InputFile> {
  const input = inputs.find((entry) => entry.name === name);
  if (!input) throw new MediaFailure('invalid_request', `${what}: no input named "${name}" was handed over.`);
  let size: number;
  try {
    size = (await stat(input.path)).size;
  } catch {
    throw new MediaFailure('invalid_request', `${what}: the file of input "${name}" cannot be read.`);
  }
  if (size > most) throw new MediaFailure('invalid_request', `${what}: ${Math.ceil(size / 1024 / 1024)} MB, more than the ${Math.floor(most / 1024 / 1024)} MB a call takes.`);
  const bytes = new Uint8Array(await readFile(input.path));
  const mime = input.mime || 'application/octet-stream';
  return { name: input.name, path: input.path, mime, bytes, fileName: uploadName(basename(input.path) || input.name, mime) };
}

/** The name a file is uploaded under: its own, with an extension from its type when it has none (vendors go by it). */
export function uploadName(fileName: string, mime: string): string {
  if (extname(fileName)) return fileName;
  const ext = extensionOf(mime, '');
  return ext ? `${fileName}.${ext}` : fileName;
}

/** Writes a file named `name` into `outDir`; its absolute path. */
export async function writeOut(outDir: string, name: string, bytes: Uint8Array): Promise<string> {
  if (name !== basename(name) || name.startsWith('.')) throw new Error(`not a file name: ${name}`);
  const path = join(outDir, name);
  await writeFile(path, bytes);
  return path;
}

/** A file's type: what its bytes say, else what the vendor said when it is of the same family, else `fallback`. */
export function typeOf(bytes: Uint8Array, said: string | undefined, family: 'audio' | 'video', fallback: string): string {
  const sniffed = family === 'audio' ? sniffAudio(bytes) : sniffVideo(bytes);
  if (sniffed) return sniffed;
  const type = said?.split(';')[0]?.trim().toLowerCase();
  return type?.startsWith(`${family}/`) ? type : fallback;
}

/** Bytes from base64 (`upstream_error` when the vendor's answer holds none). */
export function fromBase64(data: unknown, label: string, what: string): Uint8Array {
  if (typeof data !== 'string' || !data) throw new MediaFailure('upstream_error', `${label} answered no ${what}.`);
  return base64ToBytes(data);
}
