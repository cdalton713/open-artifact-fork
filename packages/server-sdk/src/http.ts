/**
 * Small HTTP helpers both type servers use (the built-in types' and frame-host): an error with a status, a body read up
 * to a limit, an answer with the usual headers, and the page a frame gets when it may not be shown.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { withLegacyEnvelope, type FrameDeniedReason } from '@openartifactsai/protocol';

/** Error with an HTTP status and an API error code. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  /** Extra fields merged into the JSON error body (e.g. conflict `paths`). */
  readonly extra?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    if (extra) this.extra = extra;
  }
}

/** Reads the request body, refusing more than `limit` bytes. */
export async function readBody(req: IncomingMessage, limit = 32 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, 'invalid', `Request body over ${Math.round(limit / 1024 / 1024)} MB.`);
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/** Common security headers. */
export const BASE_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

/** Sends bytes or text. */
export function send(res: ServerResponse, status: number, body: string | Buffer, contentType: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { ...BASE_HEADERS, 'content-type': contentType, 'content-length': Buffer.byteLength(body), ...headers });
  res.end(body);
}

/** True when the request is a navigation inside a frame (`Sec-Fetch-Dest: iframe` or `frame`). */
export function isFramedNavigation(req: IncomingMessage): boolean {
  const dest = req.headers['sec-fetch-dest'];
  return (req.method === 'GET' || req.method === 'HEAD') && (dest === 'iframe' || dest === 'frame');
}

const escHtml = (text: string): string => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/**
 * The page a frame gets when it cannot be shown: one line for whoever looks at it, and a script that tells the
 * Shell framing it (`frame_denied`, see `@openartifactsai/protocol`'s `PageToShell`) so the Shell can open it again or
 * say why. The message carries no secret, so it goes to any parent. `ancestors` is who may frame it (a host: its app
 * origin); without it, anyone (no `frame-ancestors`: `*` would leave out an app whose page is `file://`).
 */
export function sendFrameDenied(res: ServerResponse, status: number, reason: FrameDeniedReason, title: string, message: string, ancestors?: string): void {
  // Both envelope keys: a Shell from before the rename (an older daemon showing a remote's page) reads `openArtifact`.
  const script = `parent.postMessage(${JSON.stringify(withLegacyEnvelope({ openArtifacts: 'frame_denied', reason }))}, '*');`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escHtml(title)}</title></head><body><p>${escHtml(message)}</p><script>${script}</script></body></html>`;
  send(res, status, html, 'text/html; charset=utf-8', { 'content-security-policy': `default-src 'none'; script-src 'unsafe-inline'${ancestors ? `; frame-ancestors ${ancestors}` : ''}` });
}
