// What a page saves through its database, in Chrome: a real daemon (in this process, from source, in a temporary
// home) and one page open in two views. One view saves with `set(data, { merge: true })`, through
// `window.openArtifacts.use('db')` and through the module `/_/openartifacts:db`; the other hears it from its listener,
// the file on disk holds the merged document, and the agent reads it with ArtifactData. Data JSON cannot carry is
// refused in the page. The same page opened by itself, outside the Shell, shows with no capability at all.
//
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, useBrowserPool } from './lib/browser.mjs';
useBrowserPool();
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 60000 };
/** In the page's own frame. */
const IN_PAGE = "location.hostname.endsWith('.frame.localhost')";

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  return fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'shell', 'index.html')) ? false : 'the Shell is not built (npm run build)';
}

/** A TCP port nobody listens on now. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** Shows the settings document as it changes, and keeps every state it heard in `heard`. */
const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Settings</title></head>
<body><h1>Settings</h1><pre id="now">waiting</pre>
<script type="module">
  import imported from '/_/openartifacts:db';
  window.heard = [];
  const db = await window.openArtifacts.use('db');
  window.ready = db ? 'with a database' : 'without a database';
  if (db) {
    window.settings = db.doc('settings/main');
    window.importedSettings = imported.doc('settings/main');
    window.settings.onSnapshot((snap) => {
      window.heard.push(snap.exists ? snap.data() : null);
      document.getElementById('now').textContent = JSON.stringify(snap.exists ? snap.data() : null);
    });
  }
</script></body></html>
`;

describe('what a page saves in its database', { skip: skip() }, () => {
  const ctx = {};
  const tool = async (name, args) => {
    const out = await ctx.daemon.tools.call(name, args, ctx.caller);
    assert.equal(out.error, undefined, JSON.stringify(out.error));
    return out;
  };
  /** The page's own frame in `view` answers `expression`, or undefined. */
  const inPage = async (view, expression) => (await view.evaluateAll(`${IN_PAGE} ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined);
  const onDisk = () => JSON.parse(fs.readFileSync(path.join(ctx.root, 'db', 'settings', 'main.json'), 'utf8'));
  /** Waits until `view` shows exactly `data`. */
  const shows = async (view, data) => {
    const text = JSON.stringify(JSON.stringify(data));
    assert.ok(await view.waitFor(`${IN_PAGE} && document.getElementById('now')?.textContent === ${text}`, 10000), `shows ${await inPage(view, "document.getElementById('now')?.textContent")}, not ${text}`);
  };

  before(async () => {
    const tmp = tmpDir('page-capabilities');
    const workspace = path.join(tmp, 'workspace');
    fs.mkdirSync(workspace, { recursive: true });
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION']) delete process.env[name];
    Object.assign(process.env, {
      OPEN_ARTIFACTS_HOME: path.join(tmp, 'home'),
      OPEN_ARTIFACTS_USER_TYPES: path.join(tmp, 'types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'),
    });
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({ port: await freePort(), idleMs: 0, quiet: true, browse: null });
    ctx.caller = { harness: 'dsh', session: 'e2e-page-capabilities', workspace };
    const made = await tool('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title: 'Settings', capabilities: { db: true }, open: 'never' });
    ctx.url = made.url;
    ctx.root = made.root;
    await tool('Artifact', { action: 'publish', url: made.url, files: { 'index.html': PAGE } });
    ctx.address = `${ctx.daemon.origin}/a/${ctx.daemon.store.require(made.url).id}`;
    ctx.browser = await launch({ width: 900, height: 600 });
    const open = () => ctx.browser.load(ctx.address, { ready: `${IN_PAGE} && window.ready === 'with a database' && window.heard.length > 0`, ignore: [/favicon\.ico/] });
    ctx.writer = await open();
    ctx.other = await open();
  });

  after(async () => {
    await ctx.browser?.close();
    await ctx.daemon?.close();
    removeTmp();
  });

  it('set with merge: true makes the document, then keeps what the data does not name; the other view hears it', T, async () => {
    await shows(ctx.other, null);
    await inPage(ctx.writer, "settings.set({ theme: 'dark', size: { w: 1, h: 2 } }, { merge: true }).then(() => true)");
    await shows(ctx.other, { theme: 'dark', size: { w: 1, h: 2 } });
    await inPage(ctx.writer, "importedSettings.set({ size: { h: 3 }, font: 'serif', theme: { __delete__: true } }, { merge: true }).then(() => true)");
    const merged = { size: { w: 1, h: 3 }, font: 'serif' };
    await shows(ctx.other, merged);
    await shows(ctx.writer, merged);
    assert.deepEqual(onDisk(), merged);
    const read = await tool('ArtifactData', { action: 'get', url: ctx.url, collection: 'settings', id: 'main' });
    assert.ok(JSON.stringify(read).includes('serif'), JSON.stringify(read));
  });

  it('set without it, or with anything but true, still replaces the document', T, async () => {
    await inPage(ctx.writer, "settings.set({ size: 1 }, { merge: 'yes' }).then(() => true)");
    await shows(ctx.other, { size: 1 });
    await inPage(ctx.writer, 'settings.set({ only: true }).then(() => true)');
    await shows(ctx.other, { only: true });
    assert.deepEqual(onDisk(), { only: true });
  });

  it('refuses data a document cannot hold, and writes nothing', T, async () => {
    const refusals = await inPage(ctx.writer, `Promise.all([
      settings.set({ seen: new Map([['a', 1]]) }),
      settings.set({ picture: new Blob(['x']) }, { merge: true }),
      settings.update({ bytes: new Uint8Array(4) }),
    ].map((saving) => saving.then(() => 'saved', (error) => error.code)))`);
    assert.deepEqual(refusals, ['invalid_argument', 'invalid_argument', 'invalid_argument']);
    assert.deepEqual(onDisk(), { only: true });
    assert.deepEqual(await inPage(ctx.other, 'heard.at(-1)'), { only: true });
  });

  it('opened by itself, outside the Shell, the page shows and gets no database', T, async () => {
    const address = await inPage(ctx.writer, 'location.href');
    const alone = await ctx.browser.load(address, { ready: `window === top && window.ready === 'without a database'`, ignore: [/favicon\.ico/] });
    assert.deepEqual(alone.problems, []);
    assert.equal(await alone.evaluate("document.querySelector('h1').textContent"), 'Settings');
    assert.deepEqual(onDisk(), { only: true });
  });
});
