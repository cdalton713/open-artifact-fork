import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer, request, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { LIBRARY_ROUTES, type DaemonState, type ToolCallResult } from '@openartifactsai/protocol';
import { readZip } from '@openartifactsai/server-sdk/zip';
import { fetchClaudeCopy, parseClaudeArtifactLink, skillNameOf } from '../src/claude-artifact.ts';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { importLinkOf } from '../src/import-link.ts';
import { files as paths } from '../src/paths.ts';

/**
 * A local copy of a design canvas shared on claude.ai, from its link: the link's forms, the page naming its content
 * origin, `/_f/current/` and `_files.json`, what is copied (the `project/` files and the uploads they name, an upload
 * without an id of this computer's renamed and its references rewritten, one the origin no longer has left out and
 * named), what is refused (not a design canvas, not shared publicly, a redirect elsewhere, another content origin, a
 * size or sha256 the listing does not give, the limits), and the import route's `{ url }` and
 * `Artifact {action: "import"}` making a design artifact of it.
 */

const workspace = tempDir('open-artifacts-claude-ws-');

let daemon: Daemon;
let state: DaemonState;

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

// ---- claude.ai and its content origins, on this computer -----------------------------------------------------------

interface FakeArtifact {
  /** The page id: `/artifact/<id>`. */
  id: string;
  version: string;
  /** Files of the version, by path. */
  files: Record<string, Buffer>;
  /** Uploads at `/_blob/<id>`: their bytes and media type. */
  blobs?: Record<string, { bytes: Buffer; type: string }>;
  /** `_files.json` lists each file's size and sha256 (as for a signed-in viewer), not paths alone. */
  detailed?: boolean;
  /** Changes `_files.json`'s answer. */
  listing?: (body: Record<string, unknown>) => Record<string, unknown>;
  /** What the version's files are served as instead (a different size or bytes than listed). */
  served?: Record<string, Buffer>;
  /** `/_f/current/` answers this status instead of its redirect (not shared publicly: 403). */
  current?: number;
  /** `/_f/current/` redirects here instead. */
  currentTo?: string;
  /** The page's `data-frame-uchost`, instead of the content origin's. */
  uchost?: string;
  /** A file of the version answered with a redirect. */
  redirectFile?: string;
  /** The page answers with Cloudflare's check for a browser (403, `cf-mitigated: challenge`). */
  challenge?: boolean;
}

const servers: Server[] = [];
const seen: string[] = [];
const artifacts = new Map<string, { artifact: FakeArtifact; frame: string }>();
let site = '';
let counter = 0;

