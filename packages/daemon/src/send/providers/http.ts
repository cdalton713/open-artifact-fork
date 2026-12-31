/**
 * Talking to a service a doc is sent to: one request, never a redirect followed (a key or a token would go along to
 * wherever it points), its answer read up to a limit, and never its address in an error (WeChat's carries the token in
 * the query).
 *
 * What may be asked twice is: a read, a token, a picture's upload. A request that makes something ({@link Ask.creates})
 * goes out once: when its answer never arrives, the failure is `uncertain`, since the service may have made it.
 */

import { setTimeout as wait } from 'node:timers/promises';
import { isLoopbackHostName } from '@openartifactsai/protocol';
import { SendFailure } from '../provider.ts';

/** How long one request may take, ms; one that carries a file gets {@link UPLOAD_MS}. */
const REQUEST_MS = 30_000;
export const UPLOAD_MS = 5 * 60_000;
/** The most that is read of an answer, bytes. */
const ANSWER_BYTES = 1024 * 1024;
/** The pause before a request that may be repeated is, ms. */
const AGAIN_MS = 400;
/** How long a sentence of a service's own may be in an error. */
const SAID_LENGTH = 300;

export interface Ask {
  /** The service, as errors name it: `WeChat`. */
  label: string;
  signal: AbortSignal;
  /** `GET`, or `POST` with a body, when not given. */
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH';
  query?: Record<string, string>;
  headers?: Record<string, string>;
  /** The body, one of these. */
  json?: unknown;
  form?: FormData;
  fields?: Record<string, string>;
  bytes?: Uint8Array;
  timeoutMs?: number;
  maxBytes?: number;
  /** It makes something new at the service: sent once, `uncertain` when it breaks after it went out. */
  creates?: boolean;
  /** Statuses between 300 and 399 that are an answer of this API, not a redirect. */
  accept?: readonly number[];
  /**
   * The answer is its status and its headers (`201` and a `Location`): a body that is empty, no JSON, too long or that
   * breaks off is no failure, and a 5xx to a request that {@link creates} comes back for the caller to judge.
   */
  byStatus?: boolean;
  /** The failure a redirect becomes, for a service whose address the person typed: where it points, without its query. */
  redirected?(to: string | undefined): SendFailure;
}

export interface Answer {
  status: number;
  /** 200 to 299. */
  ok: boolean;
  headers: Headers;
  /** The answer when it is a JSON object, else empty. */
  body: Record<string, unknown>;
  /** It was JSON, of whatever kind. */
  json: boolean;
}

/** Failures of a connection that was never made: nothing went out. */
const NEVER_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'ERR_INVALID_URL']);

/** The code of what `fetch` threw (`ECONNREFUSED`): never its text, which may hold the address. */
function codeOf(error: unknown): string | undefined {
  for (let at: unknown = error; at instanceof Error; at = at.cause) {
    const code = (at as Error & { code?: unknown }).code;
    if (typeof code === 'string') return code;
    // Both addresses of a name were tried: each has its own error.
    if (at instanceof AggregateError && at.errors.length) return codeOf(at.errors[0]);
  }
  return undefined;
}

const neverSent = (code: string | undefined): boolean => !!code && (NEVER_SENT.has(code) || /^(?:ERR_TLS|ERR_SSL|CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO)/.test(code));

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
export const objectOf = (value: unknown): Record<string, unknown> => (isObject(value) ? value : {});
export const textOf = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/** The connection broke after the request went out. */
export function uncertain(label: string, log?: string): SendFailure {
  return new SendFailure('uncertain', `The connection to ${label} broke after the request went out, so it may have arrived all the same.`, {
    fix: `Look in ${label} before you send it again.`,
    ...(log ? { log } : {}),
  });
}

/** The failure of a send that was stopped: by the person (`cancelled`), or by the time a whole send may take. */
export function stoppedFailure(signal: AbortSignal, label: string, sent: boolean): SendFailure {
  if (signal.reason instanceof SendFailure) return signal.reason;
  if ((signal.reason as { name?: unknown } | undefined)?.name === 'TimeoutError') {
    return sent ? uncertain(label) : new SendFailure('timeout', `Sending to ${label} took too long.`, { fix: 'Try again.' });
  }
  return sent
    ? new SendFailure('cancelled', `Stopped, but ${label} may have it already.`, { fix: `Look in ${label} before you send it again.` })
    : new SendFailure('cancelled', 'Stopped.');
}

