/**
 * A local copy of a design canvas shared on claude.ai, from its link: `open-artifacts import <link>`, the
 * `artifacts.import` route's `{ url }` and `Artifact {action: "import"}`, the way a copy link of a share is copied
 * (`share-copy.ts`, `import-link.ts`).
 *
 * The link is an artifact page of claude.ai (`https://claude.ai/artifact/<id>`, or `…/code/artifact/<id>`), any query
 * or fragment ignored, or the artifact's content origin itself (`https://<uuid>.frame.claudeusercontent.com/…`). The
 * page names its content origin on its `<html>` (`data-frame-uuid`, `data-frame-uchost`); on that origin,
 * `/_f/current/` redirects to the live version's folder `/_f/<ver>/`, whose `_files.json` lists the version's files.
 * Anyone can read these for an artifact shared publicly; for one that is not, `/_f/current/` refuses (403).
 *
 * Claude's design canvases keep the files of Open Artifacts' design type: `project/canvas.json` and the `.dc.html`
 * artboards beside it. Only such a canvas is copied, and only its `project/` files (the rest is Claude's own editor).
 * Anything else is refused (`unsupported`), saying what it is. A Claude doc's share holds only the Claude Docs viewer
 * (a type whose `SKILL.md` names it `pages`), its text staying in Claude Docs: its refusal says to export the tabs on
 * claude.ai and import the files into a doc here.
 * Every upload they name (`/_blob/<id>`) is read from the content origin's `/_blob/<id>` and becomes an upload of the
 * copy (`_blobs/<id>.<ext>`, the extension from its media type); an id that is not 32 hex digits gets one (the first
 * 32 of its bytes' sha256) and every reference to it is rewritten. An upload the origin no longer has (404, 403, 410)
 * is left out and named in {@link ClaudeCopy.notes}; any other failure stops the copy before anything is written. The
 * files, the uploads and an `.artifact.json` naming the design type make an artifact archive in memory, which the
 * caller imports as it imports any archive (`artifact-import.ts`).
 *
 * Nothing is sent but the requests themselves: no token, no cookie, no redirect followed but `/_f/current/`'s to a
 * folder of the same origin. Only claude.ai and its content origins are read, over https; plain http only on this
 * computer's loopback (tests), where a page may name a loopback content origin.
 */

import { createHash } from 'node:crypto';
import {
  CLAUDE_FRAME_DOMAIN,
  CLAUDE_FRAME_UUID,
  MEDIA_TYPES,
  OpenArtifactsError,
  isLoopbackHostName,
  parseClaudeArtifactLink,
  webSharePathProblem,
  WEB_SHARE_UPLOADS_AT_ONCE,
  type ClaudeArtifactLink,
} from '@openartifactsai/protocol';
import { zipBytes, type ArchiveEntry } from '@openartifactsai/server-sdk/zip';
import { bodyOf, deadline, fetchFailure, plain, SHARE_COPY_ANSWER_MS, SHARE_COPY_FILE_MS, SHARE_COPY_LIMITS, type Deadline, type ShareCopyLimits } from './share-copy.ts';
import { slugify } from './store.ts';

// The link's reading is the protocol's (claude-link.ts), which the home page runs too; these names stay for callers here.
export { CLAUDE_FRAME_DOMAIN, CLAUDE_SITE, parseClaudeArtifactLink, type ClaudeArtifactLink } from '@openartifactsai/protocol';

/** The type a copy of a Claude design canvas is of. */
export const CLAUDE_DESIGN_TYPE = 'design';

/** What to give instead of a link this is not. */
export const CLAUDE_LINK_FIX = 'Give the link of a design canvas shared on claude.ai: https://claude.ai/artifact/<id>, as its Share menu copies it.';

/** The name the Claude Docs viewer gives itself in its `SKILL.md`: an artifact made from it is a Claude doc. */
export const CLAUDE_DOCS_SKILL = 'pages';

/** How to bring a Claude doc over instead: export its tabs on claude.ai, import the files into a doc here. */
export const CLAUDE_DOC_FIX =
  'On claude.ai, open the doc and export each tab you want from its Export menu as Word (.docx) or Markdown (.md), then import each file into a doc here (Import file… in the doc\'s tabs menu, or the docs type\'s import action): each file becomes a tab.';

