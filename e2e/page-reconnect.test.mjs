// Pages left open in the Shell while the daemon restarts, on a real daemon (`open-artifacts daemon run`, from source, a
// temporary OPEN_ARTIFACTS_HOME on a free port) with the built types, in Chrome.
//
// Each page is served at an address with a token of its own, which ends with the server that gave it. Before, a tab or a
// view in an app left open over a restart kept its old address: it looked as always, and nothing in it loaded or was
// saved until somebody reloaded it. Now the Shell asks for the page's address again and opens it there by itself. A page
// with changes that could not be saved stays as it is, says so, and offers Reload. An app that shows the artifact in a
// top-level view is told that its view ended (`view_ended`), and can ask for another.
//
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createHarness, readDaemon } from '@openartifactsai/harness-kit';
import { embedArtifact } from '@openartifactsai/harness-kit/embed';
import { findChrome, launch } from './lib/browser.mjs';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, skipFor, tmpDir, typePath } from './lib/target.mjs';

const T = { timeout: 120000 };
const CLI = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
/** Types with a store of their own each, and `page`, which the daemon serves itself. */
const TYPES = ['docs', 'sheets', 'whiteboard', 'slides', 'design-system', 'page'];
const sleep = ms => new Promise(r => setTimeout(r, ms));

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const missing = TYPES.filter(type => type !== 'page').map(type => skipFor(type)).find(Boolean);
  if (missing) return missing;
  return fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'shell', 'index.html')) ? false : 'the Shell is not built (npm run build)';
}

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

const NOTICE = "document.querySelector('[data-page-ended]')";
/** The frame's address, without what is added to it. */
const FRAME = "document.querySelector('iframe')?.src.split('?')[0].split('#')[0]";
/** The old page's calls fail while the daemon is down, and are refused after: those requests fail, as they should. */
const IGNORE = [/Failed to fetch|net::ERR_|ERR_CONNECTION_REFUSED|\/_api\/|\/api\/|status of 40[134]|EventSource|\/favicon\.ico$/];