/** Waits `ms`; throws as soon as the send is stopped. */
export async function pause(ms: number, signal: AbortSignal, label: string, sent = false): Promise<void> {
  try {
    await wait(ms, undefined, { signal });
  } catch {
    throw stoppedFailure(signal, label, sent);
  }
}

/** The answer's bytes, at most `limit`; null when there are more. */
async function readUpTo(response: Response, limit: number): Promise<Buffer | null> {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    size += value.byteLength;
    if (size > limit) {
      void reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
}

/** What JSON says; undefined for what is none. */
function parse(bytes: Buffer): unknown {
  try {
    return JSON.parse(bytes.toString('utf8')) as unknown;
  } catch {
    return undefined;
  }
}

/** Where a redirect points, as a person can compare it with what they typed: no query, no user name. */
function redirectOf(response: Response, from: URL): string | undefined {
  const to = response.headers.get('location');
  if (!to || !URL.canParse(to, from)) return undefined;
  const url = new URL(to, from);
  return /^https?:$/.test(url.protocol) ? said(url.origin + url.pathname) : undefined;
}

/**
 * Sends one request. Resolves with whatever the service answered, an error status too; rejects when there was no
 * answer to read, when it was a redirect, and when `signal` stopped it.
 */
export async function ask(address: string, request: Ask): Promise<Answer> {
  for (let tried = 0; ; tried++) {
    const outcome = await once(address, request);
    if (!(outcome instanceof SendFailure)) {
      const busy = outcome.status === 502 || outcome.status === 503 || outcome.status === 504;
      if (!busy || request.creates || tried) return outcome;
    } else if (request.creates || tried || outcome.code !== 'upstream_error') throw outcome;
    await pause(AGAIN_MS, request.signal, request.label);
  }
}

/** One try: the answer, or the failure of a request that got none (`upstream_error` when it may be repeated). */
async function once(address: string, request: Ask): Promise<Answer | SendFailure> {
  const { label, signal, creates = false, byStatus = false } = request;
  if (signal.aborted) throw stoppedFailure(signal, label, false);
  const url = new URL(address);
  for (const [name, value] of Object.entries(request.query ?? {})) url.searchParams.set(name, value);
  const headers: Record<string, string> = { accept: 'application/json', ...request.headers };
  let body: RequestInit['body'];
  if (request.json !== undefined) {
    headers['content-type'] = 'application/json; charset=utf-8';
    body = JSON.stringify(request.json);
  } else if (request.fields) {
    body = new URLSearchParams(request.fields);
  } else if (request.form) {
    body = request.form;
  } else if (request.bytes) {
    body = request.bytes as Uint8Array<ArrayBuffer>;
  }
  const limit = AbortSignal.timeout(request.timeoutMs ?? REQUEST_MS);
  const where = `${request.method ?? (body === undefined ? 'GET' : 'POST')} ${url.pathname}`;
  const broken = (error: unknown): SendFailure => {
    const code = codeOf(error);
    const sent = creates && !neverSent(code);
    if (signal.aborted) return stoppedFailure(signal, label, sent);
    const log = `${label}: ${where}: ${limit.aborted ? 'no answer in time' : (code ?? 'the connection broke')}`;
    if (sent) return uncertain(label, log);
    if (limit.aborted) return new SendFailure('timeout', `${label} did not answer in time.`, { fix: 'Check the network and try again.', log });
    return new SendFailure('upstream_error', `${label} could not be reached${code ? ` (${code})` : ''}.`, { fix: 'Check the network and try again.', log });
  };
  try {
    const response = await fetch(url, { method: request.method ?? (body === undefined ? 'GET' : 'POST'), headers, body, redirect: 'manual', signal: AbortSignal.any([signal, limit]) });
    if (response.status >= 300 && response.status < 400 && !request.accept?.includes(response.status)) {
      void response.body?.cancel().catch(() => undefined);
      if (request.redirected) throw request.redirected(redirectOf(response, url));
      throw new SendFailure('upstream_error', `${label} answered with a redirect, which is not followed.`, { data: { upstream: { code: response.status } }, log: `${label}: ${where}: a redirect (${response.status})` });
    }
    const reading = readUpTo(response, request.maxBytes ?? ANSWER_BYTES);
    // The status and the headers are here: the service has done what it was asked, whatever happens to the rest.
    const bytes = await (byStatus ? reading.catch(() => null) : reading);
    const value = bytes ? parse(bytes) : undefined;
    const parsed = isObject(value) ? value : null;
    // Made, or stopped by something in between that answers in its own words: nobody can tell which.
    if (creates && !byStatus && !parsed && (response.ok || response.status >= 500)) return uncertain(label, `${label}: ${where}: an answer that cannot be read (${response.status})`);
    if (bytes === null && !byStatus) throw new SendFailure('upstream_error', `${label} answered more than expected.`, { log: `${label}: ${where}: an answer over the limit` });
    return { status: response.status, ok: response.ok, headers: response.headers, body: parsed ?? {}, json: value !== undefined };
  } catch (error) {
    if (error instanceof SendFailure) throw error;
    return broken(error);
  }
}

/** What an address of a service shows a reader: no key goes along, no redirect is followed, a bounded part is read. */
export interface Seen {
  status: number;
  type: string;
  /** The first bytes of it, up to the limit. */
  bytes: Buffer;
}

/** Opens an address the way a reader without a key would. Throws as {@link ask} does. */
export async function look(address: string, request: { label: string; signal: AbortSignal; accept?: string; maxBytes?: number }): Promise<Seen> {
  const { label, signal } = request;
  const limit = AbortSignal.timeout(REQUEST_MS);
  try {
    const response = await fetch(address, { headers: { accept: request.accept ?? '*/*' }, redirect: 'manual', signal: AbortSignal.any([signal, limit]) });
    return { status: response.status, type: response.headers.get('content-type') ?? '', bytes: await firstOf(response, request.maxBytes ?? ANSWER_BYTES) };
  } catch (error) {
    if (signal.aborted) throw stoppedFailure(signal, label, false);
    if (limit.aborted) throw new SendFailure('timeout', `${label} did not answer in time.`, { fix: 'Check the network and try again.' });
    const code = codeOf(error);
    throw new SendFailure('upstream_error', `${label} could not be reached${code ? ` (${code})` : ''}.`, { fix: 'Check the network and try again.' });
  }
}

/** How long an address may take to say that its file is there, ms: longer, and sending it again is as quick. */
const THERE_MS = 10_000;

/**
 * Whether a reader without a key gets a file of `kind` (`image`, `video`) at an address. Anything but a plain yes is a no:
 * a redirect, a page in its place, a server that does not answer `HEAD`.
 */
export async function isThere(address: string, kind: string, { label, signal }: { label: string; signal: AbortSignal }): Promise<boolean> {
  try {
    const response = await fetch(address, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.any([signal, AbortSignal.timeout(THERE_MS)]) });
    return response.ok && (response.headers.get('content-type') ?? '').toLowerCase().startsWith(`${kind}/`);
  } catch {
    if (signal.aborted) throw stoppedFailure(signal, label, false);
    return false;
  }
}

