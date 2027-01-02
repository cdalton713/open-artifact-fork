import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { LIBRARY_ROUTES, parseWebShareCopyLink, type DaemonState, type ToolCallResult } from '@openartifactsai/protocol';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { files as paths } from '../src/paths.ts';
import { fetchSharedCopy } from '../src/share-copy.ts';

/**
 * A local copy of an artifact shared to the web, from its copy link: the link's forms, `copy.json` and its refusals,
 * the content origin's rules (https or loopback, the manifest on it, no redirect, `sec-fetch-dest: empty`, each step
 * of a path percent-encoded), the size and sha256 checks and the limits (nothing written on any failure), the import
 * route's `{ url }` and `Artifact {action: "import"}` (permission, result).
 */

const workspace = tempDir('open-artifacts-copy-ws-');
const userTypes = process.env.OPEN_ARTIFACTS_USER_TYPES!;
const COPYABLE_UID = randomUUID();
const POLL_UID = randomUUID();
const POLL_PAGE = '<!doctype html><title>Poll</title><link rel="stylesheet" href="artifact-type/app.css">\n<script>\n// artifact.json\nvar key = "pollster";\nvar capabilities = { "db": {} };\n// end\n</script>\n';

let daemon: Daemon;
let state: DaemonState;

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

// ---- a share service and its content origins, on this computer --------------------------------------------------

interface FakeFile {
  path: string;
  source?: string | null;
  bytes: Buffer;
  /** What the content origin sends instead of `bytes`. */
  served?: Buffer;
}

interface FakeShare {
  id: string;
  title: string;
  type: string;
  type_release?: string;
  files: FakeFile[];
  /** `copy.json` answers this status and error code instead. */
  refuse?: { status: number; code: string };
  /** `copy.json` answers a redirect. */
  redirect?: boolean;
  /** Changes `copy.json`'s answer (another content or manifest address). */
  descriptor?: (d: Record<string, unknown>) => Record<string, unknown>;
  /** A file the content origin answers with a redirect. */
  redirectFile?: string;
}

/** The requests a content origin saw: their path as sent, and their headers. */
const seen: Array<{ origin: string; url: string; headers: IncomingHttpHeaders }> = [];
const servers: Server[] = [];
const shares = new Map<string, { share: FakeShare; origin: string }>();
let shareOrigin = '';

