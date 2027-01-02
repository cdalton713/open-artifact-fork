/**
 * Fetching a file a media source's tool answered by address (origin `url`, media-tools.ts) so that the address cannot
 * reach this computer or its network:
 *
 * - `https` only, to the default port or any other, with no cookie, key or credential of any kind;
 * - the connection's own DNS lookup resolves every address of the name and refuses the name when any of them is not a
 *   public address (loopback, private, link-local, shared, documentation, multicast, …); the socket is handed only the
 *   checked addresses, so a name that answers a public address to a check and a private one a moment later (DNS
 *   rebinding) cannot reach the private one. An IP literal is never looked up: it is judged as written;
 * - each redirect (at most {@link MEDIA_TOOL_FETCH_REDIRECTS}) is a new request checked the same way;
 * - the answer is read up to {@link MEDIA_TOOL_FETCH_MAX_BYTES} (its declared length refused before reading), within
 *   {@link MEDIA_TOOL_FETCH_TIMEOUT_MS}.
 *
 * What the file is (a sound, a picture, a video) is checked by the caller from its bytes.
 */

import { lookup as dnsLookup } from 'node:dns';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import type { IncomingMessage } from 'node:http';
import { MEDIA_TOOL_FETCH_MAX_BYTES, MEDIA_TOOL_FETCH_REDIRECTS, MEDIA_TOOL_FETCH_TIMEOUT_MS } from '@openartifactsai/protocol';

/** Every address of a name. */
export type MediaFetchResolve = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

/** {@link fetchToolFile}'s options: the defaults are the only ones a daemon uses; tests point a name elsewhere. */
export interface MediaFetchOptions {
  resolve?: MediaFetchResolve;
  /** Certificates to trust besides the system's (tests). */
  ca?: string | Buffer;
  /** Names that may resolve to an address of this computer (tests; never set by the daemon itself). */
  allowPrivateHosts?: readonly string[];
  maxBytes?: number;
  timeoutMs?: number;
}

/** A fetch that was refused or failed, in words a caller can show. */
export class MediaFetchRefused extends Error {}

const resolveAll: MediaFetchResolve = (hostname) =>
  new Promise((resolve, reject) => dnsLookup(hostname, { all: true, verbatim: true }, (error, addresses) => (error ? reject(error) : resolve(addresses))));

/** The numbers of a dotted IPv4 address. */
const v4 = (ip: string): number[] => ip.split('.').map(Number);

/** Whether an IPv4 address is public: none of the ranges set aside for this computer, a network, or documentation. */
function publicV4(ip: string): boolean {
  const [a, b, c] = v4(ip) as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // shared (CGNAT)
  if (a === 169 && b === 254) return false; // link-local
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // protocol assignments, documentation
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  if (a >= 224) return false; // multicast, reserved, broadcast
  return true;
}

/** The eight words of an IPv6 address, or null. */
function v6Words(ip: string): number[] | null {
  let text = ip.toLowerCase().replace(/%.*$/, '');
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (tail) {
    const [a, b, c, d] = v4(tail[1]!) as [number, number, number, number];
    text = `${text.slice(0, -tail[1]!.length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  const words = [...head, ...Array(Math.max(0, fill)).fill('0'), ...rest].map((w) => parseInt(w, 16));
  return words.length === 8 && words.every((w) => Number.isInteger(w) && w >= 0 && w <= 0xffff) ? words : null;
}

/** Whether an address (v4 or v6) is a public one. */
export function isPublicAddress(ip: string): boolean {
  if (isIP(ip) === 4) return publicV4(ip);
  if (isIP(ip) !== 6) return false;
  const w = v6Words(ip);
  if (!w) return false;
  const embedded = (hi: number, lo: number): string => `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
  if (w.slice(0, 7).every((x) => x === 0)) return false; // :: and ::1
  if (w.slice(0, 5).every((x) => x === 0) && w[5] === 0xffff) return publicV4(embedded(w[6]!, w[7]!)); // ::ffff:a.b.c.d
  if (w.slice(0, 6).every((x) => x === 0)) return false; // ::a.b.c.d (deprecated)
  if (w[0] === 0x64 && w[1] === 0xff9b) return false; // NAT64
  if ((w[0]! & 0xfe00) === 0xfc00) return false; // unique local
  if ((w[0]! & 0xffc0) === 0xfe80 || (w[0]! & 0xffc0) === 0xfec0) return false; // link-local, site-local
  if ((w[0]! & 0xff00) === 0xff00) return false; // multicast
  if (w[0] === 0x2001 && w[1] === 0x0db8) return false; // documentation
  if (w[0] === 0x2002) return publicV4(embedded(w[1]!, w[2]!)); // 6to4
  if (w[0] === 0x0100 && w.slice(1, 4).every((x) => x === 0)) return false; // discard
  return (w[0]! & 0xe000) === 0x2000; // global unicast
}

/** A socket lookup that answers only checked addresses, refusing a name with any address that is not public. */
function checkedLookup(allowPrivate: boolean, resolve: MediaFetchResolve): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname).then(
      (all) => {
        const family = typeof options === 'object' && options ? Number(options.family ?? 0) : 0;
        const addresses = family === 4 || family === 6 ? all.filter((a) => a.family === family) : all;
        if (!addresses.length) return callback(Object.assign(new Error(`${hostname} has no address.`), { code: 'ENOTFOUND' }), '', 0);
        if (!allowPrivate && all.some((a) => !isPublicAddress(a.address))) {
          return callback(Object.assign(new MediaFetchRefused(`${hostname} is an address of this computer or its network.`), { code: 'EOA_PRIVATE_ADDRESS' }), '', 0);
        }
        if (typeof options === 'object' && options?.all) (callback as unknown as (e: null, a: typeof addresses) => void)(null, addresses);
        else callback(null, addresses[0]!.address, addresses[0]!.family);
      },
      (error: NodeJS.ErrnoException) => callback(error, '', 0),
    );
  };
}

