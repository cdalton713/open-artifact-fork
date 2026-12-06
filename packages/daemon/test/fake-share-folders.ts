/**
 * The fake share service (`e2e/lib/fake-share-server.mjs`) with shared folders, for the daemon's folder tests: a
 * proxy in front of it that answers the folder calls of `docs/spec/share-service.md` (`/api/v1/folders*`), keeps each
 * share's `visibility` (`POST /shares`, `PATCH /shares/<id>`) and says it in every share it answers, adds the folder
 * limit and usage to `/me`, and ends the shares of `visibility: 'folder'` that a change of a folder leaves in no live
 * folder, as the service does. Everything else goes to the fake as it is.
 */

import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { startFakeShareServer, type FakeShareServer } from '../../../e2e/lib/fake-share-server.mjs';

interface Folder {
  id: string;
  title: string;
  description: string | null;
  home: string | null;
  status: 'live' | 'revoked';
  folders: Array<{ key: string; name: string; parent: string | null }>;
  items: Array<{ share: string; folder: string | null }>;
  created_at: string;
  updated_at: string;
}

export interface FoldersShareServer {
  /** The site's address (the proxy). */
  origin: string;
  fake: FakeShareServer;
  folders: Map<string, Folder>;
  visibility: Map<string, 'link' | 'folder'>;
  /** Every folder call, in order. */
  calls: Array<{ method: string; path: string; body: unknown }>;
  /** A share's own page: 404 for one with no page of its own. */
  page(shareId: string): Promise<number>;
  /** A shared folder's page. */
  folderPage(folderId: string): Promise<number>;
  close(): Promise<void>;
}

const read = async (req: IncomingMessage): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
};

const send = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
};

const fail = (res: ServerResponse, status: number, code: string, message: string, extra: Record<string, unknown> = {}): void => send(res, status, { error: { code, message, ...extra } });

