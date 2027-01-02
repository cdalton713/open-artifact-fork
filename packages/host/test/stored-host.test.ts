/**
 * The whole host with its artifacts and published types in an object store (`OA_ARTIFACTS_URL`): what a computer pushes,
 * what a page writes and what an admin publishes outlives the disk the host ran on. The store is a stand-in for Azure Blob
 * Storage; the catalog stays in the data folder here, so "another computer" is the same folder with every copy gone.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { LINK_API_PREFIX, type LinkFilesResult, type LinkManifest } from '@openartifactsai/protocol';
import { archiveEntries, writeZip } from '@openartifactsai/type-server';
import { ConfigError, parseConfig } from '../src/core/config.ts';
import type { UserRecord } from '../src/core/types.ts';
import { parseNodeEnv } from '../src/node/env.ts';
import { startHost, type RunningHost, type StartHostOptions } from '../src/node/host.ts';
import { startBlobServer, type BlobServer } from './blob-server.ts';
import { packageOf, UID } from './site-type-fixture.ts';

const SAMPLE = fileURLToPath(new URL('../../../test-artifacts/whiteboard/elements', import.meta.url));
const MAIN = fileURLToPath(new URL('../src/node/main.ts', import.meta.url));
const ID = 'art_storedhost0001';

async function until(what: string, check: () => boolean | Promise<boolean>, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) assert.fail(`${what}: not within ${ms} ms`);
    await sleep(20);
  }
}

async function zipOf(folder: string): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Buffer[] = [];
  await writeZip(await archiveEntries(folder), async (chunk) => void chunks.push(chunk));
  return new Uint8Array(Buffer.concat(chunks));
}

/** A request on an artifact's content host. */
function call(port: number, method: string, url: string, body?: unknown): Promise<{ status: number; body: string }> {
  const target = new URL(url);
  return new Promise((done, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path: target.pathname + target.search, headers: { host: target.host, ...(body === undefined ? {} : { 'content-type': 'application/json' }) } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => done({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

describe('a host whose artifacts are in an object store', () => {
  let dir: string;
  let data: string;
  let port: number;
  let blobs: BlobServer;
  let host: RunningHost | null = null;
  let lines: string[] = [];
  let token = '';
  let ada: UserRecord;
  let settings: Record<string, string>;

  const start = async (options: Partial<StartHostOptions> = {}): Promise<RunningHost> => {
    host = await startHost({
      config: parseConfig(settings),
      env: { ...parseNodeEnv(settings), assetsDir: join(dir, 'assets') },
      uiDir: join(dir, 'ui'),
      pages: { typesDir: join(import.meta.dirname, '..', '..', '..', 'artifact-types'), clientDir: join(dir, 'client') },
      log: (line) => lines.push(line),
      ...options,
    });
    return host;
  };
  const stop = async (): Promise<void> => {
    await host?.stop();
    host = null;
  };
  /** The disk of another computer: the site's catalog, and none of the copies. */
  const loseTheDisk = async (): Promise<void> => {
    for (const name of await readdir(data)) if (!name.startsWith('host.') && !name.endsWith('.json') && name !== 'owner-key') await rm(join(data, name), { recursive: true, force: true });
    assert.equal(existsSync(join(data, 'artifacts')), false);
    assert.equal(existsSync(join(data, 'types')), false);
  };
  const link = (name: string, query = '', init: RequestInit = {}): Promise<Response> =>
    fetch(`http://localhost:${port}${LINK_API_PREFIX}${name}${query}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.headers as Record<string, string>) } });
  const zip = (bytes: Uint8Array<ArrayBuffer>): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/zip' }, body: bytes });
  const manifest = async (): Promise<LinkManifest['files']> => ((await (await link('manifest', `?id=${ID}`)).json()) as LinkManifest).files;
  const page = async (id = ID): Promise<string> => (await host!.rooms.pageFor((await host!.catalog.getArtifact(id))!, { kind: 'user', id: ada.id, name: ada.name, siteRole: ada.siteRole }, 'owner')).pageUrl;
  const kept = (id = ID): Record<string, { sha256: string }> => (JSON.parse(blobs.text(`artifacts/${id}/index.json`) ?? '{"files":{}}') as { files: Record<string, { sha256: string }> }).files;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-stored-host-'));
    data = join(dir, 'data');
    const assets = join(dir, 'assets');
    await mkdir(join(assets, 'editors', 'whiteboard', 'assets'), { recursive: true });
    await writeFile(join(assets, 'editors', 'whiteboard', 'index.html'), '<!doctype html><html><head><script src="./assets/index-Ab12Cd34.js"></script></head><body></body></html>');
    await writeFile(join(assets, 'editors', 'whiteboard', 'assets', 'index-Ab12Cd34.js'), '/* editor */');
    await mkdir(join(assets, 'shell'), { recursive: true });
    await writeFile(join(assets, 'shell', 'index.html'), '<!doctype html><script>window.boot=/*__OPEN_ARTIFACTS_BOOT__*/null;</script>');
    await writeFile(join(assets, 'support.js'), '/* runtime */');
    for (const name of ['shell', 'home']) await mkdir(join(dir, 'ui', name), { recursive: true });
    await mkdir(join(dir, 'client'), { recursive: true });
    for (const name of ['runtime.js', 'imports.js', 'shell.js', 'comments.js', 'shell.css', 'comments.css']) await writeFile(join(dir, 'client', name), `/* ${name} */`);
    await writeFile(join(dir, 'client', 'shell.html'), '<!doctype html><title>inner shell</title>');
    const probe = createServer();
    await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done));
    port = (probe.address() as AddressInfo).port;
    await new Promise<void>((done) => probe.close(() => done()));
    blobs = await startBlobServer();
    settings = {
      OA_APP_ORIGIN: `http://localhost:${port}`,
      OA_CONTENT_ORIGIN: `http://{id}.content.localhost:${port}`,
      OA_SIGNING_KEYS: 's'.repeat(40),
      OA_OWNER_KEY: 'o'.repeat(40),
      OA_DATA_DIR: data,
      OA_PORT: String(port),
      OA_BIND: '127.0.0.1',
      ...blobs.env,
    };
    await start();
    ada = await host!.catalog.createUser({ name: 'Ada', email: 'ada@example.com', emailVerified: true, siteRole: 'admin' });
    token = (await host!.catalog.issueAgentToken({ userId: ada.id, label: 'test', scopes: ['link'], accessTtlMs: 3600_000 })).accessToken;
  });
  afterEach(() => {
    blobs.fault = null;
  });
  after(async () => {
    await stop();
    await blobs.stop();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('a published artifact is in the store before the computer is told so', async () => {
    const answer = await link('import', `?id=${ID}`, zip(await zipOf(SAMPLE)));
    assert.equal(answer.status, 201, await answer.clone().text());
    const files = await manifest();
    assert.ok(Object.keys(files).length > 3);
    for (const [path, { etag }] of Object.entries(files)) {
      assert.equal(kept()[path]?.sha256, etag, path);
      assert.ok(blobs.blobs.has(`artifacts/${ID}/files/${etag}`), path);
    }
  });

  it('and so is a file it pushes; one that cannot be kept is refused, and the artifact stays usable', async () => {
    const push = (path: string, text: string): Promise<Response> =>
      link('files', '', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: ID, writes: [{ path, content: Buffer.from(text).toString('base64'), if_match: null }] }) });
    const note = JSON.stringify({ type: 'note', x: 1, y: 2, text: 'From the laptop', color: 'yellow' });
    const pushed = await push('db/elements/pushed.json', note);
    assert.equal(pushed.status, 200, await pushed.clone().text());
    const [result] = ((await pushed.json()) as LinkFilesResult).results;
    assert.ok(result && 'etag' in result, JSON.stringify(result));
    assert.equal(blobs.text(`artifacts/${ID}/files/${result.etag}`), note);
    blobs.fault = () => 403;
    const refused = await push('db/elements/lost.json', note);
    assert.equal(refused.status, 503);
    assert.equal((await call(port, 'GET', `${await page()}_api/session`)).status, 200);
    blobs.fault = null;
    await until('it is kept after all', () => 'db/elements/lost.json' in kept());
  });

  it('what a page writes is kept without anybody asking', async () => {
    const write = { client: 'p', writes: [{ op: 'set', path: 'elements/bypage', data: { type: 'note', x: 0, y: 0, text: 'From the page', color: 'blue' } }] };
    assert.equal((await call(port, 'POST', `${await page()}_api/db/write`, write)).status, 200);
    await until('the note is in the store', () => 'db/elements/bypage.json' in kept());
  });

  it('what an agent does is in the store before it is told so; while the store refuses, it is done and kept later', async () => {
    const act = (path: string): Promise<Response> =>
      link('call', '', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: ID, action: 'open-artifacts.db.write', args: { writes: [{ op: 'set', path: `elements/${path}`, data: { type: 'note', x: 0, y: 0, text: 'From the agent', color: 'blue' } }] } }) });
    const done = await act('byagent');
    assert.equal(done.status, 200, await done.clone().text());
    assert.ok('db/elements/byagent.json' in kept());
    blobs.fault = () => 403;
    const without = await act('meanwhile');
    assert.equal(without.status, 200, 'told otherwise, the agent would do it again');
    assert.ok(!('db/elements/meanwhile.json' in kept()));
    blobs.fault = null;
    await until('it is kept', () => 'db/elements/meanwhile.json' in kept());
  });

  it('a published type is kept too', async () => {
    const published = await link('types.import', '', zip(packageOf() as Uint8Array<ArrayBuffer>));
    assert.equal(published.status, 201, await published.clone().text());
    assert.ok(Buffer.from(packageOf()).equals(blobs.blobs.get(`types/${UID}/1.0.0/package.oatype`)!.bytes));
  });

  it('another computer has it all: the list without fetching, the page, the archive, the type', async () => {
    const before = await manifest();
    await stop();
    await loseTheDisk();
    await start();
    assert.deepEqual(await manifest(), before, 'nothing for the linked computer to sync');
    assert.equal(existsSync(join(data, 'artifacts', ID)), false, 'the list alone brings nothing here');
    assert.equal((await call(port, 'GET', `${await page()}_api/session`)).status, 200);
    assert.ok(existsSync(join(data, 'artifacts', ID, 'db', 'elements', 'bypage.json')));
    assert.match(await readFile(join(data, 'artifacts', ID, 'db', 'elements', 'pushed.json'), 'utf8'), /From the laptop/);
    assert.deepEqual(await manifest(), before);
    const pkg = await link('types.archive', '?id=poll-kit');
    assert.deepEqual(new Uint8Array(await pkg.arrayBuffer()), packageOf());
    assert.ok(existsSync(join(data, 'types', UID, '1.0.0', 'files', 'index.html')));
  });

  it('a type whose package is gone does not keep the site from starting', async () => {
    const key = `types/${UID}/1.0.0/package.oatype`;
    const had = blobs.blobs.get(key)!;
    await stop();
    await loseTheDisk();
    blobs.blobs.delete(key);
    await start();
    assert.ok(lines.some((line) => /poll-kit 1\.0\.0 cannot run: its package is missing/.test(line)));
    blobs.blobs.set(key, had);
    await stop();
    await start();
  });

  it('a disk that was away when a version was published again gets the package of the last time', async () => {
    const at = join(data, 'types', UID, '1.0.0');
    const page = await readFile(join(at, 'files', 'index.html'), 'utf8');
    await stop();
    await writeFile(join(at, 'package.oatype'), 'an earlier one');
    await writeFile(join(at, 'files', 'index.html'), 'an earlier one');
    await start();
    assert.equal(await readFile(join(at, 'files', 'index.html'), 'utf8'), page);
    assert.ok(Buffer.from(packageOf()).equals(blobs.blobs.get(`types/${UID}/1.0.0/package.oatype`)!.bytes));
  });

  it('an artifact that a host left without listing it can be published again; a listed one, trashed too, cannot be taken', async () => {
    const id = 'art_storedorphan01';
    for (const name of blobs.names(`artifacts/${ID}/`)) {
      const { bytes, etag } = blobs.blobs.get(name)!;
      blobs.blobs.set(name.replace(ID, id), { etag, bytes: name.endsWith('/index.json') ? Buffer.from(bytes.toString().replace(ID, id)) : bytes });
    }
    assert.ok('db/elements/bypage.json' in kept(id));
    const publish = async (as = token): Promise<Response> => link('import', `?id=${id}`, { ...zip(await zipOf(SAMPLE)), headers: { 'content-type': 'application/zip', authorization: `Bearer ${as}` } });
    const answer = await publish();
    assert.equal(answer.status, 201, await answer.clone().text());
    assert.ok(!('db/elements/bypage.json' in kept(id)), 'it is the one that was sent');
    assert.equal((await publish()).status, 409);
    const eve = await host!.catalog.createUser({ name: 'Eve', email: 'eve@example.com', emailVerified: true, siteRole: 'admin' });
    const hers = (await host!.catalog.issueAgentToken({ userId: eve.id, label: 'test', scopes: ['link'], accessTtlMs: 3600_000 })).accessToken;
    const before = kept(id);
    assert.equal(await host!.catalog.trashArtifact(id), true);
    // A host that has only just started has made nothing itself: the catalog alone says that the id is taken.
    await stop();
    await start();
    assert.equal((await publish(hers)).status, 409);
    assert.deepEqual(kept(id), before);
    assert.ok(Object.keys(before).length > 3);
  });

  it('import puts an artifact in the store for the running host, and leaves nothing here', async () => {
    const child = spawn(process.execPath, [MAIN, 'import', SAMPLE, '--owner', 'ada@example.com'], { env: { ...process.env, ...settings }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (out += chunk));
    const code = await new Promise((done) => child.on('close', done));
    assert.equal(code, 0, out);
    const id = /as (art_[0-9a-z]+)/.exec(out)![1]!;
    assert.ok(Object.keys(kept(id)).length > 3);
    assert.equal(existsSync(join(data, 'artifacts', id)), false);
    assert.equal((await call(port, 'GET', `${await page(id)}_api/session`)).status, 200);
  });

  it('deleted for good, it is gone from the store', async () => {
    await stop();
    await start({ trashDays: 0.000001, upkeepMs: 50 });
    assert.equal((await link('unpublish', '', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: ID }) })).status, 200);
    await until('it is gone', () => blobs.names(`artifacts/${ID}/`).length === 0);
    assert.equal(existsSync(join(data, 'artifacts', ID)), false);
  });

  it('a host that may not use its storage does not start', async () => {
    await stop();
    blobs.fault = () => 403;
    await assert.rejects(start(), (error: unknown) => error instanceof ConfigError && /OA_ARTIFACTS_KEY/.test(error.message));
    host = null;
  });
});
