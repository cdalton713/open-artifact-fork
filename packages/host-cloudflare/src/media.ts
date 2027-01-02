/**
 * A page artifact's media: large files kept in an R2 bucket (the `OA_MEDIA_BUCKET` binding), not in the artifact's folder.
 * A page reads them at `/_media/<path>` on its own page host, so they need no second sign-in and no cookie: the page
 * host already names the reader (`placeReader`), and `RoomFrames` serves media only after that check. The object key
 * is `<artifact id>/<path>`, so a page host reads only its own artifact's media. Uploads go to the bucket directly
 * (`wrangler r2 object put`); the site never writes it.
 */

/** Where media is served on a page host. */
export const MEDIA_PREFIX = '/_media/';

/** What a range request read of an object (R2's `R2Range`). */
export interface MediaRange {
  offset?: number;
  length?: number;
  suffix?: number;
}

/** An R2 object, as far as media uses one (`R2Object` / `R2ObjectBody`). */
export interface MediaObject {
  size: number;
  httpEtag: string;
  range?: MediaRange;
  /** Present on a read whose conditions held; absent when `onlyIf` failed (and on `head`). */
  body?: ReadableStream;
  writeHttpMetadata(headers: Headers): void;
}

/** The R2 binding, as far as media uses it (local structural type, no `@cloudflare/workers-types`). */
export interface MediaBucket {
  get(key: string, options?: { onlyIf?: Headers; range?: Headers }): Promise<MediaObject | null>;
  head(key: string): Promise<MediaObject | null>;
}

/** The object key of `/_media/<rest>` for an artifact (`rest` as in the URL), or null for one that may not name one. */
export function mediaKey(artifactId: string, rest: string): string | null {
  const segments: string[] = [];
  for (const raw of rest.split('/')) {
    let segment: string;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      return null;
    }
    // No empty or dot segments (`..` included), nothing hidden, no separator smuggled in by encoding.
    if (segment === '' || segment.startsWith('.') || /[/\\\0]/.test(segment)) return null;
    segments.push(segment);
  }
  return segments.length ? `${artifactId}/${segments.join('/')}` : null;
}

function plain(status: number, message: string, extra: Record<string, string> = {}): Response {
  return new Response(`${message}\n`, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', ...extra } });
}

/** The first and last byte a range read covers. */
function span(range: MediaRange, size: number): { start: number; end: number } {
  // R2 names every key, with undefined for those that do not apply.
  if (range.suffix !== undefined) return { start: Math.max(0, size - range.suffix), end: size - 1 };
  const start = range.offset ?? 0;
  return { start, end: range.length === undefined ? size - 1 : Math.min(size, start + range.length) - 1 };
}

/**
 * Answers `GET`/`HEAD /_media/<rest>` for a reader the page host already placed: the object with its stored content
 * type, ETag (304 on `If-None-Match`), byte ranges (206), a private cache, `nosniff` and the page's CSP.
 */
export async function serveMedia(request: Request, bucket: MediaBucket | undefined, artifactId: string, contentSecurityPolicy: string | null): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return plain(405, 'Method not allowed.', { allow: 'GET, HEAD' });
  const key = mediaKey(artifactId, new URL(request.url).pathname.slice(MEDIA_PREFIX.length));
  if (!bucket || !key) return plain(404, 'Not found.');
  const ranged = request.method === 'GET' && request.headers.has('range');
  let object: MediaObject | null;
  try {
    object = request.method === 'HEAD' ? await bucket.head(key) : await bucket.get(key, { onlyIf: request.headers, ...(ranged ? { range: request.headers } : {}) });
  } catch {
    // R2 refuses a range it cannot satisfy.
    return plain(416, 'Range not satisfiable.');
  }
  if (!object) return plain(404, 'Not found.');
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  if (!headers.has('content-type')) headers.set('content-type', 'application/octet-stream');
  headers.set('etag', object.httpEtag);
  headers.set('cache-control', 'private, max-age=86400');
  headers.set('accept-ranges', 'bytes');
  headers.set('x-content-type-options', 'nosniff');
  headers.set('referrer-policy', 'no-referrer');
  if (contentSecurityPolicy) headers.set('content-security-policy', contentSecurityPolicy);
  const head = request.method === 'HEAD';
  if (head && request.headers.get('if-none-match') === object.httpEtag) return new Response(null, { status: 304, headers });
  // A read whose conditions failed has no body: 304 for If-None-Match / If-Modified-Since, else 412.
  if (!head && !object.body) {
    const notModified = request.headers.has('if-none-match') || request.headers.has('if-modified-since');
    return new Response(null, { status: notModified ? 304 : 412, headers });
  }
  // R2 reports a range on every read, a whole one too: 206 only when the request asked for one.
  if (ranged && object.range && object.body) {
    const { start, end } = span(object.range, object.size);
    headers.set('content-range', `bytes ${start}-${end}/${object.size}`);
    headers.set('content-length', String(end - start + 1));
    return new Response(object.body, { status: 206, headers });
  }
  headers.set('content-length', String(object.size));
  return new Response(head ? null : object.body, { status: 200, headers });
}
