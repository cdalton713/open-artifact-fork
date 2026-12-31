/**
 * A client of the share service's API (`/api/v1/…` at `share.endpoint`; the protocol's `share.ts`).
 *
 * Every request carries the device token, when it has one, only to the endpoint's own origin, and never follows a
 * redirect (`refuseRedirect`): an upload address the service hands back is used only when it is on that origin too. A
 * failure is an `OpenArtifactsError` with the service's code; the fields some codes add (`types`, `viewers`, `limit`,
 * `missing`…) ride in `current`. A 401 tells the owner of the token ({@link WebShareClientOptions.signedOut}), which
 * forgets it: the person signs in again.
 */

import {
  ACCOUNT_LIVE_FEATURE,
  CLIENT_FEATURES_HEADER,
  OpenArtifactsError,
  WEB_SHARE_API_PREFIX,
  WEB_SHARE_SHA256_HEADER,
  isLoopbackHostName,
  WEB_FOLDERS_PATH,
  type WebFolder,
  type WebFolderChanged,
  type WebFolderCreate,
  type WebFolderItemsPut,
  type WebFolderPatch,
  type WebShare,
  type WebShareContentRequest,
  type WebShareCreateRequest,
  type WebShareDeviceRequest,
  type WebShareDeviceStart,
  type WebShareDeviceToken,
  type WebShareErrorDetail,
  type WebShareMe,
  type WebShareMeta,
  type WebSharePatchRequest,
  type WebShareStarted,
} from '@openartifactsai/protocol';
import { checkHost, refuseRedirect, sleepFor } from './remote.ts';

type Fetch = typeof fetch;

/** How a redirect from the service is refused (see `refuseRedirect`). */
const REDIRECT_WORDS = {
  what: 'Requests to the share service',
  fix: 'If the share service moved, set its new https address: open-artifacts config set share.endpoint <https://…>.',
};

/**
 * The share service's API origin from a setting or a `--endpoint`: `https`, or plain `http` only for a name of this
 * computer (`localhost`, `*.localhost`, a loopback address), for a service run here while developing. Unlike a Link
 * remote, a private network is not enough: the token and every shared file would cross it in clear text.
 */
export function checkShareEndpoint(raw: unknown): string {
  let url: URL;
  try {
    url = new URL(String(raw ?? '').trim());
  } catch {
    throw new OpenArtifactsError('invalid_argument', `Not a share service address: ${JSON.stringify(raw)}. Give it as https://host.example.com.`);
  }
  if (url.protocol === 'http:' && !isLoopbackHostName(url.hostname)) {
    throw new OpenArtifactsError('invalid_argument', `${url.origin}: the share service must use https (plain http only on this computer: localhost or a loopback address).`, {
      fix: 'Use its https address.',
    });
  }
  return checkHost(url.origin);
}

/** Options of {@link WebShareClient}. */
export interface WebShareClientOptions {
  /** The API origin ({@link checkShareEndpoint}). */
  endpoint: string;
  /** The device token, when this computer is signed in there. */
  token?: () => string | null;
  /** The service answered 401: the token is no good any more. */
  signedOut?: () => void;
  fetch?: Fetch;
}

/** Options of one request. */
interface Send {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  json?: unknown;
  body?: { bytes: Uint8Array; type: string };
  headers?: Record<string, string>;
  /** Send the token (every route but `meta` and the device routes). */
  auth?: boolean;
  /** Ms before giving up. Default 60 s. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** The statuses whose answer has no body. */
const EMPTY = new Set([204, 205, 304]);

/** What a status says when the service's body names no code. */
function codeOfStatus(status: number): string {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 410) return 'expired';
  if (status === 413) return 'too_large';
  if (status === 428) return 'authorization_pending';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'server_failed';
  return 'invalid_request';
}

/** The service's failure as an error with its code, its message and its extra fields. */
async function serviceError(response: Response, what: string): Promise<OpenArtifactsError> {
  const body = (await response.json().catch(() => null)) as { error?: Record<string, unknown> } | null;
  const e = body?.error && typeof body.error === 'object' ? body.error : {};
  const code = typeof e.code === 'string' && e.code ? e.code : codeOfStatus(response.status);
  const message = typeof e.message === 'string' && e.message ? e.message : `${what} answered ${response.status}.`;
  const strings = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string').slice(0, 2000) : undefined);
  const detail: WebShareErrorDetail = { status: response.status };
  if (typeof e.path === 'string') detail.path = e.path;
  if (strings(e.types)) detail.types = strings(e.types)!;
  if (strings(e.viewers)) detail.viewers = strings(e.viewers)!;
  if (typeof e.limit === 'string') detail.limit = e.limit;
  if (typeof e.value === 'number') detail.value = e.value;
  if (strings(e.missing)) detail.missing = strings(e.missing)!;
  if (typeof e.share === 'string') detail.share = e.share;
  const retry = Number(response.headers.get('retry-after'));
  if (Number.isFinite(retry) && retry >= 0 && response.headers.has('retry-after')) detail.retry_after = retry;
  return new OpenArtifactsError(code, message, { status: response.status, current: detail });
}