const listen = (server: Server): Promise<string> =>
  new Promise((done) => {
    servers.push(server);
    server.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${(server.address() as { port: number }).port}`));
  });

const send = (res: ServerResponse, status: number, type: string, body: string | Buffer, headers: Record<string, string> = {}): void => {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', ...headers });
  res.end(body);
};

/** One artifact's content origin: `/_f/current/`, `/_f/<ver>/_files.json`, `/_f/<ver>/<path>`, `/_blob/<id>`. */
async function contentOrigin(artifact: FakeArtifact): Promise<string> {
  const server = createServer((req, res) => {
    const url = (req.url ?? '/').split('?')[0]!;
    seen.push(url);
    if (url === '/_f/current/') {
      if (artifact.current) return send(res, artifact.current, 'text/plain', 'Forbidden');
      return send(res, 302, 'text/html', 'Found', { location: artifact.currentTo ?? `/_f/${artifact.version}/` });
    }
    if (url === `/_f/${artifact.version}/_files.json`) {
      const paths = Object.keys(artifact.files);
      const files = artifact.detailed ? Object.fromEntries(paths.map((p) => [p, { size: artifact.files[p]!.byteLength, sha256: sha(artifact.files[p]!) }])) : paths;
      let body: Record<string, unknown> = { ver: artifact.version, files, ...(artifact.detailed ? {} : { narrowed: true }) };
      if (artifact.listing) body = artifact.listing(body);
      return send(res, 200, 'application/json', JSON.stringify(body));
    }
    const prefix = `/_f/${artifact.version}/`;
    if (url.startsWith(prefix)) {
      const path = url.slice(prefix.length).split('/').map(decodeURIComponent).join('/');
      if (path === artifact.redirectFile) return send(res, 302, 'text/plain', 'Found', { location: '/elsewhere' });
      const bytes = artifact.served?.[path] ?? artifact.files[path];
      return bytes ? send(res, 200, 'application/octet-stream', bytes) : send(res, 403, 'text/plain', 'Forbidden');
    }
    const blob = /^\/_blob\/([^/]+)$/.exec(url)?.[1];
    const upload = blob ? artifact.blobs?.[decodeURIComponent(blob)] : undefined;
    if (upload) return send(res, 200, upload.type, upload.bytes);
    send(res, 404, 'text/plain', 'Not found');
  });
  return listen(server);
}

/** claude.ai's artifact pages: `/artifact/<id>` and `/code/artifact/<id>`, naming the artifact's content origin. */
async function claudeSite(): Promise<void> {
  site = await listen(
    createServer((req, res) => {
      const url = (req.url ?? '/').split('?')[0]!;
      seen.push(url);
      const id = /^\/(?:code\/)?artifact\/([^/]+)\/?$/.exec(url)?.[1];
      const found = id ? artifacts.get(id) : undefined;
      // claude.ai answers every id with a page; an artifact nobody shares is refused by its content origin.
      if (found?.artifact.challenge) return send(res, 403, 'text/html', 'Just a moment...', { 'cf-mitigated': 'challenge' });
      const uchost = found ? (found.artifact.uchost ?? new URL(found.frame).host) : '127.0.0.1:9';
      const html = `<!doctype html><html lang="en" data-frame-uuid="693e2d4e-459c-4f63-9946-2860cf8628cb" data-frame-uchost="${uchost}"><head><title>Claude Artifact</title></head><body></body></html>`;
      send(res, 200, 'text/html; charset=utf-8', html);
    }),
  );
}

/** Serves an artifact; its link. */
async function serve(artifact: FakeArtifact): Promise<string> {
  const frame = await contentOrigin(artifact);
  artifacts.set(artifact.id, { artifact, frame });
  return `${site}/artifact/${artifact.id}#page-dcb81aee8d83`;
}

const OWN_BLOB = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 5, 6, 7, 8]);

/** A canvas as claude.ai serves it: Claude's editor beside the project, two artboards, three uploads named. */
const canvas = (extra: Partial<FakeArtifact> = {}): FakeArtifact => {
  const index = {
    v: 3,
    createdOnFiles: { v: 1, at: '2026-11-25T00:20:00Z' },
    title: 'Spring Menu Poster',
    launch: { view: 'canvas' },
    pages: [],
    boards: { 'Main.dc.html': { x: 0, y: 0, w: 880, h: 560 }, 'flows/Checkout.dc.html': { x: 960, y: 0, w: 400, h: 560 } },
    order: ['Main.dc.html', 'flows/Checkout.dc.html'],
    notes: { photo: { x: 0, y: -300, kind: 'image', src: '/_blob/upl_Photo-1' } },
    designSystems: [],
  };
  return {
    id: `Dzm1D2F2hB1Eg4wwG${String(counter++).padStart(5, '0')}`,
    version: '1796447988-6798',
    files: {
      'SKILL.md': Buffer.from('# Claude design\n'),
      'index.html': Buffer.from('<!doctype html><title>editor</title>\n'),
      'artifact-type/app.js': Buffer.from('console.log("editor");\n'),
      'project/canvas.json': Buffer.from(JSON.stringify(index)),
      'project/Main.dc.html': Buffer.from(
        `<!doctype html><html lang="en"><head><title>Menu</title><script src="./support.js"></script></head><body><x-dc>` +
          `<img src="/_blob/upl_Photo-1"><img src="/_blob/${OWN_BLOB}"><img src="/_blob/gone_1"><img src="/_blob/upl_Photo-10">` +
          `</x-dc><script type="text/x-dc" data-dc-script>class Component extends DCLogic {}</script></body></html>`,
      ),
      'project/flows/Checkout.dc.html': Buffer.from(
        `<!doctype html><html lang="en"><head><title>Checkout</title><script src="../support.js"></script></head><body><x-dc><p>Pay</p></x-dc>` +
          `<script type="text/x-dc" data-dc-script>class Component extends DCLogic {}</script></body></html>`,
      ),
    },
    blobs: {
      'upl_Photo-1': { bytes: PNG, type: 'image/png' },
      'upl_Photo-10': { bytes: JPEG, type: 'image/jpeg; charset=binary' },
      [OWN_BLOB]: { bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), type: 'image/svg+xml' },
    },
    ...extra,
  };
};

