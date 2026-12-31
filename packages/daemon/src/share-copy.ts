/**
 * A local copy of an artifact shared to the web, from its copy link (`docs/spec/share-service.md`, "The copy link"):
 * `open-artifacts import <copy link>`, the `artifacts.import` route's `{ url }` and `Artifact {action: "import"}`.
 *
 * The link names a share ({@link parseWebShareCopyLink}); its `copy.json` ({@link WebShareCopy}) names the live
 * revision's content origin and its manifest ({@link WebShareStoredManifest}). Every file the manifest lists is read
 * from the content origin, six at a time, and checked against its size and sha256; any failure stops the copy before
 * anything is written. The files, at their folder paths (`source ?? path`), and an `.artifact.json` naming the
 * manifest's type and release then make an artifact archive in memory ({@link SharedCopy.archive}), which the caller
 * imports as it imports any archive (`artifact-import.ts`): the same checks, a type of this computer must open it, and
 * it gets a new id. A share whose revision says where it came from (`_artifact.json`, `web-share-flatten.ts`) is
 * copied as it says: a page flattened from a type is that type's artifact again where the type is here, else a page
 * that says which type it was; a template it was made with is kept in its marker. `_artifact.json` is not kept.
 *
 * Nothing is sent but the requests themselves: no token, no cookie, no redirect followed. Every address is https, or
 * plain http on this computer's loopback (tests).
 */

import { createHash } from 'node:crypto';
import {
  OpenArtifactsError,
  isLoopbackHostName,
  parseWebShareCopyLink,
  readWebShareOrigin,
  webSharePathProblem,
  WEB_SHARE_ORIGIN_MAX_BYTES,
  WEB_SHARE_ORIGIN_PATH,
  WEB_SHARE_UPLOADS_AT_ONCE,
  type WebShareCopy,
  type WebShareCopyLink,
  type WebShareStoredManifest,
} from '@openartifactsai/protocol';
import { zipBytes, type ArchiveEntry } from '@openartifactsai/server-sdk/zip';
import { ARTIFACT_IMPORT_LIMITS } from './artifact-import.ts';
import { slugify } from './store.ts';
import { copyPlan, type CopyTypeFinder } from './web-share-flatten.ts';

/**
 * What a copy may hold: the import's limits, less one file for the marker written beside the share's files, with
 * everything together kept within what the archive it becomes may be (`ARTIFACT_IMPORT_LIMITS.zipBytes`).
 */
export const SHARE_COPY_LIMITS: Readonly<ShareCopyLimits> = {
  files: ARTIFACT_IMPORT_LIMITS.files - 1,
  totalBytes: Math.min(ARTIFACT_IMPORT_LIMITS.totalBytes, ARTIFACT_IMPORT_LIMITS.zipBytes - 64 * 1024 * 1024),
  fileBytes: ARTIFACT_IMPORT_LIMITS.fileBytes,
};

/** What a copy may hold: files (each folder path once), their bytes together, and one file's bytes. */
export interface ShareCopyLimits {
  files: number;
  totalBytes: number;
  fileBytes: number;
}

/** How long `copy.json` and the manifest may take, each. */
export const SHARE_COPY_ANSWER_MS = 30_000;

/** How long one file may take. */
export const SHARE_COPY_FILE_MS = 120_000;

/** The largest `copy.json` read. */
const COPY_JSON_MAX = 64 * 1024;

/** The largest manifest read: room for every file a copy may hold. */
const MANIFEST_MAX = 32 * 1024 * 1024;

/** A copy downloaded and checked, ready to be imported. */
export interface SharedCopy {
  link: WebShareCopyLink;
  /** What `copy.json` answered. */
  copy: WebShareCopy;
  manifest: WebShareStoredManifest;
  /** The artifact archive of the copy: one top folder named from the title, its files and `.artifact.json`. */
  archive: Buffer;
  /** Files of the copy (each folder path once), and their bytes. */
  files: number;
  bytes: number;
  /** What the copy says of itself (a page flattened from a type this computer does not have), in a sentence each. */
  notes: string[];
  /** The type a page flattened from a type is that type's artifact again with, when that type is here. */
  restored: string | null;
}

/** Options of {@link fetchSharedCopy}; tests make the limits and times smaller. */
export interface SharedCopyOptions {
  limits?: Partial<ShareCopyLimits>;
  answerMs?: number;
  fileMs?: number;
  /**
   * The type of this computer a page flattened from a type is that type's artifact again with (`copyTypeFinder`).
   * Unset: none, so such a copy is a page.
   */
  findType?: CopyTypeFinder;
}