/** The detail an error from {@link WebShareClient} carries. */
export function webShareDetail(error: unknown): WebShareErrorDetail {
  const current = (error as OpenArtifactsError | null)?.current;
  return current && typeof current === 'object' ? (current as WebShareErrorDetail) : {};
}

/** A path for a URL, each step percent-encoded. */
export function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

/** A client of one endpoint. */
export class WebShareClient {
  readonly endpoint: string;
  private readonly o: WebShareClientOptions;
  private readonly fetchImpl: Fetch;

  constructor(options: WebShareClientOptions) {
    this.o = options;
    this.endpoint = options.endpoint;
    this.fetchImpl = options.fetch ?? fetch;
  }

  /** An address on the endpoint: `path` under the API, or one the service gave that must be on the same origin. */
  private url(path: string): URL {
    const url = path.startsWith('/') ? new URL(`${WEB_SHARE_API_PREFIX}${path}`, this.endpoint) : new URL(path);
    if (url.origin !== new URL(this.endpoint).origin) {
      throw new OpenArtifactsError('invalid_request', `The share service gave an address on another host (${url.origin}): nothing was sent there.`);
    }
    return url;
  }

  private async send(path: string, init: Send = {}): Promise<Response> {
    const token = init.auth === false ? null : (this.o.token?.() ?? null);
    if (init.auth !== false && !token) throw notSignedIn(this.endpoint);
    const url = this.url(path);
    const timeout = AbortSignal.timeout(init.timeoutMs ?? 60_000);
    const signal = init.signal ? AbortSignal.any([timeout, init.signal]) : timeout;
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: init.method ?? (init.json !== undefined || init.body ? 'POST' : 'GET'),
        headers: {
          Accept: 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(init.json !== undefined ? { 'Content-Type': 'application/json; charset=utf-8' } : init.body ? { 'Content-Type': init.body.type } : {}),
          ...init.headers,
        },
        ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : init.body ? { body: init.body.bytes as Uint8Array<ArrayBuffer> } : {}),
        redirect: 'manual',
        signal,
      });
    } catch (error) {
      if (init.signal?.aborted) throw new OpenArtifactsError('cancelled', 'Stopped.');
      throw new OpenArtifactsError('connect_failed', `${this.endpoint} is not reachable: ${(error as Error)?.message ?? error}`);
    }
    refuseRedirect(response, this.endpoint, REDIRECT_WORDS);
    if (response.status === 401 && token) this.o.signedOut?.();
    return response;
  }

  private async json<T>(path: string, init: Send = {}): Promise<T> {
    const response = await this.send(path, init);
    if (!response.ok) throw await serviceError(response, `${this.endpoint}${WEB_SHARE_API_PREFIX}${path.startsWith('/') ? path : ''}`);
    if (EMPTY.has(response.status)) return undefined as T;
    return (await response.json()) as T;
  }

  /** Answers with no body (204). */
  private async done(path: string, init: Send = {}): Promise<void> {
    const response = await this.send(path, init);
    if (!response.ok) throw await serviceError(response, `${this.endpoint}${WEB_SHARE_API_PREFIX}${path.startsWith('/') ? path : ''}`);
    await response.body?.cancel().catch(() => undefined);
  }

  meta(): Promise<WebShareMeta> {
    return this.json<WebShareMeta>('/meta', { auth: false, timeoutMs: 15_000 });
  }

  deviceStart(request: WebShareDeviceRequest): Promise<WebShareDeviceStart> {
    return this.json<WebShareDeviceStart>('/device/start', { auth: false, json: request, timeoutMs: 15_000 });
  }

  /** The token once approved; `authorization_pending`, `expired`, `denied` (and any other refusal) are thrown. */
  deviceToken(deviceCode: string): Promise<WebShareDeviceToken> {
    return this.json<WebShareDeviceToken>('/device/token', { auth: false, json: { device_code: deviceCode }, timeoutMs: 15_000 });
  }

  /** `GET /me`, saying that this client reads the Link address in the account's capabilities (`account-live`). */
  me(): Promise<WebShareMe> {
    return this.json<WebShareMe>('/me', { headers: { [CLIENT_FEATURES_HEADER]: ACCOUNT_LIVE_FEATURE } });
  }

  revoke(): Promise<void> {
    return this.done('/device/revoke', { method: 'POST' });
  }

  create(request: WebShareCreateRequest): Promise<WebShareStarted> {
    return this.json<WebShareStarted>('/shares', { json: request });
  }

  newContent(id: string, request: WebShareContentRequest): Promise<WebShareStarted> {
    return this.json<WebShareStarted>(`/shares/${encodeURIComponent(id)}/contents`, { json: request });
  }

  /** `PUT <upload_url>/<path>`: one file's bytes, with their sha256. */
  upload(uploadUrl: string, path: string, bytes: Uint8Array, sha256: string, signal?: AbortSignal): Promise<void> {
    return this.done(`${uploadUrl.replace(/\/+$/, '')}/${encodePath(path)}`, {
      method: 'PUT',
      body: { bytes, type: 'application/octet-stream' },
      headers: { [WEB_SHARE_SHA256_HEADER]: sha256 },
      timeoutMs: 300_000,
      ...(signal ? { signal } : {}),
    });
  }

  /** `PUT …/preview`: the picture link previews show, a PNG or a JPEG (`type` is what its bytes are). */
  preview(id: string, contentId: string, bytes: Uint8Array, type: 'image/png' | 'image/jpeg'): Promise<void> {
    return this.done(`/shares/${encodeURIComponent(id)}/contents/${encodeURIComponent(contentId)}/preview`, { method: 'PUT', body: { bytes, type } });
  }

  commit(id: string, contentId: string): Promise<{ share: WebShare }> {
    return this.json<{ share: WebShare }>(`/shares/${encodeURIComponent(id)}/contents/${encodeURIComponent(contentId)}/commit`, { method: 'POST' });
  }

  list(all = false): Promise<{ shares: WebShare[] }> {
    return this.json<{ shares: WebShare[] }>(`/shares${all ? '?all=1' : ''}`);
  }

  get(id: string): Promise<{ share: WebShare }> {
    return this.json<{ share: WebShare }>(`/shares/${encodeURIComponent(id)}`);
  }

  patch(id: string, request: WebSharePatchRequest): Promise<{ share: WebShare }> {
    return this.json<{ share: WebShare }>(`/shares/${encodeURIComponent(id)}`, { method: 'PATCH', json: request });
  }

  remove(id: string): Promise<void> {
    return this.done(`/shares/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  // ---- shared folders (`folder-shares.ts`) ----------------------------------------------------------------------

  createFolder(request: WebFolderCreate): Promise<{ folder: WebFolder }> {
    return this.json<{ folder: WebFolder }>(WEB_FOLDERS_PATH, { json: request });
  }

  getFolder(id: string): Promise<{ folder: WebFolder }> {
    return this.json<{ folder: WebFolder }>(`${WEB_FOLDERS_PATH}/${encodeURIComponent(id)}`);
  }

  /** `PATCH`: title, description, home page (`null` clears the description or the home page). */
  patchFolder(id: string, request: WebFolderPatch): Promise<{ folder: WebFolder }> {
    return this.json<{ folder: WebFolder }>(`${WEB_FOLDERS_PATH}/${encodeURIComponent(id)}`, { method: 'PATCH', json: request });
  }

  /** `PUT …/items`: the whole tree (subfolders and artifacts), replacing the one there. */
  putFolderItems(id: string, request: WebFolderItemsPut): Promise<WebFolderChanged> {
    return this.json<WebFolderChanged>(`${WEB_FOLDERS_PATH}/${encodeURIComponent(id)}/items`, { method: 'PUT', json: request });
  }

  deleteFolder(id: string): Promise<WebFolderChanged> {
    return this.json<WebFolderChanged>(`${WEB_FOLDERS_PATH}/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }
}

