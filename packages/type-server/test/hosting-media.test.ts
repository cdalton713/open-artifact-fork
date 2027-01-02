/**
 * Hosted mode on a site that makes media in the viewer's browser (`hosting.media`): an editor's Shell reads the uploads
 * a request names (`_api/media/input`), stores what it made through `_api/assets`, and keeps the provenance
 * (`_api/media/keep`), which anyone who opens the artifact reads (`_api/media/provenance`). Only an owner or an editor
 * reads inputs or keeps records; the site's server says what was made (`by: editor`, `maker: source`), not the browser.
 * Without `hosting.media` none of it is served. Nothing here calls a vendor or sees a key.
 */

import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Viewer } from '@openartifactsai/runtime/capabilities';
import { createTypeServer, type TypeServer, type TypeServerHosting } from '../src/index.ts';

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

function call(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: Buffer | string): Promise<Answer> {
  return new Promise((resolvePromise, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolvePromise({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

/** A 1×1 PNG. */
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

describe('hosted mode: media made in the browser, kept on the site', () => {
  let dir: string;
  const servers: Array<{ server: TypeServer; front: Server }> = [];
  const ports: Record<'on' | 'off', number> = { on: 0, off: 0 };
  const host = 'art-w.content.test';
  const viewers: Record<string, Viewer> = {
    'v1.owner': { id: 'user:ada', name: 'Ada', role: 'owner' },
    'v1.editor': { id: 'user:eve', name: 'Eve', role: 'editor' },
    'v1.commenter': { id: 'user:cam', name: 'Cam', role: 'commenter' },
    'v1.viewer': { id: 'user:vic', name: 'Vic', role: 'viewer' },
  };
  const roots: Record<'on' | 'off', string> = { on: '', off: '' };

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-hosting-media-'));
    const assets = join(dir, 'assets');
    await mkdir(join(assets, 'editors', 'whiteboard'), { recursive: true });
    await writeFile(join(assets, 'editors', 'whiteboard', 'index.html'), '<!doctype html><title>whiteboard editor</title>');
    await mkdir(join(assets, 'shell'), { recursive: true });
    await writeFile(join(assets, 'shell', 'index.html'), '<!doctype html><title>frame shell</title><script>window.boot=/*__OPEN_ARTIFACTS_BOOT__*/null;</script>');
    await writeFile(join(assets, 'support.js'), '');
    for (const mode of ['on', 'off'] as const) {
      const root = (roots[mode] = join(dir, mode, 'art_w'));
      const hosting: TypeServerHosting = {
        hostAllowed: (name) => name === host || name === 'app.test',
        async resolve(token) {
          const viewer = viewers[token];
          return viewer ? { id: 'art_w', root, title: 'Board', viewer } : null;
        },
        artifactOfHost: (name) => (name === host ? 'art_w' : null),
        pageBase: () => `https://${host}/`,
        shellUrl: () => 'https://app.test/a/art_w',
        ownerName: () => 'Ada',
        ...(mode === 'on' ? { media: true } : {}),
      };
      const server = createTypeServer({ assetsDir: assets, secret: 's', idleMs: 0, downloadsDir: join(dir, mode, 'downloads'), lanAddresses: () => [], hosting });
      await server.listen(0);
      const front = createServer((req, res) => server.handle(req, res));
      await new Promise<void>((done) => front.listen(0, '127.0.0.1', done));
      const address = front.address();
      ports[mode] = typeof address === 'object' && address ? address.port : 0;
      await server.open({ id: 'art_w', root, type: 'whiteboard', title: 'Board' });
      servers.push({ server, front });
    }
  });

  after(async () => {
    for (const { server, front } of servers) {
      front.closeAllConnections();
      await new Promise<void>((done) => front.close(() => done()));
      await server.stop();
    }
    await rm(dir, { recursive: true, force: true });
  });

  const board = (mode: 'on' | 'off', token: string, method: string, path: string, headers: Record<string, string> = {}, body?: Buffer | string): Promise<Answer> =>
    call(ports[mode], method, `/whiteboard/${token}/${path}`, { host, ...(method === 'GET' ? {} : { origin: `https://${host}` }), ...headers }, body);
  const json = (answer: Answer): Record<string, any> => JSON.parse(answer.body.toString('utf8')) as Record<string, any>;
  const upload = async (mode: 'on' | 'off'): Promise<string> => {
    const stored = await board(mode, 'v1.editor', 'POST', '_api/assets?name=image-1.png', { 'content-type': 'image/png' }, PNG);
    assert.equal(stored.status, 200, stored.body.toString());
    return json(stored).url as string;
  };
  const record = { kind: 'image', source: 'OpenAI', name: 'openai', model: 'gpt-image-1', request: { prompt: 'A lighthouse at dusk' }, by: 'agent', maker: 'app' };

  it('an editor reads an upload a request names; others may not; a ref that is none is not found', async () => {
    const ref = await upload('on');
    const read = await board('on', 'v1.editor', 'GET', `_api/media/input?ref=${encodeURIComponent(ref)}`);
    assert.equal(read.status, 200);
    assert.deepEqual(read.body, PNG);
    assert.equal(read.headers['content-type'], 'image/png');
    assert.equal(read.headers['cache-control'], 'no-store');
    for (const token of ['v1.commenter', 'v1.viewer']) {
      const refused = await board('on', token, 'GET', `_api/media/input?ref=${encodeURIComponent(ref)}`);
      assert.equal(refused.status, 403, token);
      assert.equal(json(refused).message, 'Only people who can edit this artifact can make media for it here.');
    }
    assert.equal((await board('on', 'v1.owner', 'GET', `_api/media/input?ref=/_blob/${'0'.repeat(32)}`)).status, 404);
    assert.equal((await board('on', 'v1.owner', 'GET', '_api/media/input?ref=../../etc/passwd')).status, 404);
  });

  it('an editor keeps the provenance of what it stored, as the site says it was made; anyone reads it back', async () => {
    const ref = await upload('on');
    const keep = (token: string, at: string, headers: Record<string, string> = {}) =>
      board('on', token, 'POST', '_api/media/keep', { 'content-type': 'application/json', ...headers }, JSON.stringify({ records: [{ ref: at, record }] }));
    assert.equal((await keep('v1.viewer', ref)).status, 403);
    assert.equal((await keep('v1.commenter', ref)).status, 403);
    assert.equal((await keep('v1.editor', `/_blob/${'f'.repeat(32)}`)).status, 400, 'not one of its uploads');
    assert.equal((await keep('v1.editor', ref, { origin: 'https://elsewhere.test' })).status, 403, 'from another site');
    const kept = await keep('v1.editor', ref);
    assert.equal(kept.status, 200, kept.body.toString());
    const read = json(await board('on', 'v1.viewer', 'GET', `_api/media/provenance?ref=${encodeURIComponent(ref)}`));
    assert.deepEqual([read.provenance?.kind, read.provenance?.source, read.provenance?.by, read.provenance?.maker, read.provenance?.request?.prompt], ['image', 'OpenAI', 'editor', 'source', 'A lighthouse at dusk']);
    const file = JSON.parse(await readFile(join(roots.on, '_blobs', 'media-provenance.json'), 'utf8')) as { files: Record<string, unknown> };
    assert.ok(file.files[ref]);
  });

  it('without hosting.media none of it is served', async () => {
    const ref = await upload('off');
    assert.notEqual((await board('off', 'v1.editor', 'GET', `_api/media/input?ref=${encodeURIComponent(ref)}`)).status, 200);
    const kept = await board('off', 'v1.editor', 'POST', '_api/media/keep', { 'content-type': 'application/json' }, JSON.stringify({ records: [{ ref, record }] }));
    assert.notEqual(kept.status, 200);
  });
});