/** A Claude design canvas downloaded and checked, ready to be imported. */
export interface ClaudeCopy {
  link: ClaudeArtifactLink;
  /** The content origin and the version copied. */
  frame: string;
  version: string;
  /** The canvas's title (`project/canvas.json`), or `''`. */
  title: string;
  /** The artifact archive of the copy: one top folder named from the title, its files, its uploads and `.artifact.json`. */
  archive: Buffer;
  /** Files and uploads written, and their bytes. */
  files: number;
  bytes: number;
  /** What the copy leaves out, in a sentence each (an upload the content origin no longer has). */
  notes: string[];
}

/** Options of {@link fetchClaudeCopy}; tests make the limits and times smaller. */
export interface ClaudeCopyOptions {
  limits?: Partial<ShareCopyLimits>;
  answerMs?: number;
  fileMs?: number;
}

/** The largest artifact page read. */
const PAGE_MAX = 4 * 1024 * 1024;

/** The largest `_files.json` read. */
const LISTING_MAX = 8 * 1024 * 1024;

/** The largest `SKILL.md` read, to tell a Claude doc from another artifact made from a type. */
const SKILL_MAX = 256 * 1024;

const VERSION = /^[A-Za-z0-9._-]{1,128}$/;
const BLOB_ID = /^[A-Za-z0-9_-]{1,128}$/;
/** `/_blob/<id>` where a file names an upload; the id ends where its characters do. */
const BLOB_REF = /\/_blob\/([A-Za-z0-9_-]{1,128})(?![A-Za-z0-9_-])/g;
/** Files read for upload references, by extension. */
const TEXT_FILE = /\.(?:html?|json|css|m?js|svg|md|txt)$/i;

/** The upload of an artifact of this computer: 32 lowercase hex digits. */
const OWN_BLOB_ID = /^[0-9a-f]{32}$/;

/** claude.ai's answer cannot make a copy (502): it is not what its pages and content origins answer. */
const badAnswer = (message: string): OpenArtifactsError => new OpenArtifactsError('download_failed', message, { status: 502 });

/** Extensions by media type: the first of the table's extensions for each. */
const EXTENSION_OF: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const [ext, type] of Object.entries(MEDIA_TYPES)) {
    const bare = type.split(';')[0]!.trim().toLowerCase();
    if (!map.has(bare)) map.set(bare, ext);
  }
  return map;
})();

/** A loopback address with plain http (tests). */
const isLoopbackHttp = (url: URL): boolean => url.protocol === 'http:' && isLoopbackHostName(url.hostname);

/** Reads a link to an artifact of claude.ai, or refuses it (`invalid_argument`). */
export function claudeLinkOf(source: string): ClaudeArtifactLink {
  const link = parseClaudeArtifactLink(source);
  if (!link) throw new OpenArtifactsError('invalid_argument', `${plain(source) || 'That'} is not a link to an artifact shared on claude.ai.`, { fix: CLAUDE_LINK_FIX });
  return link;
}

/** A GET with nothing of this computer's in it, within its deadline; a redirect is answered, not followed. */
async function request(url: string, d: Deadline, accept: string): Promise<Response> {
  try {
    return await fetch(url, { method: 'GET', redirect: 'manual', credentials: 'omit', signal: d.stop ? AbortSignal.any([d.stop, d.timeout]) : d.timeout, headers: { accept } });
  } catch (error) {
    throw fetchFailure(error, url, d);
  }
}

/** Drops a body not read. */
const discard = (response: Response): void => void response.body?.cancel().catch(() => undefined);

/** The artifact is not there for anyone with the link: not shared publicly, or gone. */
const notShared = (link: ClaudeArtifactLink): OpenArtifactsError =>
  new OpenArtifactsError('not_found', `Nothing is shared publicly at ${link.pageUrl}: the link is wrong, the artifact is gone, or its owner shares it only with people they chose.`, {
    fix: 'Ask its owner to share it with anyone who has the link (on claude.ai, its Share menu), then give the link again.',
    status: 404,
  });

/**
 * claude.ai asked for a check that only a browser passes (Cloudflare's `cf-mitigated: challenge`): its 403 then says
 * nothing about whether the artifact is shared, and a copy does not take the check.
 */
function challenged(response: Response, url: string): void {
  if (response.headers.get('cf-mitigated')?.toLowerCase() !== 'challenge') return;
  throw new OpenArtifactsError('download_failed', `claude.ai answered ${url} with a check for a browser, which a copy does not take: the artifact cannot be read now.`, {
    fix: 'Try again later.',
    status: 502,
  });
}