/** The refusal of a call that needs the person signed in. */
export function notSignedIn(endpoint: string): OpenArtifactsError {
  return new OpenArtifactsError('unauthorized', `This computer is not signed in to the share service (${endpoint}).`, {
    fix: 'The person signs in: open-artifacts account login.',
  });
}

/** Options of {@link pollShareDevice}. */
export interface PollShareOptions {
  /** Waits `ms` (tests pass one that does not). */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  signal?: AbortSignal;
}

/**
 * Polls `device/token` every `interval` seconds until the person approves (the token), refuses (`denied`) or the code
 * runs out (`expired`). A service that cannot be reached, or answers 5xx, is asked again at the next interval;
 * `rate_limited` waits longer for the rest of the flow.
 */
export async function pollShareDevice(client: WebShareClient, start: WebShareDeviceStart, options: PollShareOptions = {}): Promise<WebShareDeviceToken> {
  const sleep = options.sleep ?? sleepFor;
  const now = options.now ?? Date.now;
  const deadline = now() + start.expires_in * 1000;
  let interval = Math.max(50, start.interval * 1000);
  for (;;) {
    await sleep(interval, options.signal);
    if (options.signal?.aborted) throw new OpenArtifactsError('cancelled', 'The sign-in was given up.');
    if (now() > deadline) throw new OpenArtifactsError('expired', 'The sign-in code ran out before it was approved. Start again.');
    try {
      const token = await client.deviceToken(start.device_code);
      if (typeof token?.token !== 'string' || !token.token) throw new OpenArtifactsError('server_failed', `${client.endpoint} answered the sign-in without a token.`);
      return token;
    } catch (error) {
      const code = (error as OpenArtifactsError).code;
      if (code === 'authorization_pending' || code === 'connect_failed' || code === 'server_failed') continue;
      if (code === 'rate_limited') {
        interval += 5000;
        continue;
      }
      if (code === 'expired') throw new OpenArtifactsError('expired', 'The sign-in code ran out before it was approved. Start again.', { status: 410 });
      if (code === 'denied') throw new OpenArtifactsError('denied', 'The sign-in was refused in the browser.', { status: 403 });
      throw error;
    }
  }
}