/** What to give instead of something that is not a copy link. */
export const COPY_LINK_FIX = 'Give the copy link the share page offers (https://<host>/a/<id>/copy), or the share page link itself (https://<host>/a/<id>).';

/** The share service's answer cannot make a copy (502): it is not what the protocol says. */
const badAnswer = (message: string): OpenArtifactsError => new OpenArtifactsError('download_failed', message, { status: 502 });

/** One line of someone else's text, safe to put in a message. */
export const plain = (text: unknown): string => String(text ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, 200);

/** Reads a copy link, or refuses it (`invalid_argument`). */
export function copyLinkOf(source: string): WebShareCopyLink {
  const link = parseWebShareCopyLink(source);
  if (!link) {
    throw new OpenArtifactsError('invalid_argument', `${plain(source) || 'That'} is not a copy link of an artifact shared to the web.`, { fix: COPY_LINK_FIX });
  }
  return link;
}

/** An https address, or plain http on a loopback host, with no user name or password; else `null`. */
function webAddress(address: unknown): URL | null {
  if (typeof address !== 'string') return null;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.protocol === 'https:' || (url.protocol === 'http:' && isLoopbackHostName(url.hostname))) return url;
  return null;
}

/** How long a request may take (`ms`, run out when `timeout` aborts), and what stops it sooner (`stop`). */
export interface Deadline {
  ms: number;
  timeout: AbortSignal;
  stop?: AbortSignal;
}

export const deadline = (ms: number, stop?: AbortSignal): Deadline => ({ ms, timeout: AbortSignal.timeout(ms), ...(stop ? { stop } : {}) });

/** A GET with nothing of this computer's in it: no credentials, no redirect followed, within its deadline. */
async function get(url: string, d: Deadline, headers: Record<string, string>): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, { method: 'GET', redirect: 'manual', credentials: 'omit', signal: d.stop ? AbortSignal.any([d.stop, d.timeout]) : d.timeout, headers });
  } catch (error) {
    throw fetchFailure(error, url, d);
  }
  if (response.status >= 300 && response.status < 400) {
    void response.body?.cancel().catch(() => undefined);
    throw new OpenArtifactsError('download_failed', `${url} answered with a redirect (${response.status}), which a copy does not follow.`, { status: 502 });
  }
  return response;
}

/** A failed or stopped request as the error to answer. */
export function fetchFailure(error: unknown, url: string, d: Deadline): OpenArtifactsError {
  if (error instanceof OpenArtifactsError) return error;
  if (d.stop?.aborted) return new OpenArtifactsError('cancelled', `${url}: stopped, since another file of the copy failed.`);
  if (d.timeout.aborted) return new OpenArtifactsError('timeout', `${url} did not answer within ${d.ms / 1000} s.`, { status: 504 });
  const cause = (error as { cause?: { message?: unknown } })?.cause?.message;
  return new OpenArtifactsError('download_failed', `${url} could not be read (${plain(cause ?? (error as Error)?.message ?? error)}).`, { status: 502 });
}

/** A response's body, at most `max` bytes (`over` is the error past that). */
export async function bodyOf(response: Response, url: string, d: Deadline, max: number, over: () => OpenArtifactsError): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        void reader.cancel().catch(() => undefined);
        throw over();
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof OpenArtifactsError) throw error;
    throw fetchFailure(error, url, d);
  }
  return Buffer.concat(chunks);
}

/** A JSON object answered with 200, or the error its status and body say. */
async function jsonOf(url: string, max: number, ms: number, refusal: (status: number, code: string, message: string) => OpenArtifactsError | null): Promise<Record<string, unknown>> {
  const d = deadline(ms);
  const response = await get(url, d, { accept: 'application/json' });
  const raw = await bodyOf(response, url, d, max, () => badAnswer(`${url} sent more than ${max} bytes.`));
  let body: unknown = null;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    // Not JSON: the status says what happened.
  }
  if (!response.ok) {
    const error = (body as { error?: { code?: unknown; message?: unknown } } | null)?.error;
    const refused = refusal(response.status, typeof error?.code === 'string' ? error.code : '', plain(error?.message));
    if (refused) throw refused;
    throw new OpenArtifactsError('download_failed', `${url} answered ${response.status}${error?.message ? ` (${plain(error.message)})` : ''}.`, { status: 502 });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badAnswer(`${url} did not answer a JSON object.`);
  return body as Record<string, unknown>;
}