/** A 200 answer, or the error its status means: 403 and 404 are a page not shared publicly, a redirect is refused. */
function ok(response: Response, url: string, link: ClaudeArtifactLink): Response {
  if (response.ok) return response;
  discard(response);
  challenged(response, url);
  if (response.status === 403 || response.status === 404 || response.status === 410) throw notShared(link);
  if (response.status >= 300 && response.status < 400) throw badAnswer(`${url} answered with a redirect (${response.status}), which a copy does not follow.`);
  throw new OpenArtifactsError('download_failed', `${url} answered ${response.status}.`, { status: 502 });
}

/** The content origin the artifact page names on its `<html>`, checked: its own uuid's, or on loopback a loopback one. */
async function frameOf(link: ClaudeArtifactLink, ms: number): Promise<string> {
  if (link.frame) return link.frame;
  const d = deadline(ms);
  const response = ok(await request(link.pageUrl, d, 'text/html'), link.pageUrl, link);
  const html = (await bodyOf(response, link.pageUrl, d, PAGE_MAX, () => badAnswer(`${link.pageUrl} sent more than ${PAGE_MAX} bytes.`))).toString('utf8');
  const tag = /<html\b[^>]*>/i.exec(html)?.[0] ?? '';
  const uuid = /\sdata-frame-uuid="([^"]*)"/.exec(tag)?.[1] ?? '';
  const host = /\sdata-frame-uchost="([^"]*)"/.exec(tag)?.[1] ?? '';
  if (!uuid || !host) throw badAnswer(`${link.pageUrl} is not an artifact page of claude.ai: it names no content origin.`);
  if (isLoopbackHttp(new URL(link.pageUrl))) {
    let origin: URL | null = null;
    try {
      origin = new URL(`http://${host}`);
    } catch {
      origin = null;
    }
    if (!origin || !isLoopbackHostName(origin.hostname) || origin.host !== host) throw badAnswer(`${link.pageUrl} names a content origin that is not on this computer (${plain(host)}).`);
    return origin.origin;
  }
  if (!CLAUDE_FRAME_UUID.test(uuid) || host !== `${uuid}.${CLAUDE_FRAME_DOMAIN}`) {
    throw badAnswer(`${link.pageUrl} names a content origin that is not claude.ai's (${plain(host)}).`);
  }
  return `https://${host}`;
}

/** The live version on the content origin: where `/_f/current/` redirects (`/_f/<ver>/`). */
async function versionOf(frame: string, link: ClaudeArtifactLink, ms: number): Promise<string> {
  const url = `${frame}/_f/current/`;
  const d = deadline(ms);
  const response = await request(url, d, 'text/html');
  discard(response);
  if (response.status < 300 || response.status >= 400) {
    ok(response, url, link);
    throw badAnswer(`${url} did not redirect to the artifact's live version.`);
  }
  let to: URL | null = null;
  try {
    to = new URL(response.headers.get('location') ?? '', url);
  } catch {
    to = null;
  }
  const version = to?.origin === frame ? /^\/_f\/([^/]+)\/$/.exec(to.pathname)?.[1] : undefined;
  if (!version || !VERSION.test(version)) throw badAnswer(`${url} redirected to ${plain(response.headers.get('location'))}, not to a version of the artifact.`);
  return version;
}

/** A file of the version, as `_files.json` lists it: its path, and its size and sha256 when the listing gives them. */
interface Listed {
  path: string;
  size?: number;
  sha256?: string;
}