/** One request, its answer's head and body (read to the limit); a redirect answers its location. */
function once(url: URL, options: Required<Pick<MediaFetchOptions, 'maxBytes'>> & MediaFetchOptions, signal: AbortSignal): Promise<{ location?: string; bytes?: Buffer; type?: string }> {
  return new Promise((done, failed) => {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const allowPrivate = (options.allowPrivateHosts ?? []).includes(host.toLowerCase());
    if (isIP(host) && !allowPrivate && !isPublicAddress(host)) return failed(new MediaFetchRefused(`${host} is an address of this computer or its network.`));
    const request = httpsRequest(url, {
      method: 'GET',
      headers: { accept: 'audio/*, image/*, video/*, */*;q=0.1', 'user-agent': 'open-artifacts-media' },
      lookup: checkedLookup(allowPrivate, options.resolve ?? resolveAll),
      // A connection of its own each time: a pooled socket would skip the lookup, and so the check.
      agent: false,
      ...(options.ca ? { ca: options.ca } : {}),
      signal,
    });
    request.on('error', (error) => failed(error instanceof MediaFetchRefused ? error : new MediaFetchRefused(error.message)));
    request.on('response', (response: IncomingMessage) => {
      const status = response.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        response.resume();
        const location = response.headers.location;
        return location ? done({ location }) : failed(new MediaFetchRefused(`It answered a redirect (${status}) without a location.`));
      }
      if (status < 200 || status > 299) {
        response.resume();
        return failed(new MediaFetchRefused(`It answered ${status}.`));
      }
      const declared = Number(response.headers['content-length']);
      if (Number.isFinite(declared) && declared > options.maxBytes) {
        response.destroy();
        return failed(new MediaFetchRefused(`The file is ${Math.round(declared / 1e6)} MB, more than ${Math.round(options.maxBytes / 1e6)} MB.`));
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > options.maxBytes) {
          response.destroy();
          failed(new MediaFetchRefused(`The file is more than ${Math.round(options.maxBytes / 1e6)} MB.`));
          return;
        }
        chunks.push(chunk);
      });
      response.on('error', (error) => failed(new MediaFetchRefused(error.message)));
      response.on('end', () => done({ bytes: Buffer.concat(chunks), ...(typeof response.headers['content-type'] === 'string' ? { type: response.headers['content-type'] } : {}) }));
    });
    request.end();
  });
}

/** A file at an `https` address, checked as above; refuses with a {@link MediaFetchRefused}. */
export async function fetchToolFile(address: string, signal: AbortSignal, options: MediaFetchOptions = {}): Promise<{ bytes: Buffer; type?: string; url: string }> {
  const maxBytes = options.maxBytes ?? MEDIA_TOOL_FETCH_MAX_BYTES;
  const within = AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs ?? MEDIA_TOOL_FETCH_TIMEOUT_MS)]);
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new MediaFetchRefused('It is not an address.');
  }
  for (let hop = 0; ; hop++) {
    if (url.protocol !== 'https:') throw new MediaFetchRefused(`Only https addresses are fetched (not ${url.protocol}).`);
    if (url.username || url.password) throw new MediaFetchRefused('An address with a user name or password is not fetched.');
    let answer: Awaited<ReturnType<typeof once>>;
    try {
      answer = await once(url, { ...options, maxBytes }, within);
    } catch (error) {
      if (within.aborted && !signal.aborted) throw new MediaFetchRefused(`It did not answer within ${Math.round((options.timeoutMs ?? MEDIA_TOOL_FETCH_TIMEOUT_MS) / 1000)} s.`);
      throw error;
    }
    if (answer.bytes) return { bytes: answer.bytes, ...(answer.type ? { type: answer.type } : {}), url: url.href };
    if (hop >= MEDIA_TOOL_FETCH_REDIRECTS) throw new MediaFetchRefused(`It redirected more than ${MEDIA_TOOL_FETCH_REDIRECTS} times.`);
    try {
      url = new URL(answer.location!, url);
    } catch {
      throw new MediaFetchRefused('It redirected to something that is not an address.');
    }
  }
}