/** An archive's files, by their path under its top folder. */
const filesOf = async (archive: Buffer): Promise<{ top: string; files: Map<string, Buffer> }> => {
  const files = new Map<string, Buffer>();
  let top = '';
  for (const [name, read] of readZip(archive, 64 * 1024 * 1024)) {
    const [first, ...rest] = name.split('/');
    top = first!;
    if (rest.length && !name.endsWith('/')) files.set(rest.join('/'), read());
  }
  return { top, files };
};

// ---- the daemon -----------------------------------------------------------------------------------------------------

function post(name: string, body: unknown): Promise<{ status: number; body: Record<string, any> }> {
  return new Promise((done, fail) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: daemon.port,
        path: `/api/open-artifacts.${name}`,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Host: `127.0.0.1:${daemon.port}`, Authorization: `Bearer ${state.token}` },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (text += c));
        res.on('end', () => done({ status: res.statusCode ?? 0, body: JSON.parse(text || '{}') as Record<string, any> }));
      },
    );
    req.on('error', fail);
    req.end(JSON.stringify(body));
  });
}

async function tool(caller: { harness: string; session: string; workspace: string }, args: Record<string, unknown>): Promise<ToolCallResult> {
  const r = await post('tools.call', { name: 'Artifact', arguments: args, caller });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body as ToolCallResult;
}

const footprint = (): string => JSON.stringify({ folders: listAll(workspace), artifacts: daemon.store.list().map((r) => r.id).sort() });
const listAll = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? [d.name, ...listAll(join(dir, d.name)).map((n) => `${d.name}/${n}`)] : [d.name])).sort() : [];

before(async () => {
  writeFileSync(paths.settings(), JSON.stringify({ homeWorkspace: workspace }));
  await claudeSite();
  const shellDir = tempDir('open-artifacts-shell-');
  daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir: join(shellDir, 'no-home') });
  state = (await readDaemon())!;
});

after(() => {
  daemon.close();
  for (const server of servers) server.close();
});

// ---- the tests ------------------------------------------------------------------------------------------------------

describe('a claude.ai link', () => {
  test('its forms: a page, under /code/ too, or the content origin; query and fragment ignored', () => {
    const uuid = '693e2d4e-459c-4f63-9946-2860cf8628cb';
    assert.deepEqual(parseClaudeArtifactLink('https://claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2#page-dcb81aee8d83'), {
      pageUrl: 'https://claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2',
      frame: null,
    });
    assert.equal(parseClaudeArtifactLink(' https://claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2/?from=share ')?.pageUrl, 'https://claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2');
    assert.equal(parseClaudeArtifactLink(`https://claude.ai/code/artifact/${uuid}`)?.pageUrl, `https://claude.ai/code/artifact/${uuid}`);
    assert.deepEqual(parseClaudeArtifactLink(`https://${uuid}.frame.claudeusercontent.com/_f/current/`), {
      pageUrl: `https://claude.ai/artifact/${uuid}`,
      frame: `https://${uuid}.frame.claudeusercontent.com`,
    });
    assert.equal(parseClaudeArtifactLink('http://127.0.0.1:9/artifact/abcdef123')?.pageUrl, 'http://127.0.0.1:9/artifact/abcdef123', 'plain http on loopback');
    for (const bad of [
      'http://claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2',
      'https://user:pw@claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2',
      'https://claude.ai:8443/artifact/Dzm1D2F2hB1Eg4wwGtfua2',
      'https://example.com/artifact/Dzm1D2F2hB1Eg4wwGtfua2',
      'https://claude.ai.example.com/artifact/Dzm1D2F2hB1Eg4wwGtfua2',
      'https://claude.ai/artifacts/Dzm1D2F2hB1Eg4wwGtfua2',
      `https://claude.ai/public/artifacts/${uuid}`,
      'https://claude.ai/artifact/abc',
      'https://claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2/more',
      'https://not-a-uuid.frame.claudeusercontent.com/_f/current/',
      `http://${uuid}.frame.claudeusercontent.com/`,
      `https://${uuid}.frame.claudeusercontent.com:444/`,
      'not a link',
    ]) {
      assert.equal(parseClaudeArtifactLink(bad), null, bad);
    }
  });

  test('a copy link of a share and a claude.ai link are both import links; anything else is refused with a fix', () => {
    assert.equal(importLinkOf('https://openartifacts.net/a/abcdefghij0123456789/copy'), 'share');
    assert.equal(importLinkOf('https://claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2'), 'claude');
    assert.throws(() => importLinkOf('https://example.com/x'), (error: any) => error.code === 'invalid_argument' && /claude\.ai/.test(error.fix));
  });
});