const listen = (server: Server): Promise<string> =>
  new Promise((done) => {
    servers.push(server);
    server.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${(server.address() as { port: number }).port}`));
  });

const json = (res: import('node:http').ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

/** The manifest a content origin serves at `_share/manifest.json`. */
const manifestOf = (share: FakeShare) => ({
  share: share.id,
  title: share.title,
  type: share.type,
  type_release: share.type_release ?? null,
  viewer: '0.23.0',
  updated_at: '2026-12-01T00:00:00.000Z',
  allow_copy: true,
  files: share.files.map((f) => ({ path: f.path, source: f.source ?? null, size: f.bytes.byteLength, sha256: sha(f.bytes), content_type: null })),
});

/** A content origin for one share, as the service's content zone serves it. */
async function contentOrigin(share: FakeShare): Promise<string> {
  let origin = '';
  const server = createServer((req, res) => {
    seen.push({ origin, url: req.url ?? '', headers: req.headers });
    const raw = (req.url ?? '/').split('?')[0]!.slice(1);
    let path: string;
    try {
      path = raw.split('/').map(decodeURIComponent).join('/');
    } catch {
      return json(res, 400, { error: { code: 'invalid_request', message: 'bad path' } });
    }
    if (path === '_share/manifest.json') return json(res, 200, manifestOf(share));
    // A path a browser would show as a page is refused unless the request says it is not one.
    const dest = req.headers['sec-fetch-dest'];
    if (dest === 'document' || (!dest && /\.(html?|xhtml|xml|svg)$/i.test(path))) {
      res.writeHead(403, { 'content-type': 'text/plain' });
      return res.end('refused');
    }
    if (share.redirectFile === path) {
      res.writeHead(302, { location: `${origin}/elsewhere` });
      return res.end();
    }
    const file = share.files.find((f) => f.path === path);
    if (!file) return json(res, 404, { error: { code: 'not_found', message: 'No such file.' } });
    res.writeHead(200, { 'content-type': 'application/octet-stream' });
    res.end(file.served ?? file.bytes);
  });
  origin = await listen(server);
  return origin;
}

/** Puts a share on the fake service: its content origin, and its `copy.json`. Returns its copy link. */
async function share(s: FakeShare): Promise<string> {
  shares.set(s.id, { share: s, origin: await contentOrigin(s) });
  return `${shareOrigin}/a/${s.id}/copy`;
}

const shareId = (): string => randomUUID().replace(/-/g, '').slice(0, 20);

/** The share service: `/a/<id>/copy.json` (a trailing slash too). */
async function shareService(): Promise<void> {
  const server = createServer((req, res) => {
    const match = /^\/a\/([a-z0-9]{20})\/copy\.json\/?$/.exec((req.url ?? '').split('?')[0]!);
    const entry = match ? shares.get(match[1]!) : undefined;
    if (!entry) return json(res, 404, { error: { code: 'not_found', message: 'No such share.' } });
    const { share: s, origin } = entry;
    if (s.redirect) {
      res.writeHead(302, { location: `${origin}/copy.json` });
      return res.end();
    }
    if (s.refuse) return json(res, s.refuse.status, { error: { code: s.refuse.code, message: `refused: ${s.refuse.code}` } });
    const descriptor = {
      share: s.id,
      url: `${shareOrigin}/a/${s.id}`,
      title: s.title,
      type: s.type,
      updated_at: '2026-12-01T00:00:00.000Z',
      content: origin,
      manifest: `${origin}/_share/manifest.json`,
    };
    json(res, 200, s.descriptor ? s.descriptor(descriptor) : descriptor);
  });
  shareOrigin = await listen(server);
}

// ---- the daemon -----------------------------------------------------------------------------------------------------

/** A POST to a Library route with the daemon token. */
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

const importUrl = (url: string, folder?: string) => post(LIBRARY_ROUTES.import, { url, ...(folder ? { folder } : {}) });

async function tool(caller: { harness: string; session: string; workspace: string }, args: Record<string, unknown>): Promise<ToolCallResult> {
  const r = await post('tools.call', { name: 'Artifact', arguments: args, caller });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body as ToolCallResult;
}

/** Every folder under the workspace, and the artifacts the daemon knows: what a failed copy must leave as it was. */
const footprint = (): string => JSON.stringify({ folders: listAll(workspace), artifacts: daemon.store.list().map((r) => r.id).sort() });
const listAll = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? [d.name, ...listAll(join(dir, d.name)).map((n) => `${d.name}/${n}`)] : [d.name])).sort() : [];

before(async () => {
  writeFileSync(paths.settings(), JSON.stringify({ homeWorkspace: workspace }));
  // A static type of this computer: the copies are of it.
  const dir = join(userTypes, 'copyable');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'artifact-type.json'),
    JSON.stringify({ slug: 'copyable', uid: COPYABLE_UID, name: 'Copyable', title: 'Copyable', description: 'A page.', version: '1.0.0', skill: 'SKILL.md', intents: ['copyable'], engines: { openArtifacts: '>=1' } }),
  );
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>copyable</title>\n');
  writeFileSync(join(dir, 'SKILL.md'), '---\nname: copyable\ndescription: A page.\n---\n\nWrite index.html.\n');
  // A type with a page of its own (frame-host runs its index.html): a share of its artifact flattened into a page is
  // its artifact again here.
  const poll = join(userTypes, 'pollster');
  mkdirSync(join(poll, 'artifact-type'), { recursive: true });
  writeFileSync(
    join(poll, 'artifact-type.json'),
    JSON.stringify({ slug: 'pollster', uid: POLL_UID, name: 'Pollster', title: 'Pollster', description: 'A poll.', version: '2.0.0', skill: 'SKILL.md', intents: ['pollster'], engines: { openArtifacts: '>=1' } }),
  );
  writeFileSync(join(poll, 'index.html'), POLL_PAGE);
  writeFileSync(join(poll, 'artifact-type', 'app.css'), 'body{}');
  writeFileSync(join(poll, 'SKILL.md'), '---\nname: pollster\ndescription: A poll.\n---\n\nWrite db/.\n');
  await shareService();
  const shellDir = tempDir('open-artifacts-shell-');
  daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir: join(shellDir, 'no-home') });
  state = (await readDaemon())!;
});

after(() => {
  daemon.close();
  for (const server of servers) server.close();
});

// ---- the tests ------------------------------------------------------------------------------------------------------

const BLOB = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

/** A share of a few kinds of files: a page, an upload at its web address, a nested path that needs encoding. */
const deck = (extra: Partial<FakeShare> = {}): FakeShare => ({
  id: shareId(),
  title: 'Quarterly plan',
  type: 'copyable',
  type_release: '1.0.0',
  files: [
    { path: 'index.html', bytes: Buffer.from('<!doctype html><title>plan</title><img src="_blob/a1b2c3d4e5f60718293a4b5c6d7e8f90">\n') },
    { path: `_blob/${BLOB}`, source: `_blobs/${BLOB}.png`, bytes: PNG },
    // The same upload at a second address: written once, read once.
    { path: `media/${BLOB}.png`, source: `_blobs/${BLOB}.png`, bytes: PNG },
    { path: 'notes/my notes/a b#c%d.txt', bytes: Buffer.from('nested\n') },
  ],
  ...extra,
});

describe('the copy link', () => {
  test('its three forms, with or without a trailing slash, query and fragment ignored', () => {
    const id = 'abcdefghij0123456789';
    for (const link of [
      `https://openartifacts.net/a/${id}/copy`,
      `https://openartifacts.net/a/${id}/copy/`,
      `https://openartifacts.net/a/${id}/copy.json`,
      `https://openartifacts.net/a/${id}`,
      `https://openartifacts.net/a/${id}/?from=mail#top`,
    ]) {
      assert.deepEqual(parseWebShareCopyLink(link), {
        origin: 'https://openartifacts.net',
        id,
        pageUrl: `https://openartifacts.net/a/${id}`,
        copyUrl: `https://openartifacts.net/a/${id}/copy`,
        copyJsonUrl: `https://openartifacts.net/a/${id}/copy.json`,
      }, link);
    }
    assert.equal(parseWebShareCopyLink(`http://127.0.0.1:9/a/${id}/copy`)?.copyJsonUrl, `http://127.0.0.1:9/a/${id}/copy.json`, 'plain http on loopback');
    assert.equal(parseWebShareCopyLink(`https://shares.example.org/a/${id}`)?.origin, 'https://shares.example.org', 'any https host');
    for (const bad of [
      `http://openartifacts.net/a/${id}/copy`,
      `https://user:pw@openartifacts.net/a/${id}/copy`,
      `https://openartifacts.net/a/${id.slice(1)}/copy`,
      `https://openartifacts.net/a/${id.toUpperCase()}/copy`,
      `https://openartifacts.net/b/${id}/copy`,
      `https://openartifacts.net/a/${id}/copy/more`,
      `https://openartifacts.net/x/a/${id}`,
      `ftp://openartifacts.net/a/${id}`,
      'not a link',
    ]) {
      assert.equal(parseWebShareCopyLink(bad), null, bad);
    }
  });

  test('a copy: every file read from the content origin with sec-fetch-dest: empty, checked, at its folder path', async () => {
    const s = deck();
    const link = await share(s);
    const from = seen.length;
    const r = await importUrl(link);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.type, 'copyable');
    assert.equal(r.body.title, 'Quarterly plan');
    assert.equal(r.body.files, 3, 'the share\'s files: the upload listed at two addresses counts once');
    assert.equal(r.body.copied_from, `${shareOrigin}/a/${s.id}`);
    const root = String(r.body.root);
    assert.ok(root.startsWith(workspace), root);
    assert.match(root, /quarterly-plan$/);
    assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), s.files[0]!.bytes.toString('utf8'));
    assert.deepEqual(readFileSync(join(root, '_blobs', `${BLOB}.png`)), PNG, 'the upload at its folder path');
    assert.ok(!existsSync(join(root, '_blob')) && !existsSync(join(root, 'media')), 'not at its web addresses');
    assert.equal(readFileSync(join(root, 'notes', 'my notes', 'a b#c%d.txt'), 'utf8'), 'nested\n');
    const marker = JSON.parse(readFileSync(join(root, '.artifact.json'), 'utf8')) as Record<string, unknown>;
    assert.equal(marker.type, 'copyable');
    assert.equal(marker.release, '1.0.0');
    assert.ok(typeof marker.id === 'string' && marker.id === r.body.id, 'a new id of its own');

    const requests = seen.slice(from);
    const files = requests.filter((q) => !q.url.startsWith('/_share/'));
    assert.deepEqual(files.map((q) => q.url).sort(), ['/_blob/a1b2c3d4e5f60718293a4b5c6d7e8f90', '/index.html', '/notes/my%20notes/a%20b%23c%25d.txt'], 'each step percent-encoded; one upload read once');
    for (const q of files) assert.equal(q.headers['sec-fetch-dest'], 'empty', q.url);
    for (const q of requests) {
      assert.equal(q.headers.cookie, undefined);
      assert.equal(q.headers.authorization, undefined);
    }
    assert.match(readFileSync(paths.daemonLog(), 'utf8'), new RegExp(`audit: imported ${link.replace(/[.?]/g, '\\$&')} \\(a copy of ${shareOrigin}/a/${s.id}\\) as art_`));
  });

  test('the share page link and copy.json work too, with a folder named', async () => {
    const s = deck({ title: 'Named folder' });
    await share(s);
    const folder = join(workspace, 'chosen', 'copy');
    const page = await importUrl(`${shareOrigin}/a/${s.id}/`, folder);
    assert.equal(page.status, 201, JSON.stringify(page.body));
    assert.equal(page.body.root, folder);
    const again = await importUrl(`${shareOrigin}/a/${s.id}/copy.json?x=1#y`);
    assert.equal(again.status, 201, JSON.stringify(again.body));
    assert.notEqual(again.body.root, folder);
    const taken = await importUrl(`${shareOrigin}/a/${s.id}`, folder);
    assert.equal(taken.body.code, 'conflict', 'a named folder that exists is refused');
  });

  test("copy.json's refusals: not_found, removed, copy_not_allowed; a link that is not one", async () => {
    const before = footprint();
    const gone = await importUrl(`${shareOrigin}/a/${shareId()}/copy`);
    assert.equal(gone.status, 404);
    assert.equal(gone.body.code, 'not_found');
    const removed = await importUrl(await share(deck({ refuse: { status: 410, code: 'removed' } })));
    assert.equal(removed.status, 410);
    assert.equal(removed.body.code, 'removed');
    const closed = await importUrl(await share(deck({ refuse: { status: 403, code: 'copy_not_allowed' } })));
    assert.equal(closed.status, 403);
    assert.equal(closed.body.code, 'copy_not_allowed');
    assert.ok(closed.body.fix);
    const bad = await importUrl('https://openartifacts.net/s/nothing');
    assert.equal(bad.body.code, 'invalid_argument');
    assert.match(bad.body.fix, /\/a\/<id>\/copy/);
    assert.equal(footprint(), before);
  });

  test('no redirect is followed, from copy.json or a file', async () => {
    await assert.rejects(fetchSharedCopy(await share(deck({ redirect: true }))), (e: any) => e.code === 'download_failed' && /redirect/.test(e.message));
    await assert.rejects(fetchSharedCopy(await share(deck({ redirectFile: 'index.html' }))), (e: any) => e.code === 'download_failed' && /redirect/.test(e.message));
  });

  test('the content origin must be https (or loopback), and the manifest on it', async () => {
    const plainHttp = deck({ descriptor: (d) => ({ ...d, content: 'http://example.com', manifest: 'http://example.com/_share/manifest.json' }) });
    await assert.rejects(fetchSharedCopy(await share(plainHttp)), (e: any) => e.code === 'download_failed' && /https/.test(e.message));
    const other = await contentOrigin(deck());
    const elsewhere = deck({ descriptor: (d) => ({ ...d, manifest: `${other}/_share/manifest.json` }) });
    await assert.rejects(fetchSharedCopy(await share(elsewhere)), (e: any) => e.code === 'download_failed' && /not on its content origin/.test(e.message));
    const credentials = deck({ descriptor: (d) => ({ ...d, content: String(d.content).replace('http://', 'http://user:pw@') }) });
    await assert.rejects(fetchSharedCopy(await share(credentials)), (e: any) => e.code === 'download_failed');
    const origins = new Set([other, ...[plainHttp, elsewhere, credentials].map((s) => shares.get(s.id)!.origin)]);
    assert.deepEqual(seen.filter((q) => origins.has(q.origin)), [], 'nothing was read from any of them');
  });

  test('a file of another size or sha256 stops the copy; nothing is written', async () => {
    const before = footprint();
    const longer = deck();
    longer.files[3]!.served = Buffer.from('nested, and more\n');
    const r = await importUrl(await share(longer));
    assert.equal(r.status, 502);
    assert.equal(r.body.code, 'checksum_mismatch');
    const shorter = deck();
    shorter.files[0]!.served = Buffer.from('<p>');
    assert.equal((await importUrl(await share(shorter))).body.code, 'checksum_mismatch');
    const other = deck();
    other.files[3]!.served = Buffer.from('NESTED\n');
    const tampered = await importUrl(await share(other));
    assert.equal(tampered.body.code, 'checksum_mismatch');
    assert.match(tampered.body.message, /sha256/);
    assert.equal(footprint(), before);
  });

  test('over the limits: files, all bytes, one file', async () => {
    const link = await share(deck());
    await assert.rejects(fetchSharedCopy(link, { limits: { files: 2 } }), (e: any) => e.code === 'too_large' && /3 files/.test(e.message));
    await assert.rejects(fetchSharedCopy(link, { limits: { totalBytes: 50 } }), (e: any) => e.code === 'too_large');
    await assert.rejects(fetchSharedCopy(link, { limits: { fileBytes: 10 } }), (e: any) => e.code === 'too_large' && /index\.html/.test(e.message));
    const copy = await fetchSharedCopy(link);
    assert.equal(copy.files, 3);
    assert.equal(copy.bytes, deck().files.filter((f) => f.path !== `media/${BLOB}.png`).reduce((sum, f) => sum + f.bytes.byteLength, 0));
  });

  test('an answer that does not come in time is a timeout', async () => {
    const silent = createServer(() => undefined);
    const origin = await listen(silent);
    await assert.rejects(fetchSharedCopy(`${origin}/a/${shareId()}/copy`, { answerMs: 200 }), (e: any) => e.code === 'timeout');
  });

  test('a type this computer does not have is type_missing; nothing is written', async () => {
    const before = footprint();
    const r = await importUrl(await share(deck({ type: 'ghost' })));
    assert.equal(r.body.code, 'type_missing');
    assert.match(r.body.message, /ghost/);
    assert.equal(footprint(), before);
  });
});