describe('pages open in the Shell while the daemon restarts', { skip: skip() }, () => {
  const ctx = {};
  const api = async (route, body) => {
    const { url, token } = await readDaemon(ctx.home);
    const res = await fetch(`${url}/api/open-artifacts.${route}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const answer = await res.json();
    assert.ok(res.ok, `${route}: ${JSON.stringify(answer)}`);
    return answer;
  };
  const make = (type, title) => api('artifacts.create', { type, title, blank: true });
  /** Where the Shell would frame the page if it was opened now. */
  const addressOf = async id => (await api(`artifacts.boot?id=${id}`)).page.split('?')[0].split('#')[0];

  async function startDaemon() {
    ctx.daemonOut = '';
    const daemon = (ctx.daemon = spawn(process.execPath, [CLI, 'daemon', 'run', '--port', String(ctx.port)], { env: ctx.env, cwd: ctx.workspace, stdio: ['ignore', 'pipe', 'pipe'] }));
    daemon.stdout.on('data', chunk => (ctx.daemonOut += chunk));
    daemon.stderr.on('data', chunk => (ctx.daemonOut += chunk));
    ctx.exited = new Promise(resolve => daemon.once('exit', resolve));
    assert.ok(await until(async () => (await readDaemon(ctx.home))?.pid === daemon.pid, 30000), `the daemon did not start:\n${ctx.daemonOut}`);
  }

  async function stopDaemon() {
    if (ctx.daemon?.exitCode === null) {
      ctx.daemon.kill('SIGTERM');
      await Promise.race([ctx.exited, sleep(10000)]);
    }
    if (ctx.daemon?.exitCode === null) ctx.daemon.kill('SIGKILL');
  }

  before(async () => {
    const root = tmpDir('page-reconnect');
    ctx.home = path.join(root, 'home');
    ctx.workspace = path.join(root, 'work');
    const builtin = path.join(root, 'builtin');
    const user = path.join(root, 'user');
    for (const dir of [builtin, ctx.workspace, user]) fs.mkdirSync(dir, { recursive: true });
    for (const type of TYPES) fs.cpSync(typePath(type), path.join(builtin, type), { recursive: true });
    ctx.env = {
      ...process.env,
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_USER_TYPES: user,
      OPEN_ARTIFACTS_BUILTIN_TYPES: builtin,
      OPEN_ARTIFACTS_BROWSER: 'none',
      OPEN_ARTIFACTS_IDLE_MS: '0',
    };
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_DAEMON_BIN']) delete ctx.env[name];
    ctx.port = await freePort();
    ctx.kill = () => ctx.daemon?.exitCode === null && ctx.daemon.kill('SIGKILL');
    process.on('exit', ctx.kill);
    await startDaemon();
    ctx.browser = await launch({ width: 1280, height: 800 });
  });

  after(async () => {
    ctx.host?.close();
    await ctx.browser?.close();
    await stopDaemon();
    if (ctx.kill) process.off('exit', ctx.kill);
    removeTmp();
  });

  it('nothing unsaved: every page opens at its new address by itself, in a tab and in an app’s view', T, async () => {
    const { url } = await readDaemon(ctx.home);
    const host = (ctx.host = await createHarness({
      harness: 'reconnect-e2e', agentName: 'Reconnecter', home: ctx.home, autoStart: false, reconnect: { minMs: 100, maxMs: 300 },
      caps: { tools: 'native', library: 'own', open: { embed: 'view', origins: ['http://127.0.0.1:1'] } }, open: () => true,
    }));
    await host.ready();

    const tabs = await Promise.all(TYPES.map(async type => {
      const { id } = await make(type, `Left open: ${type}`);
      return { type, id, page: await ctx.browser.load(`${url}/a/${id}`, { ready: "document.querySelector('iframe')", ignore: IGNORE }) };
    }));
    // The view of an app, whose ticket is used once: a reload of the whole Shell would lose its host for good.
    const shown = await make('slides', 'Left open in an app');
    const opened = await host.view(`open-artifacts://artifact/${shown.id}`);
    const ended = [];
    const embedded = embedArtifact(
      { send: command => host.shellCommand(opened.view, command), onEvent: listener => host.on('shell', e => e.view === opened.view && listener(e.event)) },
      { url: opened.embedUrl, toolbar: true, onViewEnded: event => ended.push(event) },
    );
    tabs.push({ type: 'slides in a view', id: shown.id, page: await ctx.browser.load(opened.embedUrl, { ready: "document.querySelector('iframe')", ignore: IGNORE }) });
    await embedded.ready;

    for (const tab of tabs) {
      tab.was = await tab.page.evaluate(FRAME);
      assert.equal(tab.was, await addressOf(tab.id), `${tab.type}: the page is where the daemon says`);
      await tab.page.evaluate('window.__same = true');
    }

    await stopDaemon();
    await startDaemon();

    await Promise.all(tabs.map(async ({ type, id, page, was }) => {
      assert.ok(await until(async () => ![was, undefined, null].includes(await page.evaluate(FRAME)), 40000), `${type}: still at its old address`);
      assert.equal(await page.evaluate(FRAME), await addressOf(id), `${type}: not where the daemon says`);
      assert.equal(await page.evaluate(`!!${NOTICE}`), false, `${type}: something is said although nothing was lost`);
      assert.equal(await page.evaluate('window.__same === true'), true, `${type}: the Shell was loaded again, not only its page`);
    }));

    assert.ok(await until(() => ended.length, 10000), 'the app was not told that its view ended');
    assert.deepEqual(ended, [{ artifact: `open-artifacts://artifact/${shown.id}`, place: embedded.place, unsaved: false }]);
    const again = await host.view(`open-artifacts://artifact/${shown.id}`);
    assert.notEqual(again.view, opened.view);
    await Promise.all(tabs.map(({ page }) => page.close()));
  });

  it('changes that could not be saved: the page stays and says so, and its Reload opens it again', T, async () => {
    const { url } = await readDaemon(ctx.home);
    const { id } = await make('whiteboard', 'Drawn while it was away');
    const page = await ctx.browser.load(`${url}/a/${id}`, { ready: "document.querySelector('iframe')", ignore: IGNORE });
    const framed = async expression => (await page.evaluateAll(`parent === window ? undefined : (${expression})`).catch(() => [])).find(v => v !== undefined && v !== null);
    assert.ok(await until(() => framed(`document.querySelector('[data-wb-drags="note"]') ? true : undefined`), 20000), 'the board did not show');
    const was = await page.evaluate(FRAME);

    await stopDaemon();
    const [fx, fy, bx, by] = [
      ...(await page.evaluate("(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return [r.x, r.y]; })()")),
      ...(await framed(`(() => { const r = document.querySelector('[data-wb-drags="note"]').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`)),
    ];
    await page.click(fx + bx, fy + by);
    await page.click(640, 400);
    await page.type('Only here');
    await page.press('Escape');
    assert.ok(await until(() => framed("document.body.innerText.includes('Only here') || undefined"), 5000), 'the note is not on the board');
    await startDaemon();

    assert.ok(await page.waitFor(`${NOTICE}?.dataset.pageEnded === 'moved'`, 40000), 'the page does not say that it moved');
    assert.match(await page.evaluate(`${NOTICE}.innerText`), /changes that were not saved/);
    assert.equal(await page.evaluate(FRAME), was, 'the page was taken away with what was in it');
    assert.ok(await framed("document.body.innerText.includes('Only here') || undefined"), 'the note is gone from the board');

    const [x, y] = await page.evaluate("(() => { const r = document.querySelector('[data-page-ended-reload]').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()");
    // The line has just moved the frame down: until the browser draws that, a press there still goes to the board.
    const onButton = async () => {
      await page.hover(x, y);
      return page.evaluate("document.querySelector('[data-page-ended-reload]').matches(':hover')");
    };
    assert.ok(await until(onButton, 5000), 'the pointer does not reach Reload');
    await page.click(x, y);
    assert.ok(await until(async () => ![was, undefined, null].includes(await page.evaluate(FRAME)), 20000), 'Reload did not open the page again');
    assert.equal(await page.evaluate(FRAME), await addressOf(id));
    assert.equal(await page.evaluate(`!!${NOTICE}`), false);
    await page.close();
  });
});