/** Starts the fake with folders (`folders: false`: a site that does not take them, its discovery says none). */
export async function startFoldersShareServer(options: { name?: string; folders?: boolean; maxFolders?: number } = {}): Promise<FoldersShareServer> {
  const folders = new Map<string, Folder>();
  const visibility = new Map<string, 'link' | 'folder'>();
  const calls: FoldersShareServer['calls'] = [];
  const withFolders = options.folders !== false;
  const maxFolders = options.maxFolders ?? 50;
  let origin = '';
  let fake!: FakeShareServer;

  const live = (shareId: string): boolean => fake.shares.get(shareId)?.status === 'live';
  const folderView = (f: Folder) => ({
    id: f.id,
    url: `${origin}/f/${f.id}`,
    title: f.title,
    description: f.description,
    home: f.home,
    status: f.status,
    folders: f.folders,
    items: f.items
      .filter((i) => live(i.share))
      .map((i) => {
        const s = fake.shares.get(i.share)!;
        return { share: i.share, title: s.title, type: s.type, folder: i.folder, url: `${origin}/f/${f.id}/${i.share}`, updated_at: f.updated_at };
      }),
    created_at: f.created_at,
    updated_at: f.updated_at,
  });
  /** Ends the folder-only shares in no live folder (the service's rule), and answers them. */
  const sweep = (): string[] => {
    const held = new Set<string>();
    for (const f of folders.values()) if (f.status === 'live') for (const i of f.items) held.add(i.share);
    const revoked: string[] = [];
    for (const [id, v] of visibility) {
      const s = fake.shares.get(id);
      if (v !== 'folder' || !s || s.status !== 'live' || held.has(id)) continue;
      s.status = 'revoked';
      s.live = null;
      revoked.push(id);
    }
    return revoked;
  };
  /** Checks a tree; answers the refusal it sent, or `null`. */
  const checkTree = (res: ServerResponse, body: { folders?: Array<{ key: string; name: string; parent?: string }>; items?: Array<{ share: string; folder?: string }> }): boolean => {
    if (!Array.isArray(body.items)) {
      fail(res, 400, 'invalid_request', 'items: an array.');
      return false;
    }
    const keys = new Set((body.folders ?? []).map((f) => f.key));
    for (const f of body.folders ?? []) {
      if (f.parent !== undefined && !keys.has(f.parent)) {
        fail(res, 400, 'invalid_request', `Unknown parent ${f.parent}.`);
        return false;
      }
    }
    const seen = new Set<string>();
    for (const item of body.items) {
      if (seen.has(item.share)) {
        fail(res, 400, 'invalid_request', `The share ${item.share} twice.`);
        return false;
      }
      seen.add(item.share);
      const s = fake.shares.get(item.share);
      if (!s) {
        fail(res, 404, 'not_found', 'No such share.', { share: item.share });
        return false;
      }
      if (s.status !== 'live') {
        fail(res, 409, 'conflict', 'That share is not live.', { share: item.share, status: s.status });
        return false;
      }
      if (item.folder !== undefined && !keys.has(item.folder)) {
        fail(res, 400, 'invalid_request', `Unknown folder ${item.folder}.`);
        return false;
      }
    }
    return true;
  };
  const tree = (body: { folders?: Array<{ key: string; name: string; parent?: string }>; items: Array<{ share: string; folder?: string }> }) => ({
    folders: (body.folders ?? []).map((f) => ({ key: f.key, name: f.name, parent: f.parent ?? null })),
    items: body.items.map((i) => ({ share: i.share, folder: i.folder ?? null })),
  });

  async function foldersCall(req: IncomingMessage, res: ServerResponse, path: string, raw: Buffer): Promise<void> {
    const token = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
    if (!token || !fake.tokens.has(token)) return fail(res, 401, 'unauthorized', 'Sign in again.');
    const body = raw.length ? JSON.parse(raw.toString('utf8')) : undefined;
    calls.push({ method: req.method ?? 'GET', path, body });
    const now = new Date().toISOString();
    if (path === '/api/v1/folders' && req.method === 'POST') {
      if ([...folders.values()].filter((f) => f.status === 'live').length >= maxFolders) return fail(res, 403, 'quota_exceeded', 'Too many shared folders.', { limit: 'folders' });
      if (typeof body?.title !== 'string' || !body.title) return fail(res, 400, 'invalid_request', 'title.');
      if (!checkTree(res, body)) return;
      const f: Folder = { id: randomBytes(10).toString('hex'), title: body.title, description: body.description ?? null, home: body.home ?? null, status: 'live', ...tree(body), created_at: now, updated_at: now };
      folders.set(f.id, f);
      return send(res, 201, { folder: folderView(f) });
    }
    if (path === '/api/v1/folders' && req.method === 'GET') return send(res, 200, { folders: [...folders.values()].map(folderView) });
    const m = /^\/api\/v1\/folders\/([^/]+)(\/items)?$/.exec(path);
    const f = m ? folders.get(m[1]!) : undefined;
    if (!m || !f) return fail(res, 404, 'not_found', 'No such folder.');
    if (!m[2] && req.method === 'GET') return send(res, 200, { folder: folderView(f) });
    if (f.status !== 'live') return fail(res, 409, 'conflict', 'The folder is not live.', { status: f.status });
    if (!m[2] && req.method === 'PATCH') {
      if (typeof body?.title === 'string') f.title = body.title;
      if (body?.description !== undefined) f.description = body.description;
      if (body?.home !== undefined) f.home = body.home;
      f.updated_at = now;
      return send(res, 200, { folder: folderView(f) });
    }
    if (m[2] && req.method === 'PUT') {
      if (!checkTree(res, body)) return;
      Object.assign(f, tree(body));
      if (body.home !== undefined) f.home = body.home;
      else if (f.home && !f.items.some((i) => i.share === f.home && i.folder === null)) f.home = null;
      f.updated_at = now;
      return send(res, 200, { folder: folderView(f), revoked: sweep() });
    }
    if (!m[2] && req.method === 'DELETE') {
      f.status = 'revoked';
      f.updated_at = now;
      return send(res, 200, { folder: folderView(f), revoked: sweep() });
    }
    return fail(res, 405, 'invalid_request', 'Not that method.');
  }

  /** Says each share's visibility in an answer of `/shares`. */
  const withVisibility = (answer: unknown): unknown => {
    if (!withFolders || !answer || typeof answer !== 'object') return answer;
    const mark = (share: unknown): unknown =>
      share && typeof share === 'object' && typeof (share as { id?: unknown }).id === 'string' ? { ...share, visibility: visibility.get((share as { id: string }).id) ?? 'link' } : share;
    const a = answer as { share?: unknown; shares?: unknown[] };
    return { ...a, ...(a.share ? { share: mark(a.share) } : {}), ...(Array.isArray(a.shares) ? { shares: a.shares.map(mark) } : {}) };
  };

  const proxy = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://proxy');
      const path = url.pathname;
      const raw = await read(req);
      if (withFolders && path.startsWith('/api/v1/folders')) return foldersCall(req, res, path, raw);
      const pageOf = /^\/a\/([^/]+)$/.exec(path);
      if (pageOf && visibility.get(pageOf[1]!) === 'folder') return res.writeHead(404).end('Not here.');
      const folderPage = /^\/f\/([^/]+)/.exec(path);
      if (folderPage) {
        const f = folders.get(folderPage[1]!);
        return res.writeHead(!f ? 404 : f.status === 'live' ? 200 : 410).end();
      }
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(req.headers)) if (typeof value === 'string' && key !== 'host' && key !== 'content-length') headers[key] = value;
      const answer = await fetch(`${fake.origin}${path}${url.search}`, { method: req.method ?? 'GET', headers, ...(raw.length ? { body: new Uint8Array(raw) } : {}) });
      const bytes = Buffer.from(await answer.arrayBuffer());
      const json = (answer.headers.get('content-type') ?? '').includes('json');
      let out: Buffer = bytes;
      if (json && path.startsWith('/api/v1/')) {
        // The fake's own addresses (upload URLs, share pages) are the site's: through this proxy.
        let parsed = JSON.parse(bytes.toString('utf8').split(fake.origin).join(origin) || 'null');
        const asked = raw.length && (req.headers['content-type'] ?? '').includes('json') ? JSON.parse(raw.toString('utf8')) : null;
        if (withFolders && answer.ok && req.method === 'POST' && path === '/api/v1/shares' && parsed?.share?.id) visibility.set(parsed.share.id, asked?.visibility === 'folder' ? 'folder' : 'link');
        const patched = /^\/api\/v1\/shares\/([^/]+)$/.exec(path);
        if (withFolders && answer.ok && req.method === 'PATCH' && patched && (asked?.visibility === 'folder' || asked?.visibility === 'link')) visibility.set(patched[1]!, asked.visibility);
        if (path.startsWith('/api/v1/shares')) parsed = withVisibility(parsed);
        if (withFolders && path === '/api/v1/me' && parsed?.limits) {
          parsed = { ...parsed, limits: { ...parsed.limits, folders: maxFolders }, usage: { ...parsed.usage, folders: [...folders.values()].filter((f) => f.status === 'live').length } };
        }
        out = Buffer.from(JSON.stringify(parsed));
      }
      const back: Record<string, string> = {};
      answer.headers.forEach((value, key) => {
        if (key !== 'content-length' && key !== 'transfer-encoding' && key !== 'connection' && key !== 'content-encoding') back[key] = value;
      });
      res.writeHead(answer.status, back).end(out);
    })().catch((error: unknown) => {
      if (!res.headersSent) res.writeHead(500).end(String(error));
    });
  });
  await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  const name = options.name ?? 'Team Share';
  fake = await startFakeShareServer({
    discovery: () => ({
      open_artifacts: 1,
      site: { name, account_url: `${origin}/account` },
      snapshot: { protocol: 1, api: `${origin}/api/v1`, access: ['link'], roles: ['viewer'], copy: true, ...(withFolders ? { folders: { max: maxFolders } } : {}) },
    }),
  });
  return {
    get origin() {
      return origin;
    },
    fake,
    folders,
    visibility,
    calls,
    page: async (shareId) => (await fetch(`${origin}/a/${shareId}`)).status,
    folderPage: async (folderId) => (await fetch(`${origin}/f/${folderId}`)).status,
    close: async () => {
      const closed = new Promise<void>((done) => proxy.close(() => done()));
      proxy.closeAllConnections?.();
      await closed;
      await fake.close();
    },
  };
}