/** The first bytes of an answer, at most `limit`; the rest is not waited for. */
async function firstOf(response: Response, limit: number): Promise<Buffer> {
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (reader && size < limit) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  void reader?.cancel().catch(() => undefined);
  return Buffer.concat(chunks).subarray(0, limit);
}

/** Characters that show nothing or turn the text after them around: none of them belongs in a sentence from outside. */
export const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g;

/**
 * What a service said, fit for an error and a log: one line, none of `secrets`, no query of an address, no value of a
 * parameter that names a key or a token.
 */
export function said(text: unknown, secrets: readonly (string | undefined)[] = []): string | undefined {
  if (typeof text !== 'string') return undefined;
  let line = text;
  for (const secret of secrets) {
    if (secret) for (const form of new Set([secret, encodeURIComponent(secret)])) line = line.split(form).join('…');
  }
  line = line
    .replace(/(https?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/gi, '$1')
    .replace(/\b((?:access_token|refresh_token|client_secret|app_?secret|secret|code|upload_id)=)[^\s&"'<>]+/gi, '$1…')
    .replace(CONTROLS, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return line ? (line.length > SAID_LENGTH ? `${line.slice(0, SAID_LENGTH - 1)}…` : line) : undefined;
}

/** `data` of a failure that passes on what the service answered. */
export function upstream(code: string | number | undefined, message: string | undefined): { upstream: { code?: string | number; message?: string } } {
  return { upstream: { ...(code === undefined ? {} : { code }), ...(message ? { message } : {}) } };
}

/** A service's origin, or the one a variable names in its place: only on this computer, for tests. */
export function originOf(real: string, variable: string): string {
  const other = process.env[variable];
  if (!other || !URL.canParse(other)) return real;
  const url = new URL(other);
  return (url.protocol === 'http:' || url.protocol === 'https:') && isLoopbackHostName(url.hostname) ? url.origin : real;
}

/** Whether a text is a web address that can be shown as a link. */
export function isWebAddress(value: unknown): value is string {
  return typeof value === 'string' && URL.canParse(value) && /^https?:$/.test(new URL(value).protocol);
}