describe('Artifact {action: "import"}', () => {
  const caller = { harness: 'perm-copy', session: 'copy-1', workspace };

  test('makes a copy that is the calling session\'s, shaped like a create', async () => {
    const s = deck({ title: 'Team retro' });
    const link = await share(s);
    const r = await tool(caller, { action: 'import', source: link, open: 'never' });
    assert.equal(r.error, undefined, JSON.stringify(r.error));
    assert.match(String(r.url), /^open-artifacts:\/\/artifact\/art_/);
    assert.ok(String(r.view_url).startsWith('http://'));
    assert.equal(r.title, 'Team retro');
    assert.equal(r.type, 'copyable');
    assert.equal(r.type_url, 'open-artifacts://type/copyable');
    assert.equal(r.files, 3);
    assert.equal(r.bytes, s.files.filter((f) => f.path !== `media/${BLOB}.png`).reduce((sum, f) => sum + f.bytes.byteLength, 0));
    assert.equal(r.copied_from, `${shareOrigin}/a/${s.id}`);
    assert.match(String(r.note), new RegExp(`A copy of ${shareOrigin}/a/${s.id}`));
    assert.match(String(r.next), /view_url/);
    assert.equal(r.open, undefined);
    assert.ok(existsSync(join(String(r.root), '_blobs', `${BLOB}.png`)));
    const record = daemon.store.get(String(r.url).split('/').pop()!)!;
    assert.equal(record.owner?.session, 'copy-1');
    assert.equal(record.title, 'Team retro');
  });

  test('refuses what is not a copy link, and a wrong open', async () => {
    assert.equal((await tool(caller, { action: 'import' })).error?.code, 'invalid_argument');
    const bad = await tool(caller, { action: 'import', source: 'https://example.com/a/short' });
    assert.equal(bad.error?.code, 'invalid_argument');
    assert.ok(bad.error?.fix);
    const open = await tool(caller, { action: 'import', source: `${shareOrigin}/a/${shareId()}/copy`, open: 'after_first_write' });
    assert.equal(open.error?.code, 'invalid_argument');
  });

  test('passes the service\'s refusal on', async () => {
    const r = await tool(caller, { action: 'import', source: await share(deck({ refuse: { status: 403, code: 'copy_not_allowed' } })) });
    assert.equal(r.error?.code, 'copy_not_allowed');
  });

  test('a session that may not create is refused before anything is read', async () => {
    const who = { harness: 'perm-copy', session: 'copy-no-create', workspace };
    daemon.harnesses.pollAttach({ ...who, may: { create: false } });
    const s = deck();
    const r = await tool(who, { action: 'import', source: await share(s) });
    assert.equal(r.error?.code, 'not_granted');
    assert.match(String(r.error?.message), /Artifact import/);
    assert.deepEqual(seen.filter((q) => q.origin === shares.get(s.id)!.origin), []);
  });
});

