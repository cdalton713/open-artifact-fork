// End-to-end test of the handshake between an editor page and the Shell's capability broker, in Chrome: a real daemon (in
// this process, from source, in a temporary home) with a Sheets artifact made the way an agent makes one.
//
// Chrome runs with site isolation off, so the Shell and the editor's frame share one thread, as they do where the
// browser runs both in one process (the two are the same site, or it does not isolate sites). The page is stalled for longer than the editor waits for its first grant,
// after it has asked for its capabilities and before the Shell has read a request: the timers that fell due during the
// stall must not run ahead of the Shell's answer. A Shell that never answers still leaves the page on its own server.
//
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { browserOff, install, removeTmp, repoRoot, tmpDir, typePath } from './lib/target.mjs';

const T = { timeout: 90000 };
const TYPE = 'sheets';
/** Longer than the editor's wait for the first grant (`wantTimeoutMs` of `createShellProvider`, 1.5 s). */
const STALL_MS = 2500;
/** In the sheet page's own frame. */
const IN_SHEET = "location.hostname.endsWith('.type.localhost')";

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  if (!fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'shell', 'index.html'))) return 'the Shell is not built (npm run build)';
  return fs.existsSync(path.join(typePath(TYPE), 'scripts', 'editors', 'sheets', 'index.html')) ? false : `${TYPE} is not built (npm run build)`;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/**
 * Runs in the Shell before its own scripts, so this listener hears a page's requests first. `stall`: the first
 * `cap_want` keeps the thread busy before the Shell reads it. `silent`: the Shell reads none, as one that does not
 * broker capabilities.
 */
const shellScript = ({ stall = 0, silent = false }) => `if (window === window.top) {
  window.__wants = 0;
  addEventListener('message', event => {
    if (event.data?.openArtifacts !== 'cap_want') return;
    if (++window.__wants === 1 && ${stall}) { const end = performance.now() + ${stall}; while (performance.now() < end); }
    if (${silent}) event.stopImmediatePropagation();
  }, true);
}`;

describe('an editor finds the Shell (Sheets)', { skip: skip() }, () => {
  const ctx = {};

  before(async () => {
    const tmp = tmpDir('shell-broker');
    const workspace = path.join(tmp, 'workspace');
    fs.mkdirSync(workspace, { recursive: true });
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION']) delete process.env[name];
    Object.assign(process.env, {
      HOME: path.join(tmp, 'user-home'),
      OPEN_ARTIFACTS_HOME: path.join(tmp, 'home'),
      OPEN_ARTIFACTS_USER_TYPES: path.join(tmp, 'types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'),
      OPEN_ARTIFACTS_BROWSER: 'none',
    });
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({ port: await freePort(), idleMs: 0, quiet: true, browse: null, builtinTypesDir: path.dirname(typePath(TYPE)), harnessCli: async () => [] });
    const made = await ctx.daemon.tools.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/sheets', title: 'Budget', open: 'never' }, { harness: 'dsh', session: 'e2e-shell-broker', workspace });
    assert.equal(made.error, undefined, JSON.stringify(made.error));
    ctx.id = ctx.daemon.store.require(made.url).id;
    const { dir } = install(typePath(TYPE), TYPE);
    const rows = [['Item', 'Cost'], ['Rent', 1200]];
    await cli(dir, { OPEN_ARTIFACTS_USER: 'E2E' }).json(['update', ctx.daemon.store.require(ctx.id).root, JSON.stringify({ kind: 'applyEdits', base: 1, edits: [{ kind: 'writeCells', sheet: 'Sheet1', topLeft: 'A1', rows }] })]);
    ctx.browser = await launch({ width: 1280, height: 800, args: ['--disable-site-isolation-trials', '--disable-features=IsolateOrigins,site-per-process'] });
  });

  after(async () => {
    await ctx.browser?.close();
    await ctx.daemon?.close();
    removeTmp();
  });

  /** Opens the sheet in the Shell and waits for its cells. */
  async function openSheet(beforeLoad) {
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${ctx.id}`, {
      ready: `${IN_SHEET} && [...document.querySelectorAll('[role=gridcell]')].some(cell => cell.textContent === 'Rent')`,
      beforeLoad,
      settle: 500,
      ignore: [/favicon\.ico/],
    });
    const { targetInfos } = await page.cdp('Target.getTargets', {});
    assert.equal(targetInfos.filter(target => target.type === 'iframe' && target.url.includes('.type.localhost')).length, 0, 'the editor’s frame shares the Shell’s thread');
    return page;
  }

  /** The requests the editor's frame made to its own server: a page the Shell brokers makes none. */
  async function ownCalls(page) {
    const found = await page.evaluateAll(`${IN_SHEET} ? performance.getEntriesByType('resource').map(entry => new URL(entry.name).pathname).filter(p => p.includes('/_api/')) : undefined`);
    const calls = found.find(Array.isArray);
    assert.ok(calls, 'no sheet frame');
    return calls;
  }

  it('goes through a Shell whose thread was busy past the wait for the first grant', T, async () => {
    const page = await openSheet(shellScript({ stall: STALL_MS }));
    assert.ok(await page.evaluate('window.__wants') > 0, 'the page asked, and was stalled');
    assert.deepEqual(await ownCalls(page), [], 'the page fell back to its own server');
    await page.close();
  });

  it('uses its own server under a Shell that brokers nothing', T, async () => {
    const page = await openSheet(shellScript({ silent: true }));
    assert.ok(await page.evaluate('window.__wants') > 0, 'the page asked');
    assert.ok((await ownCalls(page)).some(path => path.endsWith('/_api/session')), 'the page reads its session itself');
    await page.close();
  });
});