/** `_files.json` of the version: a list of paths, or an object of each path's `{size, sha256}`. */
async function listingOf(frame: string, version: string, link: ClaudeArtifactLink, ms: number): Promise<Listed[]> {
  const url = `${frame}/_f/${version}/_files.json`;
  const d = deadline(ms);
  const response = ok(await request(url, d, 'application/json'), url, link);
  const raw = await bodyOf(response, url, d, LISTING_MAX, () => badAnswer(`${url} sent more than ${LISTING_MAX} bytes.`));
  const body = jsonOf(raw) as { ver?: unknown; files?: unknown } | null;
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badAnswer(`${url} did not answer a JSON object.`);
  if (body.ver !== undefined && body.ver !== version) throw badAnswer(`${url} lists another version (${plain(body.ver)}).`);
  const files = body.files;
  if (Array.isArray(files)) return files.map((path, index) => (typeof path === 'string' ? { path } : badEntry(url, index)));
  if (files && typeof files === 'object') {
    return Object.entries(files as Record<string, unknown>).map(([path, about], index) => {
      if (!path) return badEntry(url, index);
      const entry = (about && typeof about === 'object' ? about : {}) as { size?: unknown; sha256?: unknown };
      return {
        path,
        ...(typeof entry.size === 'number' && Number.isSafeInteger(entry.size) && entry.size >= 0 ? { size: entry.size } : {}),
        ...(typeof entry.sha256 === 'string' && /^[0-9a-f]{64}$/.test(entry.sha256) ? { sha256: entry.sha256 } : {}),
      } satisfies Listed;
    });
  }
  throw badAnswer(`${url} lists no files.`);
}

/** Bytes as JSON, or `null` when they are not. */
function jsonOf(raw: Buffer): unknown {
  try {
    return JSON.parse(raw.toString('utf8')) as unknown;
  } catch {
    return null;
  }
}

const badEntry = (url: string, index: number): never => {
  throw badAnswer(`${url}: files[${index}] is not a path.`);
};

/** What {@link kindOf} says of an artifact made from a type it does not know by its files alone. */
const OTHER_TYPE = 'an artifact of a type Open Artifacts does not copy';

/** What a Claude artifact that is not a design canvas is, from its files, in a few words. */
function kindOf(paths: ReadonlySet<string>): string {
  if (paths.has('project/deck.json')) return 'a slide deck';
  if (paths.has('project/design-system.json')) return 'a design system';
  if ([...paths].some((path) => path.startsWith('artifact-type/'))) return OTHER_TYPE;
  return 'a page';
}

