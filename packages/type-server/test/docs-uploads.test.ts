/**
 * Files added to a doc from its page: what their bytes say decides whether they are taken and how they are served, so
 * someone with a link to edit can't put a page or a script on the server's address.
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ArtifactStore } from '../src/store.ts';
import { createTypeServer, type TypeServer } from '../src/index.ts';
import { birth } from '../src/docs/calls.ts';
import { GUEST_STORE_MAX } from '../src/docs/uploads.ts';
import { docDirOf } from '../src/docs/store.ts';

const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1]);
const clip = readFileSync(new URL('../../../e2e/fixtures/docs/clip.mp4', import.meta.url));
const SCRIPT = '<!doctype html><script>fetch("/")</script>';

describe('files added to a doc', () => {
  const dir = mkdtempSync(join(tmpdir(), 'open-artifacts-docs-uploads-'));
  const root = join(dir, 'Plan');
  const secret = 'uploads-secret';
  let server: TypeServer;
  let page = '';
  let editor = '';

  before(async () => {
    const assets = join(dir, 'assets');
    mkdirSync(join(assets, 'editors', 'docs'), { recursive: true });
    writeFileSync(join(assets, 'editors', 'docs', 'index.html'), '<!doctype html><title>Docs</title>');
    writeFileSync(join(assets, 'support.js'), '');
    assert.equal(birth(docDirOf(root), { name: 'Plan', doc: { markdown: '# Plan\n' } }, { id: 'owner', name: 'Owner' }).status, 200);
    server = createTypeServer({ assetsDir: assets, secret, idleMs: 0, viewerName: 'Ada', downloadsDir: join(dir, 'downloads'), lanAddresses: () => [], isLocal: req => req.headers['x-test-guest'] === undefined });
    await server.listen();
    const opened = await server.open({ root, type: 'docs', title: 'Plan' });
    page = opened.url;
    const shared = await fetch(new URL('/__open-artifacts/share', page), { method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ id: opened.id, lan: true }) });
    const { links } = (await shared.json()) as { links: { editor: { url: string } } };
    const joined = await fetch(links.editor.url, { method: 'POST', redirect: 'manual', headers: { 'x-test-guest': '1', 'content-type': 'application/x-www-form-urlencoded' }, body: 'name=Eve' });
    editor = joined.headers.get('set-cookie')!.split(';')[0]!;
  });
  after(async () => {
    await server.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  const add = (body: Uint8Array | string, type: string, name: string, as: 'owner' | 'editor' = 'editor') =>
    fetch(new URL(`_api/assets?name=${name}`, page), { method: 'POST', headers: { 'content-type': type, ...(as === 'editor' ? { 'x-test-guest': '1', cookie: editor } : {}) }, body: typeof body === 'string' ? body : new Uint8Array(body) });
  const stored = () => {
    try {
      return readdirSync(join(root, '_blobs'));
    } catch {
      return [];
    }
  };

  it('refuses pages, scripts and SVG, whatever they are called', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    for (const [body, type, name] of [
      [SCRIPT, 'text/html', 'page.html'],
      [SCRIPT, 'image/png', 'page.png'],
      [svg, 'image/svg+xml', 'drawing.svg'],
      ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="40" height="20"/></svg>', 'image/svg+xml', 'static.svg'],
      [svg, 'image/jpeg', 'drawing.jpg'],
      ['alert(1)', 'text/javascript', 'run.js'],
      ['%PDF-1.7', 'application/pdf', 'paper.pdf'],
    ] as const)
      for (const as of ['editor', 'owner'] as const) {
        const answer = await add(body, type, name, as);
        assert.equal(answer.status, 415, `${name} as ${type} from the ${as}`);
      }
    assert.deepEqual(stored(), []);
  });

  it('stores a picture or a video under what it is, not what it is called', async () => {
    for (const [body, type] of [[png, 'image/png'], [clip, 'video/mp4']] as const) {
      const answer = await add(body, 'text/html', 'page.html');
      assert.equal(answer.status, 200);
      const made = (await answer.json()) as { url: string; contentType: string };
      assert.equal(made.contentType, type);
      const served = await fetch(new URL(made.url, page));
      assert.equal(served.headers.get('content-type'), type);
      assert.equal(served.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(served.headers.get('content-security-policy'), 'sandbox');
      assert.equal(served.headers.get('content-disposition'), null);
      await served.arrayBuffer();
    }
  });

  it('serves a page or an SVG an earlier upload or the agent stored so that it can’t run', async () => {
    const store = new ArtifactStore(root);
    for (const [body, type] of [[SCRIPT, 'text/html'], ['<svg xmlns="http://www.w3.org/2000/svg"/>', 'image/svg+xml'], ['a,b\n1,2\n', 'text/csv']] as const) {
      const { id } = await store.putBlob(Buffer.from(body), type);
      const served = await fetch(new URL(`/_blob/${id}`, page));
      assert.equal(served.status, 200);
      assert.equal(served.headers.get('content-security-policy'), 'sandbox', type);
      assert.equal(served.headers.get('content-disposition'), 'attachment', type);
      assert.equal(await served.text(), body, 'a chart still reads its data');
    }
  });

  it('takes no more from a guest once the doc holds its most, and still from its owner', async () => {
    const full = join(root, '_blobs', `${'f'.repeat(32)}.mp4`);
    writeFileSync(full, '');
    truncateSync(full, GUEST_STORE_MAX);
    const refused = await add(Uint8Array.from([...png, 1]), 'image/png', 'a.png');
    assert.equal(refused.status, 413);
    assert.match(((await refused.json()) as { message?: string; error?: string }).message ?? '', /no room/);
    assert.equal((await add(Uint8Array.from([...png, 2]), 'image/png', 'b.png', 'owner')).status, 200);
    rmSync(full);
  });
});
