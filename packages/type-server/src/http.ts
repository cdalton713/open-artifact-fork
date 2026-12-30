/**
 * Small HTTP helpers on top of `node:http`.
 */

import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { MEDIA_TYPES, mediaTypeOf } from '@openartifactsai/protocol';
import { BASE_HEADERS, HttpError, readBody } from '@openartifactsai/server-sdk/http';

export { HttpError, isFramedNavigation, readBody, send, sendFrameDenied } from '@openartifactsai/server-sdk/http';

/** Media types by extension (the protocol's table, which the daemon shares uploads by too). */
export const MIME: Readonly<Record<string, string>> = MEDIA_TYPES;

/** Media type of a path. */
export function mimeOf(path: string, bytes?: Uint8Array): string {
  return mediaTypeOf(path, bytes);
}

/** Extension for a media type (for stored blobs). */
export function extensionOf(contentType: string): string {
  const base = contentType.split(';')[0]!.trim().toLowerCase();
  for (const [ext, type] of Object.entries(MIME)) if (type.split(';')[0] === base) return ext;
  return 'bin';
}

/** Reads a JSON body. */
export async function readJson<T>(req: IncomingMessage, limit?: number): Promise<T> {
  const body = await readBody(req, limit);
  try {
    return JSON.parse(body.toString('utf8') || '{}') as T;
  } catch {
    throw new HttpError(400, 'invalid', 'Body is not valid JSON.');
  }
}

/** Sends JSON. */
export function sendJson(res: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}): void {
  const body = JSON.stringify(value);
  res.writeHead(status, { ...BASE_HEADERS, 'content-type': MIME.json!, 'content-length': Buffer.byteLength(body), ...headers });
  res.end(body);
}

/** Sends in-memory bytes with HTTP byte-range support so audio and video under project/ can seek. */
export function sendBytes(req: IncomingMessage, res: ServerResponse, bytes: Buffer, contentType: string, headers: Record<string, string> = {}): void {
  const ranged = { ...BASE_HEADERS, ...headers, 'accept-ranges': 'bytes' };
  const span = byteRange(req.headers.range, bytes.length);
  if (span === 'unsatisfiable') {
    res.writeHead(416, { ...ranged, 'content-range': `bytes */${bytes.length}` });
    res.end();
    return;
  }
  const { start, end } = span ?? { start: 0, end: bytes.length - 1 };
  const slice = span ? bytes.subarray(start, end + 1) : bytes;
  res.writeHead(span ? 206 : 200, {
    'content-type': contentType,
    ...ranged,
    'content-length': slice.length,
    ...(span ? { 'content-range': `bytes ${start}-${end}/${bytes.length}` } : {}),
  });
  res.end(req.method === 'HEAD' ? undefined : slice);
}

/**
 * The byte span a `Range` header asks of a body `size` bytes long: `null`
 * when the whole body should go out (no header, a unit other than bytes,
 * several spans, or a malformed one), `'unsatisfiable'` when it starts past
 * the end. Media players need this to seek (Safari will not play a video
 * from a server that ignores it).
 */
export function byteRange(header: string | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '');
  if (!match || (match[1] === '' && match[2] === '')) return null;
  if (match[1] === '') {
    // `bytes=-N`: the last N bytes.
    const length = Number(match[2]);
    if (length === 0) return 'unsatisfiable';
    return size === 0 ? 'unsatisfiable' : { start: Math.max(0, size - length), end: size - 1 };
  }
  const start = Number(match[1]);
  const end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  if (start >= size) return 'unsatisfiable';
  return end < start ? null : { start, end };
}

/** Stream only the requested span of an upload, keeping the file open from stat to the last byte. */
export async function sendUpload(req: IncomingMessage, res: ServerResponse, file: string, headers: Record<string, string>): Promise<void> {
  const handle = await open(file, 'r').catch(() => {
    throw new HttpError(404, 'not_found', 'Not found.');
  });
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new HttpError(404, 'not_found', 'Not found.');
    const ranged = { ...BASE_HEADERS, ...headers, 'accept-ranges': 'bytes' };
    const span = byteRange(req.headers.range, info.size);
    if (span === 'unsatisfiable') {
      res.writeHead(416, { ...ranged, 'content-range': `bytes */${info.size}` });
      res.end();
      return;
    }
    const { start, end } = span ?? { start: 0, end: info.size - 1 };
    res.writeHead(span ? 206 : 200, {
      'content-type': mimeOf(file),
      ...ranged,
      'content-length': end - start + 1,
      ...(span ? { 'content-range': `bytes ${start}-${end}/${info.size}` } : {}),
    });
    if (req.method === 'HEAD' || !info.size) {
      res.end();
      return;
    }
    // A player may abandon a seek partway through. Stop reading when it closes the connection.
    const stream = createReadStream(file, { fd: handle, autoClose: false, start, end });
    await pipeline(stream, res).catch(() => res.destroy());
  } finally {
    await handle.close();
  }
}

/**
 * Headers for a file of an artifact sent from this server's own address. Opened by itself it runs nothing and belongs to
 * no site, whoever stored it; a page that shows, plays or reads it is not affected. A PDF goes without them: a
 * browser's viewer does not open one in a sandbox, and it runs nothing as a page of this server.
 */
export const asInertFile = (contentType: string): Record<string, string> =>
  /^application\/pdf\b/i.test(contentType) ? {} : { 'content-security-policy': 'sandbox' };

/** `cache-control` of a file whose name carries its content's hash: it never changes under that name. */
export const IMMUTABLE = 'public, max-age=31536000, immutable';

/** True for a built file named with its content hash: Vite's 8-char hash (`index-Ca_9xNA0.js`) or a 12-hex build hash (`events-worker-a5a4122597e8.js`). */
export function isHashedName(path: string): boolean {
  return /-(?:[A-Za-z0-9_-]{8}|[0-9a-f]{12})\.[A-Za-z0-9]+$/.test(path.slice(path.lastIndexOf('/') + 1));
}

/**
 * The policy of an answer that is no page: shown as a document it has no origin, runs nothing and loads nothing. Without
 * one, a script that may load only this server's addresses (`restrictedEditorCsp`) would frame such an answer and use
 * its window, which nothing holds.
 */
export const NO_PAGE_CSP = "default-src 'none'; sandbox";

/** Sends an error as `{code, message, …}`. */
export function sendError(res: ServerResponse, error: unknown): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  if (error instanceof HttpError) {
    sendJson(res, error.status, { code: error.code, message: error.message, ...(error.extra ?? {}) }, { 'content-security-policy': NO_PAGE_CSP });
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  sendJson(res, 500, { code: 'unavailable', message }, { 'content-security-policy': NO_PAGE_CSP });
}

/** True when the Host header names this machine (blocks DNS-rebinding pages). */
export function isLocalHost(host: string | undefined): boolean {
  if (!host) return false;
  const name = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  return name === 'localhost' || name === '127.0.0.1' || name === '::1' || name.endsWith('.localhost');
}