/** The name the type of a Claude artifact gives itself, `name:` in its `SKILL.md`'s front matter, or `''`. */
export function skillNameOf(text: string): string {
  const front = /^﻿?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1] ?? '';
  return /^name:[ \t]*(["']?)([^"'\r\n]*?)\1[ \t]*$/m.exec(front)?.[2]?.trim() ?? '';
}

/**
 * Whether a Claude artifact made from a type is a Claude doc: what claude.ai shares of one is the docs viewer (the
 * type's files and its `SKILL.md`, named {@link CLAUDE_DOCS_SKILL}), and the doc's text stays in Claude Docs. `false`
 * when its `SKILL.md` cannot be read: the refusal then says less, and is a refusal all the same.
 */
async function isClaudeDoc(base: string, listed: readonly Listed[], ms: number): Promise<boolean> {
  const skill = listed.find((entry) => entry.path === 'SKILL.md');
  if (!skill || (skill.size !== undefined && skill.size > SKILL_MAX)) return false;
  try {
    const got = await fileOf(at(base, skill.path), skill, SKILL_MAX, ms, new AbortController().signal);
    return got !== null && skillNameOf(got.bytes.toString('utf8')) === CLAUDE_DOCS_SKILL;
  } catch {
    return false;
  }
}

/**
 * Why the artifact is not copied: what it is, from its files; a Claude doc, told by its `SKILL.md` when its files alone
 * do not say, says how to bring its tabs over instead.
 */
async function notACanvas(link: ClaudeArtifactLink, base: string, listed: readonly Listed[], paths: ReadonlySet<string>, ms: number): Promise<OpenArtifactsError> {
  const kind = kindOf(paths);
  if (kind === OTHER_TYPE && (await isClaudeDoc(base, listed, ms))) {
    return new OpenArtifactsError('unsupported', `${link.pageUrl} is a Claude doc: its text stays in Claude Docs, and what claude.ai shares of it is only the viewer, so it cannot be copied from its link.`, {
      fix: CLAUDE_DOC_FIX,
    });
  }
  return new OpenArtifactsError('unsupported', `${link.pageUrl} is ${kind} on claude.ai, not a design canvas: Open Artifacts copies Claude's design canvases only.`, {
    fix: 'Give the link of a Claude design (its project holds canvas.json), or ask for the artifact another way.',
  });
}

/** One file from the content origin, at most `max` bytes, checked against its size and sha256 when they are known. */
async function fileOf(url: string, listed: { path: string; size?: number; sha256?: string }, max: number, ms: number, stop: AbortSignal): Promise<{ bytes: Buffer; type: string } | null> {
  const d = deadline(ms, stop);
  const response = await request(url, d, '*/*');
  if (!response.ok) {
    discard(response);
    challenged(response, url);
    if (response.status === 403 || response.status === 404 || response.status === 410) return null;
    throw new OpenArtifactsError('download_failed', `${url} answered ${response.status}${response.status >= 300 && response.status < 400 ? ', a redirect, which a copy does not follow' : ''}.`, { status: 502 });
  }
  const limit = listed.size ?? max;
  const bytes = await bodyOf(response, url, d, limit, () =>
    listed.size === undefined
      ? new OpenArtifactsError('too_large', `${listed.path} is more than one file of a copy may be (${max} bytes).`, { status: 413 })
      : new OpenArtifactsError('checksum_mismatch', `${listed.path} came with more than the ${listed.size} bytes its listing gives.`, { status: 502 }),
  );
  if (listed.size !== undefined && bytes.byteLength !== listed.size) {
    throw new OpenArtifactsError('checksum_mismatch', `${listed.path} came with ${bytes.byteLength} bytes, not the ${listed.size} its listing gives.`, { status: 502 });
  }
  if (listed.sha256 && createHash('sha256').update(bytes).digest('hex') !== listed.sha256) {
    throw new OpenArtifactsError('checksum_mismatch', `${listed.path} came with bytes whose sha256 is not the one its listing gives.`, { status: 502 });
  }
  return { bytes, type: (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase() };
}

/** Runs `work` on each item, six at a time; the first failure stops the rest and is thrown. */
async function eachAtOnce<T>(items: readonly T[], work: (item: T, stop: AbortSignal) => Promise<void>): Promise<void> {
  const stop = new AbortController();
  let next = 0;
  let failure: unknown = null;
  const worker = async (): Promise<void> => {
    while (!failure && next < items.length) {
      const item = items[next++]!;
      try {
        await work(item, stop.signal);
      } catch (error) {
        if (!failure) {
          failure = error;
          stop.abort();
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(WEB_SHARE_UPLOADS_AT_ONCE, items.length) }, worker));
  if (failure) throw failure;
}

/** A path's steps percent-encoded, after `base`. */
const at = (base: string, path: string): string => `${base}/${path.split('/').map(encodeURIComponent).join('/')}`;

/**
 * Downloads the design canvas a claude.ai link names and checks it; nothing is written. Fails with `invalid_argument`
 * (not such a link), `not_found` (not shared publicly, or gone), `unsupported` (not a design canvas),
 * `download_failed` (an address that cannot be read, an answer that is not claude.ai's, a redirect), `timeout`,
 * `checksum_mismatch` or `too_large`.
 */
export async function fetchClaudeCopy(source: string, o: ClaudeCopyOptions = {}): Promise<ClaudeCopy> {
  const link = claudeLinkOf(source);
  const limits = { ...SHARE_COPY_LIMITS, ...o.limits };
  const answerMs = o.answerMs ?? SHARE_COPY_ANSWER_MS;
  const fileMs = o.fileMs ?? SHARE_COPY_FILE_MS;
  const frame = await frameOf(link, answerMs);
  const version = await versionOf(frame, link, answerMs);
  const listed = await listingOf(frame, version, link, answerMs);

  const paths = new Set(listed.map((entry) => entry.path));
  const base = `${frame}/_f/${version}`;
  if (!paths.has('project/canvas.json')) throw await notACanvas(link, base, listed, paths, answerMs);
  const project = new Map<string, Listed>();
  for (const entry of listed) {
    if (!entry.path.startsWith('project/') || project.has(entry.path)) continue;
    const problem = webSharePathProblem(entry.path);
    if (problem) throw badAnswer(`${frame}/_f/${version}/_files.json lists ${plain(entry.path)}: ${problem}.`);
    if (entry.size !== undefined && entry.size > limits.fileBytes) {
      throw new OpenArtifactsError('too_large', `${entry.path} is ${entry.size} bytes, more than one file of a copy may be (${limits.fileBytes}).`, { status: 413 });
    }
    project.set(entry.path, entry);
  }
  if (project.size > limits.files) throw new OpenArtifactsError('too_large', `The canvas holds ${project.size} files, more than a copy may hold (${limits.files}).`, { status: 413 });

  const data = new Map<string, Buffer>();
  let total = 0;
  const count = (bytes: number): void => {
    total += bytes;
    if (total > limits.totalBytes) throw new OpenArtifactsError('too_large', `The canvas holds more than a copy may hold (${limits.totalBytes} bytes).`, { status: 413 });
  };
  await eachAtOnce([...project.values()], async (entry, stop) => {
    const got = await fileOf(at(base, entry.path), entry, limits.fileBytes, fileMs, stop);
    if (!got) throw new OpenArtifactsError('download_failed', `${at(base, entry.path)} is listed but not there: the artifact may have changed while it was copied; try again.`, { status: 502 });
    count(got.bytes.byteLength);
    data.set(entry.path, got.bytes);
  });

  // The uploads the canvas names, read from the content origin.
  const named = new Set<string>();
  for (const [path, bytes] of data) {
    if (!TEXT_FILE.test(path)) continue;
    for (const match of bytes.toString('utf8').matchAll(BLOB_REF)) if (BLOB_ID.test(match[1]!)) named.add(match[1]!);
  }
  if (project.size + named.size > limits.files) {
    throw new OpenArtifactsError('too_large', `The canvas holds ${project.size} files and ${named.size} uploads, more than a copy may hold (${limits.files}).`, { status: 413 });
  }
  const uploads = new Map<string, { id: string; name: string; bytes: Buffer }>();
  const missing: string[] = [];
  await eachAtOnce([...named], async (id, stop) => {
    const got = await fileOf(`${frame}/_blob/${encodeURIComponent(id)}`, { path: `/_blob/${id}` }, limits.fileBytes, fileMs, stop);
    if (!got) {
      missing.push(id);
      return;
    }
    count(got.bytes.byteLength);
    const own = OWN_BLOB_ID.test(id) ? id : createHash('sha256').update(got.bytes).digest('hex').slice(0, 32);
    uploads.set(id, { id: own, name: `${own}.${EXTENSION_OF.get(got.type) ?? 'bin'}`, bytes: got.bytes });
  });

  // References to an upload that got a new id point at it.
  const renamed = new Map([...uploads].filter(([id, upload]) => id !== upload.id).map(([id, upload]) => [id, upload.id]));
  if (renamed.size) {
    for (const [path, bytes] of data) {
      if (!TEXT_FILE.test(path)) continue;
      const text = bytes.toString('utf8');
      const changed = text.replace(BLOB_REF, (whole, id: string) => (renamed.has(id) ? `/_blob/${renamed.get(id)}` : whole));
      if (changed !== text) data.set(path, Buffer.from(changed, 'utf8'));
    }
  }

  // An index that is not JSON has no title: the import's checks say what is wrong with it.
  const canvas = jsonOf(data.get('project/canvas.json')!) as { title?: unknown } | null;
  const title = typeof canvas?.title === 'string' ? plain(canvas.title) : '';

  const top = slugify(title || 'claude-design');
  const mtime = new Date();
  const entries: ArchiveEntry[] = [];
  let files = 0;
  let bytes = 0;
  const add = (name: string, data: Buffer): void => {
    entries.push({ name: `${top}/${name}`, file: '', data, size: data.byteLength, mode: 0o644, mtime });
    files += 1;
    bytes += data.byteLength;
  };
  for (const [path, file] of data) add(path, file);
  const written = new Set<string>();
  for (const upload of uploads.values()) {
    // Two uploads with the same bytes and no id of their own are one file.
    if (written.has(upload.name)) continue;
    written.add(upload.name);
    add(`_blobs/${upload.name}`, upload.bytes);
  }
  const marker = Buffer.from(`${JSON.stringify({ type: CLAUDE_DESIGN_TYPE }, null, 2)}\n`);
  entries.push({ name: `${top}/.artifact.json`, file: '', data: marker, size: marker.byteLength, mode: 0o644, mtime });
  const notes = missing.length
    ? [`${missing.length === 1 ? 'An upload the canvas names is' : `${missing.length} uploads the canvas names are`} no longer on claude.ai, so the copy shows ${missing.length === 1 ? 'it' : 'them'} missing: ${missing.sort().map((id) => `/_blob/${id}`).join(', ')}.`]
    : [];
  return {
    link,
    frame,
    version,
    title,
    archive: await zipBytes(entries),
    files,
    bytes,
    notes,
  };
}
