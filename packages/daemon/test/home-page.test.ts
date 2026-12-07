/**
 * The home page: `/` is the library page (the one at `LIBRARY_PATH`), a plain list when that is not built; the old
 * home page's address sends the browser to `/`; the rest of the home build is served as before.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { DaemonState } from '@openartifactsai/protocol';
import { readDaemon } from '../src/client.ts';
import { LIBRARY_PATH, startDaemon, type Daemon } from '../src/daemon.ts';

const LIBRARY = '<!doctype html><title>library</title>';
let daemon: Daemon;
let state: DaemonState;
let homeDir: string;

before(async () => {
  homeDir = tempDir('open-artifacts-home-ui-');
  mkdirSync(join(homeDir, 'library'));
  mkdirSync(join(homeDir, 'assets'));
  writeFileSync(join(homeDir, 'library', 'index.html'), LIBRARY);
  // The old home page's own file, still in the build for a cloud host: never what `/` serves.
  writeFileSync(join(homeDir, 'index.html'), '<!doctype html><title>old home</title>');
  writeFileSync(join(homeDir, 'assets', 'library-x.js'), 'export {};');
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir });
  state = (await readDaemon())!;
});

after(() => daemon.close());

test('/ and /index.html are the library page, as at LIBRARY_PATH', async () => {
  for (const path of ['/', '/index.html', LIBRARY_PATH]) {
    const res = await fetch(`${state.url}${path}`);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('content-type') ?? '', /^text\/html/, path);
    assert.equal(await res.text(), LIBRARY, path);
  }
  // Never kept: the next load after an update is the new page.
  assert.equal((await fetch(`${state.url}/`)).headers.get('cache-control'), 'no-store');
});

test("the old home page's address redirects to / with its query", async () => {
  for (const [path, to] of [
    ['/_open-artifacts/home/', '/'],
    ['/_open-artifacts/home/index.html', '/'],
    ['/_open-artifacts/home/?embed=1', '/?embed=1'],
    ['/_open-artifacts/home/index.html?a=1&b=2', '/?a=1&b=2'],
  ] as const) {
    const res = await fetch(`${state.url}${path}`, { redirect: 'manual' });
    assert.equal(res.status, 302, path);
    assert.equal(res.headers.get('location'), to, path);
    await res.body?.cancel();
  }
});

test('the rest of the home build is served as before', async () => {
  const asset = await fetch(`${state.url}/_open-artifacts/home/assets/library-x.js`);
  assert.equal(asset.status, 200);
  assert.equal(await asset.text(), 'export {};');
  assert.equal((await fetch(`${state.url}/_open-artifacts/home/library/index.html`)).status, 200);
  assert.equal((await fetch(`${state.url}/_open-artifacts/home/missing.js`)).status, 404);
});

test('without a built library page, / is the plain list', async () => {
  rmSync(join(homeDir, 'library'), { recursive: true });
  try {
    const res = await fetch(`${state.url}/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /<h1>Open Artifacts<\/h1>/);
    assert.doesNotMatch(html, /old home/);
  } finally {
    mkdirSync(join(homeDir, 'library'));
    writeFileSync(join(homeDir, 'library', 'index.html'), LIBRARY);
  }
});