describe('a copy of a Claude design canvas', () => {
  test('its project files and the uploads they name, renamed where the id is not one of ours; a missing upload is named', async () => {
    const a = canvas();
    const copy = await fetchClaudeCopy(await serve(a));
    assert.equal(copy.title, 'Spring Menu Poster');
    assert.equal(copy.link.pageUrl, `${site}/artifact/${a.id}`);
    assert.equal(copy.version, a.version);
    const { top, files } = await filesOf(copy.archive);
    assert.equal(top, 'spring-menu-poster');
    const photo = sha(PNG).slice(0, 32);
    const photo10 = sha(JPEG).slice(0, 32);
    assert.deepEqual([...files.keys()].sort(), [
      '.artifact.json',
      `_blobs/${OWN_BLOB}.svg`,
      `_blobs/${photo10}.jpg`,
      `_blobs/${photo}.png`,
      'project/Main.dc.html',
      'project/canvas.json',
      'project/flows/Checkout.dc.html',
    ].sort());
    assert.deepEqual(JSON.parse(files.get('.artifact.json')!.toString()), { type: 'design' });
    assert.deepEqual(files.get(`_blobs/${photo}.png`), PNG);
    assert.deepEqual(files.get(`_blobs/${photo10}.jpg`), JPEG);
    const main = files.get('project/Main.dc.html')!.toString();
    // `upl_Photo-1` is renamed without touching `upl_Photo-10`; ours and the missing one keep their address.
    assert.match(main, new RegExp(`<img src="/_blob/${photo}"><img src="/_blob/${OWN_BLOB}"><img src="/_blob/gone_1"><img src="/_blob/${photo10}">`));
    assert.equal(JSON.parse(files.get('project/canvas.json')!.toString()).notes.photo.src, `/_blob/${photo}`);
    assert.deepEqual(files.get('project/flows/Checkout.dc.html'), a.files['project/flows/Checkout.dc.html']);
    assert.equal(copy.files, 6);
    assert.equal(copy.bytes, [...files].filter(([path]) => path !== '.artifact.json').reduce((sum, [, bytes]) => sum + bytes.byteLength, 0));
    assert.equal(copy.notes.length, 1);
    assert.match(copy.notes[0]!, /\/_blob\/gone_1/);
    assert.ok(!seen.some((url) => url.includes('artifact-type/') || url.endsWith('/SKILL.md')), "Claude's editor is not read");
  });

  test('a listing with sizes and sha256 is checked against them', async () => {
    const ok = canvas({ detailed: true });
    assert.equal((await fetchClaudeCopy(await serve(ok))).files, 6);
    const longer = canvas({ detailed: true, served: { 'project/Main.dc.html': Buffer.from('changed since it was listed, and longer than before it was, by a lot of bytes indeed') } });
    await assert.rejects(fetchClaudeCopy(await serve(longer)), (error: any) => error.code === 'checksum_mismatch');
    const main = canvas().files['project/Main.dc.html']!;
    const same = canvas({ detailed: true, served: { 'project/Main.dc.html': Buffer.alloc(main.byteLength, 0x20) } });
    await assert.rejects(fetchClaudeCopy(await serve(same)), (error: any) => error.code === 'checksum_mismatch' && /sha256/.test(error.message));
  });

  test('another kind of claude.ai artifact is unsupported, and says what it is', async () => {
    const deck = canvas();
    delete deck.files['project/canvas.json'];
    deck.files['project/deck.json'] = Buffer.from('{}');
    await assert.rejects(fetchClaudeCopy(await serve(deck)), (error: any) => error.code === 'unsupported' && /a slide deck/.test(error.message));
    const page = { id: 'plainPage001', version: '1-1', files: { 'index.html': Buffer.from('<!doctype html><p>hi</p>') } };
    await assert.rejects(fetchClaudeCopy(await serve(page)), (error: any) => error.code === 'unsupported' && /a page/.test(error.message));
  });

  test('a Claude doc is unsupported, and its fix says to export its tabs on claude.ai and import the files into a doc', async () => {
    const viewer = (skill: string): FakeArtifact => ({
      id: `claudeDoc${String(counter++).padStart(5, '0')}`,
      version: '1796457316-6376',
      files: {
        'SKILL.md': Buffer.from(skill),
        'index.html': Buffer.from('<!doctype html><title>Claude Docs</title>\n'),
        'artifact-type/app.js': Buffer.from('console.log("viewer");\n'),
      },
    });
    const doc = viewer('---\r\nname: "pages"\r\ndescription: "The shared Claude Docs viewer"\r\n---\r\n# Docs\n');
    await assert.rejects(fetchClaudeCopy(await serve(doc)), (error: any) =>
      error.code === 'unsupported' && /is a Claude doc/.test(error.message) && /Export menu/.test(error.fix) && /\.docx/.test(error.fix) && /Import file…/.test(error.fix),
    );
    // Another type's viewer, or a SKILL.md that cannot be read: refused all the same, saying less.
    const other = viewer('---\nname: kanban\n---\n');
    await assert.rejects(fetchClaudeCopy(await serve(other)), (error: any) => error.code === 'unsupported' && /a type Open Artifacts does not copy/.test(error.message) && !/Claude doc/.test(error.message));
    const unread = { ...viewer('---\nname: pages\n---\n'), redirectFile: 'SKILL.md' };
    await assert.rejects(fetchClaudeCopy(await serve(unread)), (error: any) => error.code === 'unsupported' && /a type Open Artifacts does not copy/.test(error.message));
  });

  test('the name a type gives itself is read from its SKILL.md front matter only', () => {
    assert.equal(skillNameOf('---\nname: pages\ndescription: x\n---\n# Pages'), 'pages');
    assert.equal(skillNameOf('﻿---\r\nname: \'pages\'\r\n---'), 'pages');
    assert.equal(skillNameOf('---\ndescription: x\n---\nname: pages\n'), '');
    assert.equal(skillNameOf('# Pages\nname: pages\n'), '');
  });

  test('an artifact not shared publicly is not_found, with a fix', async () => {
    await assert.rejects(fetchClaudeCopy(await serve(canvas({ current: 403 }))), (error: any) => error.code === 'not_found' && /publicly/.test(error.message) && !!error.fix);
  });

  test('a check for a browser is said as such, not as an artifact not shared', async () => {
    await assert.rejects(fetchClaudeCopy(await serve(canvas({ challenge: true }))), (error: any) => error.code === 'download_failed' && /check for a browser/.test(error.message) && !/publicly/.test(error.message));
  });

  test('no redirect is followed but /_f/current/ to a version of the same origin', async () => {
    await assert.rejects(fetchClaudeCopy(await serve(canvas({ currentTo: 'https://example.com/_f/1/' }))), (error: any) => error.code === 'download_failed' && /not to a version/.test(error.message));
    await assert.rejects(fetchClaudeCopy(await serve(canvas({ currentTo: '/elsewhere/' }))), (error: any) => error.code === 'download_failed');
    await assert.rejects(fetchClaudeCopy(await serve(canvas({ redirectFile: 'project/canvas.json' }))), (error: any) => error.code === 'download_failed' && /redirect/.test(error.message));
  });

  test('the content origin is the one the page names: on loopback a loopback one, on claude.ai its own uuid\'s', async () => {
    await assert.rejects(fetchClaudeCopy(await serve(canvas({ uchost: 'evil.example.com' }))), (error: any) => error.code === 'download_failed' && /not on this computer/.test(error.message));
    const real = globalThis.fetch;
    const asked: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      asked.push(String(input));
      return new Response('<!doctype html><html data-frame-uuid="693e2d4e-459c-4f63-9946-2860cf8628cb" data-frame-uchost="693e2d4e-459c-4f63-9946-2860cf8628cb.evil.example.com">', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    }) as typeof fetch;
    try {
      await assert.rejects(fetchClaudeCopy('https://claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2'), (error: any) => error.code === 'download_failed' && /not claude\.ai's/.test(error.message));
    } finally {
      globalThis.fetch = real;
    }
    assert.deepEqual(asked, ['https://claude.ai/artifact/Dzm1D2F2hB1Eg4wwGtfua2'], 'nothing is read from the origin it named');
  });

  test('a listing path that is not one a folder may hold is refused', async () => {
    const a = canvas({ listing: (body) => ({ ...body, files: [...(body.files as string[]), 'project/../../etc/passwd'] }) });
    await assert.rejects(fetchClaudeCopy(await serve(a)), (error: any) => error.code === 'download_failed' && /passwd/.test(error.message));
    const other = canvas({ listing: (body) => ({ ...body, ver: 'another' }) });
    await assert.rejects(fetchClaudeCopy(await serve(other)), (error: any) => error.code === 'download_failed' && /another version/.test(error.message));
  });

  test('over the limits: files, all bytes, one file', async () => {
    await assert.rejects(fetchClaudeCopy(await serve(canvas()), { limits: { files: 2 } }), (error: any) => error.code === 'too_large');
    await assert.rejects(fetchClaudeCopy(await serve(canvas()), { limits: { totalBytes: 100 } }), (error: any) => error.code === 'too_large');
    await assert.rejects(fetchClaudeCopy(await serve(canvas()), { limits: { fileBytes: 100 } }), (error: any) => error.code === 'too_large');
  });
});

