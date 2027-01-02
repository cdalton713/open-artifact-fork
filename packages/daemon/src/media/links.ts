/**
 * One-time file addresses of a `media.create` call, for an adapter that does not run on this computer: `GET
 * /__media/<token>/<input name>` reads a file the call hands it (the recording, a reference picture), `PUT
 * /__media/<token>/<name>` writes a file it made into the call's folder. A token is random, names one call, and stops
 * answering when the call ends; nothing else of the computer is reachable through it.
 */

import { randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, statSync, unlinkSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { MEDIA_FILE_NAME, MEDIA_FILES_PATH, MEDIA_MAX_IMAGES, MEDIA_MAX_LINES, MEDIA_PUT_MAX_BYTES } from '@openartifactsai/protocol';

interface Link {
  dir: string;
  inputs: Map<string, { path: string; mime: string }>;
  /** Files put so far. */
  put: number;
}

/** Files one call may put: a speech call's clips, or a few pictures. */
const MAX_PUTS = MEDIA_MAX_LINES + MEDIA_MAX_IMAGES;

/** The open calls' addresses. */
export class MediaLinks {
  readonly #links = new Map<string, Link>();
  readonly #origin: () => string;

  constructor(origin: () => string) {
    this.#origin = origin;
  }

  /** Opens a call's addresses: its folder (`PUT`) and its inputs (`GET`). `close` ends them. */
  open(dir: string, inputs: ReadonlyArray<{ name: string; path: string; mime: string }>): { put: string; input(name: string): string; close(): void } {
    const token = randomBytes(24).toString('base64url');
    this.#links.set(token, { dir, inputs: new Map(inputs.map((i) => [i.name, { path: i.path, mime: i.mime }])), put: 0 });
    const base = `${this.#origin()}${MEDIA_FILES_PATH}${token}`;
    return { put: base, input: (name) => `${base}/${encodeURIComponent(name)}`, close: () => void this.#links.delete(token) };
  }

  /** How many calls have open addresses (tests). */
  get size(): number {
    return this.#links.size;
  }

  /** Answers a request under {@link MEDIA_FILES_PATH}; false when the path is not one. */
  handle(req: IncomingMessage, res: ServerResponse, pathname: string): boolean {
    if (!pathname.startsWith(MEDIA_FILES_PATH)) return false;
    const [token = '', raw = '', ...rest] = pathname.slice(MEDIA_FILES_PATH.length).split('/');
    let name = '';
    try {
      name = decodeURIComponent(raw);
    } catch {
      /* not a name */
    }
    const link = this.#links.get(token);
    const send = (status: number, message: string): void => {
      req.resume();
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ code: status === 404 ? 'not_found' : 'invalid_argument', message }));
    };
    if (!link || rest.length || !MEDIA_FILE_NAME.test(name)) {
      send(404, 'No such file of a running media call.');
      return true;
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      const input = link.inputs.get(name);
      if (!input || !existsSync(input.path)) {
        send(404, `The call hands no file ${name}.`);
        return true;
      }
      res.writeHead(200, { 'Content-Type': input.mime, 'Content-Length': String(statSync(input.path).size), 'Cache-Control': 'no-store' });
      if (req.method === 'HEAD') res.end();
      else createReadStream(input.path).pipe(res);
      return true;
    }
    if (req.method !== 'PUT') {
      send(405, 'GET an input, or PUT a file.');
      return true;
    }
    if (link.put >= MAX_PUTS) {
      send(413, `A call puts at most ${MAX_PUTS} files.`);
      return true;
    }
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > MEDIA_PUT_MAX_BYTES) {
      send(413, `A file is at most ${MEDIA_PUT_MAX_BYTES >> 20} MB.`);
      return true;
    }
    link.put++;
    const path = join(link.dir, name);
    const out = createWriteStream(path);
    let bytes = 0;
    let over = false;
    req.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MEDIA_PUT_MAX_BYTES && !over) {
        over = true;
        req.unpipe(out);
        out.destroy();
        try {
          unlinkSync(path);
        } catch {
          /* gone */
        }
        send(413, `A file is at most ${MEDIA_PUT_MAX_BYTES >> 20} MB.`);
      }
    });
    req.pipe(out);
    out.on('finish', () => {
      if (over) return;
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true, name, bytes }));
    });
    out.on('error', () => {
      if (!over && !res.headersSent) send(500, 'The file could not be written.');
    });
    return true;
  }
}
