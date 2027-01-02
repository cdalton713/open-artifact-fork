/** Talking to a vendor: one request, its error answer as a {@link MediaFailure}, never a redirect followed. */

import { cancelledFailure, failureFromStatus, MediaFailure } from './failure.ts';

/** The base URL without trailing slashes. */
export function trimBase(url: string): string {
  return url.replace(/\/+$/, '');
}

/** The host name of a URL ('' when it is not one). */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/** Whether a URL points at this computer (localhost, 127.x.x.x, ::1): what it is sent stays here. */
export function isLoopbackUrl(url: string | undefined): boolean {
  if (!url) return false;
  const host = hostOf(url).toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host === '[::1]' || host === '::1') return true;
  return /^127(?:\.\d{1,3}){3}$/.test(host);
}

/** Why `baseUrl` is unusable, or null. */
export function baseUrlProblem(baseUrl: unknown): string | null {
  if (baseUrl === undefined) return null;
  if (typeof baseUrl !== 'string') return 'config.baseUrl: an http or https address.';
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'config.baseUrl: an http or https address.';
  } catch {
    return `config.baseUrl: ${baseUrl} is not an address.`;
  }
  return null;
}

/** What `fetch` threw, in a few words (`ECONNREFUSED`, `fetch failed`). */
function reasonOf(error: unknown): string {
  const cause = (error as { cause?: { code?: unknown; message?: unknown } } | null)?.cause;
  if (cause && typeof cause.code === 'string') return cause.code;
  if (cause && typeof cause.message === 'string' && cause.message) return cause.message;
  if ((error as { name?: unknown } | null)?.name === 'TimeoutError') return 'timed out';
  return error instanceof Error ? error.message : String(error);
}

/** Whether `signal` was aborted by the run being stopped (not by a time limit of its own). */
export function stopped(signal: AbortSignal | null | undefined): boolean {
  return !!signal?.aborted && (signal.reason as { name?: unknown } | undefined)?.name !== 'TimeoutError';
}

/**
 * Sends one request to a vendor. Resolves with an OK response; rejects with the failure an error answer means, and
 * with `upstream_error` when the vendor cannot be reached or answers with a redirect (never followed: the key would go
 * along to wherever it points); `cancelled` when `init.signal` stopped it.
 */
export async function send(url: string, init: RequestInit, label: string): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, redirect: 'manual' });
  } catch (error) {
    if (stopped(init.signal)) throw cancelledFailure(label);
    throw new MediaFailure('upstream_error', `${label} could not be reached at ${hostOf(url) || url} (${reasonOf(error)}).`);
  }
  if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
    await response.body?.cancel().catch(() => {});
    throw new MediaFailure('upstream_error', `${label} answered with a redirect, which is not followed. Set the final address as the source's baseUrl.`, response.status || 302);
  }
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw failureFromStatus(response.status, body, label);
  }
  return response;
}

/** Posts JSON and reads a JSON answer. */
export async function postJson<T>(url: string, headers: Record<string, string>, body: unknown, label: string, signal?: AbortSignal): Promise<T> {
  const response = await send(
    url,
    { method: 'POST', headers: { ...headers, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body), ...(signal ? { signal } : {}) },
    label,
  );
  return readJson<T>(response, label, signal);
}

/** Posts JSON and reads the answer's bytes. */
export async function postJsonForBytes(url: string, headers: Record<string, string>, body: unknown, label: string, signal?: AbortSignal): Promise<{ bytes: Uint8Array; type: string }> {
  const response = await send(url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body), ...(signal ? { signal } : {}) }, label);
  return { bytes: await bodyBytes(response, label, signal), type: response.headers.get('content-type') ?? '' };
}

/** Sends a request whose answer does not matter (a cancel): never an error, at most `ms` long. */
export async function sendQuietly(url: string, init: RequestInit, ms: number): Promise<void> {
  try {
    const response = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(ms) });
    await response.body?.cancel().catch(() => {});
  } catch {
    // best effort
  }
}

/** An answer's bytes; `cancelled` when the run was stopped while they came, `upstream_error` when they broke off. */
async function bodyBytes(response: Response, label: string, signal: AbortSignal | undefined): Promise<Uint8Array> {
  try {
    return new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    if (stopped(signal)) throw cancelledFailure(label);
    throw new MediaFailure('upstream_error', `${label}: the answer broke off (${reasonOf(error)}).`);
  }
}

/** Posts a multipart form and reads a JSON answer. */
export async function postForm<T>(url: string, headers: Record<string, string>, form: FormData, label: string): Promise<T> {
  const response = await send(url, { method: 'POST', headers: { ...headers, accept: 'application/json' }, body: form }, label);
  return readJson<T>(response, label);
}

/** Gets a JSON answer. */
export async function getJson<T>(url: string, headers: Record<string, string>, label: string, signal?: AbortSignal): Promise<T> {
  const response = await send(url, { method: 'GET', headers: { ...headers, accept: 'application/json' }, ...(signal ? { signal } : {}) }, label);
  return readJson<T>(response, label, signal);
}

/** Gets an answer's bytes (a file a vendor keeps, asked for with the key). */
export async function getBytes(url: string, headers: Record<string, string>, label: string, signal?: AbortSignal): Promise<{ bytes: Uint8Array; type: string }> {
  const response = await send(url, { method: 'GET', headers, ...(signal ? { signal } : {}) }, label);
  return { bytes: await bodyBytes(response, label, signal), type: response.headers.get('content-type') ?? '' };
}

/** An OK answer's JSON; `upstream_error` when it is not JSON. */
export async function readJson<T>(response: Response, label: string, signal?: AbortSignal): Promise<T> {
  const text = new TextDecoder().decode(await bodyBytes(response, label, signal));
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new MediaFailure('upstream_error', `${label} answered something that is not JSON.`);
  }
}

/**
 * Downloads a file a vendor answered with a link to (a picture's `url`). Sent without the key (it is often another
 * host), so a redirect is followed.
 */
export async function download(url: string, label: string, signal?: AbortSignal): Promise<{ bytes: Uint8Array; type: string }> {
  let response: Response;
  try {
    response = await fetch(url, signal ? { signal } : {});
  } catch (error) {
    if (stopped(signal)) throw cancelledFailure(label);
    throw new MediaFailure('upstream_error', `${label}: the file it made could not be downloaded (${reasonOf(error)}).`);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new MediaFailure('upstream_error', `${label}: the file it made could not be downloaded (HTTP ${response.status}).`, response.status);
  }
  return { bytes: await bodyBytes(response, label, signal), type: response.headers.get('content-type') ?? '' };
}