describe('a share that says where it came from (_artifact.json)', () => {
  /** A page flattened from the type pollster at the service: its page, its type's file, its data, and what it says. */
  const flattened = (origin: Record<string, unknown>, extra: Partial<FakeShare> = {}): FakeShare => ({
    id: shareId(),
    title: 'Lunch poll',
    type: 'page',
    files: [
      { path: '_artifact.json', bytes: Buffer.from(JSON.stringify(origin)) },
      { path: 'index.html', bytes: Buffer.from(POLL_PAGE) },
      { path: 'artifact-type/app.css', bytes: Buffer.from('body{}') },
      { path: 'db/votes/a.json', bytes: Buffer.from('{"choice":"soup"}') },
      { path: `_blob/${BLOB}`, source: `_blobs/${BLOB}.png`, bytes: PNG },
    ],
    ...extra,
  });
  const from = (uid: string) => ({ type: 'pollster', uid, source: 'https://types.example.com/pollster-2.0.0.oatype', release: '2.0.0', network: ['https://api.example.com'] });
  const markerOf = (root: string): Record<string, any> => JSON.parse(readFileSync(join(root, '.artifact.json'), 'utf8')) as Record<string, any>;

  test('flattened from a type that is here: that type’s artifact again, without the type’s page', async () => {
    const r = await importUrl(await share(flattened({ type: 'page', release: null, capabilities: { db: {} }, flattenedFrom: from(POLL_UID) })));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.type, 'pollster');
    assert.equal(r.body.notes, undefined);
    assert.equal(r.body.files, 2, 'its data and its upload');
    const root = String(r.body.root);
    assert.deepEqual(listAll(root), ['.artifact.json', '_blobs', `_blobs/${BLOB}.png`, 'db', 'db/votes', 'db/votes/a.json']);
    const marker = markerOf(root);
    assert.equal(marker.type, 'pollster');
    assert.equal(marker.typeUid, POLL_UID);
    assert.equal(marker.typeSource, 'https://types.example.com/pollster-2.0.0.oatype');
    assert.equal(marker.flattenedFrom, undefined);
    assert.equal(marker.capabilities, undefined);
    assert.equal(daemon.store.get(String(r.body.id))?.typeUid, POLL_UID);
  });

  test('flattened from a type that is not here: a page with the type’s page, the capabilities it may keep, and where to get the type', async () => {
    const other = randomUUID();
    const r = await importUrl(await share(flattened({ type: 'page', release: null, capabilities: { db: {}, sample: {} }, flattenedFrom: from(other) })));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.type, 'page');
    const root = String(r.body.root);
    assert.deepEqual(listAll(root), ['.artifact.json', '_blobs', `_blobs/${BLOB}.png`, 'artifact-type', 'artifact-type/app.css', 'db', 'db/votes', 'db/votes/a.json', 'index.html']);
    assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), POLL_PAGE);
    const marker = markerOf(root);
    assert.equal(marker.type, 'page');
    assert.deepEqual(marker.capabilities, { db: {} }, 'sample is not kept');
    assert.deepEqual(marker.flattenedFrom, from(other));
    assert.deepEqual(daemon.store.get(String(r.body.id))?.capabilities, { db: {} });
    const notes = (r.body.notes as string[]).join('\n');
    assert.match(notes, new RegExp(`the type pollster \\(uid ${other}\\), which this computer does not have`));
    assert.match(notes, /open-artifacts types install https:\/\/types\.example\.com\/pollster-2\.0\.0\.oatype\), then import the link again/);
    assert.match(notes, /asked for sample/);
    assert.match(notes, /may reach https:\/\/api\.example\.com/);
  });

  test('flattened from a type that is here but turned off: a page, saying how to turn the type on', async () => {
    const off = await post(LIBRARY_ROUTES.typesDisable, { id: 'pollster' });
    assert.equal(off.status, 200, JSON.stringify(off.body));
    try {
      const template = { slug: 'lunch-poll', uid: null, version: '1.0.0', source: 'local' };
      const r = await importUrl(await share(flattened({ type: 'page', release: null, capabilities: { db: {} }, flattenedFrom: from(POLL_UID), template })));
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal(r.body.type, 'page', 'not an artifact of the turned-off type');
      const root = String(r.body.root);
      assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), POLL_PAGE, 'the type’s page, as it was shared');
      const marker = markerOf(root);
      assert.equal(marker.type, 'page');
      assert.deepEqual(marker.flattenedFrom, from(POLL_UID));
      assert.deepEqual(marker.template, template);
      const notes = (r.body.notes as string[]).join('\n');
      assert.match(notes, new RegExp(`the type pollster \\(uid ${POLL_UID}\\), which is turned off on this computer: the copy is a page`));
      assert.match(notes, /Turn the type on \(open-artifacts types enable pollster, or Settings → Types\), then import the link again to have it as a pollster artifact\./);
      assert.doesNotMatch(notes, /does not have|types install/);
    } finally {
      await post(LIBRARY_ROUTES.typesEnable, { id: 'pollster' });
    }
    // Turned on again, the same kind of share is a pollster artifact.
    const again = await importUrl(await share(flattened({ type: 'page', release: null, capabilities: { db: {} }, flattenedFrom: from(POLL_UID) })));
    assert.equal(again.body.type, 'pollster');
  });

  test('the template it was made with stays in the copy’s marker and its record; a broken _artifact.json is a copy as always', async () => {
    const template = { slug: 'menu-card', uid: null, version: '1.0.0', source: 'local' };
    const named = deck({ files: [...deck().files, { path: '_artifact.json', bytes: Buffer.from(JSON.stringify({ type: 'copyable', release: '1.0.0', template })) }] });
    const r = await importUrl(await share(named));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const root = String(r.body.root);
    assert.ok(!existsSync(join(root, '_artifact.json')), 'not kept as a file');
    assert.deepEqual(markerOf(root).template, template);
    // As a duplicate does: the record says which template it was made with, and so does what the library shows.
    assert.deepEqual(daemon.store.get(String(r.body.id))?.template, template);
    assert.equal(r.body.template?.slug, 'menu-card');
    // A copy flattened from a type that is here, made with a template: the record keeps it too.
    const restored = await importUrl(await share(flattened({ type: 'page', release: null, capabilities: { db: {} }, flattenedFrom: from(POLL_UID), template })));
    assert.equal(restored.body.type, 'pollster');
    assert.deepEqual(markerOf(String(restored.body.root)).template, template);
    assert.deepEqual(daemon.store.get(String(restored.body.id))?.template, template);
    const broken = await importUrl(await share(deck({ files: [...deck().files, { path: '_artifact.json', bytes: Buffer.from('{not json') }] })));
    assert.equal(broken.status, 201, JSON.stringify(broken.body));
    const plain = markerOf(String(broken.body.root));
    assert.equal(plain.type, 'copyable');
    assert.equal(plain.template, undefined);
    assert.ok(!existsSync(join(String(broken.body.root), '_artifact.json')));
  });
});