/** `copy.json`'s refusals, in the words of this computer. */
function copyRefusal(link: WebShareCopyLink): (status: number, code: string) => OpenArtifactsError | null {
  return (status, code) => {
    if (code === 'not_found' || (!code && status === 404)) {
      return new OpenArtifactsError('not_found', `Nothing is shared at ${link.pageUrl}: the link is wrong, or its sharing stopped.`, {
        fix: 'Ask the person who shared it for a current link.',
        status: 404,
      });
    }
    if (code === 'expired') {
      return new OpenArtifactsError('expired', `${link.pageUrl} has expired, so it cannot be copied: the person who shared it gave the link a time.`, {
        fix: 'Ask them for a new link.',
        status: 410,
      });
    }
    if (code === 'removed' || (!code && status === 410)) {
      return new OpenArtifactsError('removed', `${link.pageUrl} was taken down by the share service, so it cannot be copied.`, { status: 410 });
    }
    if (code === 'copy_not_allowed' || (!code && status === 403)) {
      return new OpenArtifactsError('copy_not_allowed', `The person who shared ${link.pageUrl} does not allow copies of it.`, {
        fix: 'Ask them to turn on "Allow copies" for the share, or to send you the artifact another way.',
        status: 403,
      });
    }
    return null;
  };
}

/** `copy.json`, checked: the share it names, an https content origin, and its manifest on that origin. */
function copyOf(body: Record<string, unknown>, link: WebShareCopyLink): { copy: WebShareCopy; content: URL; manifest: URL } {
  const content = webAddress(body.content);
  if (!content) throw badAnswer(`${link.copyJsonUrl} names a content origin that is not an https:// address (${plain(body.content)}).`);
  const manifest = webAddress(body.manifest);
  if (!manifest || manifest.origin !== content.origin) {
    throw badAnswer(`${link.copyJsonUrl} names a manifest (${plain(body.manifest)}) that is not on its content origin ${content.origin}.`);
  }
  if (body.share !== undefined && body.share !== link.id) throw badAnswer(`${link.copyJsonUrl} answered for another share (${plain(body.share)}).`);
  const text = (value: unknown): string => (typeof value === 'string' ? value : '');
  const copy: WebShareCopy = {
    share: link.id,
    url: link.pageUrl,
    title: plain(body.title),
    type: text(body.type),
    updated_at: text(body.updated_at),
    content: content.origin,
    manifest: manifest.href,
  };
  return { copy, content, manifest };
}

/** The files a manifest lists, checked: one per folder path (the first), and within the limits. */
function filesOf(manifest: Record<string, unknown>, url: string, limits: ShareCopyLimits): Array<{ path: string; folder: string; size: number; sha256: string }> {
  if (typeof manifest.type !== 'string' || !manifest.type) throw badAnswer(`${url} names no type.`);
  if (manifest.type_release !== undefined && manifest.type_release !== null && typeof manifest.type_release !== 'string') {
    throw badAnswer(`${url}: type_release is not a string.`);
  }
  if (!Array.isArray(manifest.files)) throw badAnswer(`${url} lists no files.`);
  const listed = new Map<string, { path: string; folder: string; size: number; sha256: string }>();
  for (const [index, item] of (manifest.files as unknown[]).entries()) {
    const entry = (item && typeof item === 'object' ? item : {}) as { path?: unknown; source?: unknown; size?: unknown; sha256?: unknown };
    const path = typeof entry.path === 'string' ? entry.path : '';
    const folder = entry.source === undefined || entry.source === null ? path : typeof entry.source === 'string' ? entry.source : '';
    const problem = webSharePathProblem(path) ?? webSharePathProblem(folder);
    if (problem) throw badAnswer(`${url}: files[${index}] (${plain(entry.path)}): ${problem}.`);
    if (typeof entry.size !== 'number' || !Number.isSafeInteger(entry.size) || entry.size < 0) throw badAnswer(`${url}: files[${index}] (${path}) has no size.`);
    if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) throw badAnswer(`${url}: files[${index}] (${path}) has no sha256.`);
    if (entry.size > limits.fileBytes) {
      throw new OpenArtifactsError('too_large', `${path} is ${entry.size} bytes, more than one file of a copy may be (${limits.fileBytes}).`, { status: 413 });
    }
    // An upload listed at more than one address is written once.
    if (!listed.has(folder)) listed.set(folder, { path, folder, size: entry.size, sha256: entry.sha256 });
  }
  const files = [...listed.values()];
  if (files.length > limits.files) {
    throw new OpenArtifactsError('too_large', `The share holds ${files.length} files, more than a copy may hold (${limits.files}).`, { status: 413 });
  }
  const total = files.reduce((sum, file) => sum + file.size, 0);
  if (total > limits.totalBytes) {
    throw new OpenArtifactsError('too_large', `The share holds ${total} bytes, more than a copy may hold (${limits.totalBytes}).`, { status: 413 });
  }
  return files;
}