describe('importing a Claude design canvas', () => {
  test('the import route makes a design artifact of it, named from its title, with its notes', async () => {
    const before = footprint();
    const r = await post(LIBRARY_ROUTES.import, { url: await serve(canvas()) });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.type, 'design');
    assert.equal(r.body.title, 'Spring Menu Poster');
    assert.equal(r.body.files, 6);
    assert.match(r.body.copied_from, /\/artifact\/Dzm1D2F2hB1Eg4wwG/);
    assert.match(r.body.notes[0], /gone_1/);
    const root = String(r.body.root);
    assert.ok(root.startsWith(workspace));
    assert.ok(existsSync(join(root, 'project', 'canvas.json')));
    assert.ok(existsSync(join(root, '_blobs', `${OWN_BLOB}.svg`)));
    assert.ok(!existsSync(join(root, 'artifact-type')));
    assert.ok(!existsSync(join(root, 'SKILL.md')));
    assert.notEqual(footprint(), before);
  });

  test('Artifact {action: "import"} makes it the calling session\'s design, its notes in the result', async () => {
    const caller = { harness: 'perm-claude', session: 'claude-1', workspace };
    const r = await tool(caller, { action: 'import', source: await serve(canvas()), open: 'never' });
    assert.equal(r.error, undefined, JSON.stringify(r.error));
    assert.equal(r.type, 'design');
    assert.equal(r.type_url, 'open-artifacts://type/design');
    assert.equal(r.title, 'Spring Menu Poster');
    assert.match(String(r.note), /A copy of .*\/artifact\//);
    assert.ok((r.notes as string[]).some((note) => /gone_1/.test(note)));
    const record = daemon.store.get(String(r.url).split('/').pop()!)!;
    assert.equal(record.owner?.session, 'claude-1');
    assert.equal(record.type, 'design');
    assert.equal(JSON.parse(readFileSync(join(record.root, 'project', 'canvas.json'), 'utf8')).title, 'Spring Menu Poster');
  });

  test('a refusal leaves nothing behind', async () => {
    const caller = { harness: 'perm-claude', session: 'claude-2', workspace };
    const before = footprint();
    const r = await tool(caller, { action: 'import', source: await serve(canvas({ current: 403 })) });
    assert.equal(r.error?.code, 'not_found');
    const bad = await tool(caller, { action: 'import', source: 'https://claude.ai/public/artifacts/693e2d4e-459c-4f63-9946-2860cf8628cb' });
    assert.equal(bad.error?.code, 'invalid_argument');
    assert.match(String(bad.error?.fix), /claude\.ai\/artifact/);
    assert.equal(footprint(), before);
  });
});
