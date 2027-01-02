import './helpers.ts';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { PWA_ICON_PATHS, PWA_MANIFEST_PATH, PWA_SW_CSP, PWA_SW_PATH } from '@openartifactsai/protocol';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';

describe('daemon PWA endpoints', () => {
  let daemon: Daemon;
  let origin: string;

  before(async () => {
    daemon = await startDaemon({ port: 0, quiet: true });
    const state = (await readDaemon())!;
    origin = state.url;
  });

  after(async () => {
    await daemon?.close();
  });

  test('serves /manifest.webmanifest for GET and HEAD and rejects POST', async () => {
    const res = await fetch(`${origin}${PWA_MANIFEST_PATH}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/manifest+json; charset=utf-8');
    assert.equal(res.headers.get('cache-control'), 'no-cache');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    const manifest = (await res.json()) as { name: string; display: string; start_url: string; scope: string; icons: Array<{ src: string; purpose?: string }> };
    assert.equal(manifest.name, 'Open Artifacts');
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.start_url, '/');
    assert.equal(manifest.scope, '/');
    assert.ok(manifest.icons.some((i) => i.src === PWA_ICON_PATHS.icon192));
    assert.ok(manifest.icons.some((i) => i.src === PWA_ICON_PATHS.icon512 && i.purpose === 'any'));
    assert.ok(manifest.icons.some((i) => i.src === PWA_ICON_PATHS.maskable512 && i.purpose === 'maskable'));

    const head = await fetch(`${origin}${PWA_MANIFEST_PATH}`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');

    const post = await fetch(`${origin}${PWA_MANIFEST_PATH}`, { method: 'POST', headers: { origin } });
    assert.equal(post.status, 405);
  });

  test('serves /sw.js with strict CSP, no-cache and root scope', async () => {
    const res = await fetch(`${origin}${PWA_SW_PATH}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.equal(res.headers.get('cache-control'), 'no-cache');
    assert.equal(res.headers.get('service-worker-allowed'), '/');
    assert.equal(res.headers.get('content-security-policy'), PWA_SW_CSP);
    const body = await res.text();
    assert.match(body, /open-artifacts-static-/);
    assert.match(body, /\/_open-artifacts/);
    // The page it answers with when the daemon is away speaks of this computer, not of a site or the network.
    assert.match(body, /<h1 id=\\"t\\">Open Artifacts isn’t running/);

    const head = await fetch(`${origin}${PWA_SW_PATH}`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');

    const post = await fetch(`${origin}${PWA_SW_PATH}`, { method: 'POST', headers: { origin } });
    assert.equal(post.status, 405);
  });
});