/** One file from the content origin, checked against its size and sha256. */
async function fileOf(content: URL, file: { path: string; size: number; sha256: string }, ms: number, stop: AbortSignal): Promise<Buffer> {
  const url = new URL(`/${file.path.split('/').map(encodeURIComponent).join('/')}`, content.origin).href;
  const d = deadline(ms, stop);
  // `sec-fetch-dest: empty`: the content origin refuses a request without it for a path a browser would show as a page.
  const response = await get(url, d, { accept: '*/*', 'sec-fetch-dest': 'empty' });
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    throw new OpenArtifactsError('download_failed', `${url} answered ${response.status}${response.status === 404 ? ': the share may have changed while it was copied; try again' : ''}.`, { status: 502 });
  }
  const mismatch = (what: string): OpenArtifactsError => new OpenArtifactsError('checksum_mismatch', `${file.path} came with ${what}.`, { status: 502 });
  const bytes = await bodyOf(response, url, d, file.size, () => mismatch(`more than the ${file.size} bytes its manifest lists`));
  if (bytes.byteLength !== file.size) throw mismatch(`${bytes.byteLength} bytes, not the ${file.size} its manifest lists`);
  if (createHash('sha256').update(bytes).digest('hex') !== file.sha256) {
    throw mismatch('bytes whose sha256 is not the one its manifest lists');
  }
  return bytes;
}

/**
 * Downloads the share a copy link names and checks every file; nothing is written. Fails with `invalid_argument` (not
 * a copy link), `not_found`, `removed`, `copy_not_allowed`, `download_failed` (an address that cannot be read, an
 * answer that is not the protocol's, a redirect), `timeout`, `checksum_mismatch` or `too_large`.
 */
export async function fetchSharedCopy(source: string, o: SharedCopyOptions = {}): Promise<SharedCopy> {
  const link = copyLinkOf(source);
  const limits = { ...SHARE_COPY_LIMITS, ...o.limits };
  const answerMs = o.answerMs ?? SHARE_COPY_ANSWER_MS;
  const found = copyOf(await jsonOf(link.copyJsonUrl, COPY_JSON_MAX, answerMs, copyRefusal(link)), link);
  const manifestUrl = found.manifest.href;
  const raw = await jsonOf(manifestUrl, MANIFEST_MAX, answerMs, () => null);
  const files = filesOf(raw, manifestUrl, limits);
  if (raw.share !== undefined && raw.share !== link.id) throw badAnswer(`${manifestUrl} is the manifest of another share (${plain(raw.share)}).`);
  const manifest = raw as unknown as WebShareStoredManifest;

  // Six at a time; the first failure stops the rest.
  const stop = new AbortController();
  const data = new Map<string, Buffer>();
  let next = 0;
  let failure: unknown = null;
  const worker = async (): Promise<void> => {
    while (!failure && next < files.length) {
      const file = files[next++]!;
      try {
        data.set(file.folder, await fileOf(found.content, file, o.fileMs ?? SHARE_COPY_FILE_MS, stop.signal));
      } catch (error) {
        if (!failure) {
          failure = error;
          stop.abort();
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(WEB_SHARE_UPLOADS_AT_ONCE, files.length) }, worker));
  if (failure) throw failure;

  // What the revision says of where it came from (the file at its own path, and small): how the copy is made.
  const said = data.get(WEB_SHARE_ORIGIN_PATH);
  const origin = said && said.byteLength <= WEB_SHARE_ORIGIN_MAX_BYTES ? readWebShareOrigin(said.toString('utf8')) : null;
  const plan = copyPlan(manifest, origin, o.findType);
  const kept = files.filter((file) => plan.keep(file.folder));
  const top = slugify(found.copy.title || manifest.title);
  const mtime = new Date();
  const entries: ArchiveEntry[] = kept.map((file) => ({ name: `${top}/${file.folder}`, file: '', data: data.get(file.folder)!, size: file.size, mode: 0o644, mtime }));
  const marker = plan.marker;
  const markerBytes = Buffer.from(`${JSON.stringify(marker, null, 2)}\n`);
  entries.push({ name: `${top}/.artifact.json`, file: '', data: markerBytes, size: markerBytes.byteLength, mode: 0o644, mtime });
  return {
    link,
    copy: { ...found.copy, type: found.copy.type || manifest.type, title: found.copy.title || plain(manifest.title) },
    manifest,
    archive: await zipBytes(entries),
    files: kept.length,
    bytes: kept.reduce((sum, file) => sum + file.size, 0),
    notes: plan.notes,
    restored: plan.restored,
  };
}
