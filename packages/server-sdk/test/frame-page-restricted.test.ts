/**
 * frame-host page mode, one artifact restricted on its own (a page made with a template the person did not write):
 * mounted with the template's origins (`installedTypeCsp`) and a `capabilityLimit`, its page gets no capability beyond
 * the limit, whatever its `.artifact.json` declares then or later; another page of the same server is not limited.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { installedTypeCsp } from '@openartifactsai/protocol';
import { FrameSite, frameActions, mountFrameSite, type FrameSession } from '../src/frame/index.ts';
import { TypeApi, TypeServer } from '../src/index.ts';

const SECRET = 'test-secret-0123456789';
const LIMITED = 'art_pagelimit01';
const FREE = 'art_pagefree001';
const NETWORK = ['https://api.example.com'];

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
  json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

function http(port: number, opts: { method?: string; path: string; host?: string; headers?: Record<string, string | number>; body?: unknown }): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const data = opts.body === undefined ? undefined : Buffer.from(JSON.stringify(opts.body));
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method: opts.method ?? 'GET',
        path: opts.path,
        headers: { Host: opts.host ?? `127.0.0.1:${port}`, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...opts.headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json: unknown;
          try {
            json = JSON.parse(text);
          } catch {
            json = undefined;
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
        });
      },
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

const marker = (root: string, capabilities: Record<string, unknown>): void => writeFileSync(join(root, '.artifact.json'), JSON.stringify({ id: 'x', type: 'page', capabilities }));

describe('frame-host page mode: a restricted artifact', () => {
  let tmp: string;
  let limitedRoot: string;
  let freeRoot: string;
  let daemon: Server;
  let server: TypeServer;
  let port: number;
  const sites = new Map<string, FrameSite>();
  const pages = new Map<string, string>();

  before(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'open-artifacts-frame-restricted-'));
    const typeDir = join(tmp, 'page');
    mkdirSync(typeDir, { recursive: true });
    writeFileSync(join(typeDir, 'artifact-type.json'), JSON.stringify({ name: 'Page', openArtifacts: { style: 'page' } }));
    writeFileSync(join(typeDir, 'SKILL.md'), '---\nname: page\ndescription: test\n---\n');
    limitedRoot = join(tmp, 'limited');
    freeRoot = join(tmp, 'free');
    for (const root of [limitedRoot, freeRoot]) {
      mkdirSync(root, { recursive: true });
      marker(root, { db: {}, assets: {}, room: {} });
      writeFileSync(join(root, 'index.html'), '<!doctype html><title>kit</title><p id="kit">kit</p>\n');
    }

    daemon = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        const url = new URL(req.url ?? '/', 'http://x');
        res.setHeader('Content-Type', 'application/json');
        if (url.pathname === '/api/open-artifacts.type.artifact') return res.end(JSON.stringify({ id: url.searchParams.get('id'), agentName: 'Agent' }));
        if (url.pathname === '/api/open-artifacts.type.presence') return res.end(JSON.stringify({ presence: 'online', canSend: true, canSendSession: true, busy: false, agentName: 'Agent' }));
        res.end('{}');
      });
    });
    await new Promise<void>((r) => daemon.listen(0, '127.0.0.1', r));

    server = new TypeServer({
      // As frame-host mounts a page the daemon says is restricted: the template's origins and capabilities, no more.
      mountSite: async (r, ctx) => {
        const limited = r === limitedRoot;
        const site = await mountFrameSite(r, {
          ...ctx,
          typeDir,
          page: true,
          ...(limited ? { restricted: true, contentSecurityPolicy: installedTypeCsp(NETWORK), allowedNetworkOrigins: NETWORK, capabilityLimit: ['db'] } : {}),
        });
        sites.set(r, site);
        return site;
      },
      actions: frameActions,
      type: 'page',
      port: 0,
      secret: SECRET,
      idleMs: 0,
      contentHosts: true,
      daemon: new TypeApi({ url: `http://127.0.0.1:${(daemon.address() as AddressInfo).port}`, token: 'type-token' }),
      log: () => undefined,
    });
    await server.listen();
    port = server.port;
    for (const [id, root] of [
      [LIMITED, limitedRoot],
      [FREE, freeRoot],
    ]) {
      const r = await http(port, { method: 'POST', path: '/__open-artifacts/open', headers: { Authorization: `Bearer ${SECRET}` }, body: { id, root, title: 'Kit page' } });
      assert.equal(r.status, 200, r.text);
      pages.set(id, new URL(r.json.url).pathname);
    }
  });

  after(async () => {
    server.close();
    await new Promise((r) => daemon.close(r));
    rmSync(tmp, { recursive: true, force: true });
  });

  const session = async (id: string): Promise<FrameSession> => {
    const r = await http(port, { path: `${pages.get(id)}api/frame/session`, headers: { Origin: `http://127.0.0.1:${port}` } });
    assert.equal(r.status, 200, r.text);
    return r.json;
  };
  const index = (id: string): Promise<Reply> =>
    http(port, { path: '/_f/v/', host: `${id}.frame.localhost:${port}`, headers: { 'Sec-Fetch-Dest': 'iframe', 'Sec-Fetch-Site': 'cross-site', Referer: `http://127.0.0.1:${port}/` } });

  it("grants no capability beyond the limit, whatever the marker declares; another page's are its own", async () => {
    const limited = await session(LIMITED);
    assert.ok(limited.grants.includes('db'));
    for (const cap of ['assets', 'room']) assert.equal(limited.grants.includes(cap), false, `${cap} is beyond the limit`);
    const free = await session(FREE);
    for (const cap of ['db', 'assets']) assert.ok(free.grants.includes(cap), cap);
  });

  it("its page answers with the template's policy; the other page with none", async () => {
    const limited = await index(LIMITED);
    assert.equal(limited.status, 200, limited.text);
    assert.equal(String(limited.headers['content-security-policy']), installedTypeCsp(NETWORK));
    const free = await index(FREE);
    assert.equal(free.status, 200);
    assert.equal(free.headers['content-security-policy'], undefined);
  });

  it('a marker changed later is cut to the limit too', async () => {
    const site = sites.get(limitedRoot)!;
    marker(limitedRoot, { db: {}, assets: {}, mcp: {} });
    site.capabilitiesChanged();
    const s = await session(LIMITED);
    assert.ok(s.grants.includes('db'));
    assert.equal(s.grants.includes('assets'), false);
    assert.equal(s.grants.includes('mcp'), false);
    // Declaring less is honoured: the limit is a ceiling, not a grant.
    marker(limitedRoot, {});
    site.capabilitiesChanged();
    assert.equal((await session(LIMITED)).grants.includes('db'), false);
  });
});
