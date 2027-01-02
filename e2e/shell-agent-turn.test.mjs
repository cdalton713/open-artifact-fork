// An empty Design canvas while its owner session runs a turn, on a real daemon (`open-artifacts daemon run`, from
// source, a temporary OPEN_ARTIFACTS_HOME on a free port) with the built Design type, in the Shell, in Chrome.
//
// 2026-11-30 (#70): the Shell's top bar said "<Agent> is working…" from the start of the turn, while the empty canvas
// kept asking the person to add an artboard or ask their agent until the agent's first write: pages heard the agent
// was busy only for a few seconds after it changed a file.
//
//  (a) The owner session runs a turn that works on the canvas: the empty canvas says the agent is working, as the
//      top bar does, before anything is written.
//  (b) The turn ends: the canvas asks for an artboard again.
//
// Then every artifact the owner session had made showed the agent at work for the whole of any turn it ran, about
// them or not (a Data dashboard locked its hand editing meanwhile).
//
//  (e) A turn about something else leaves the canvas and the top bar as they were; the canvas shows the agent at work
//      from the moment the turn reads it.
//
// Asks that overlapped a read each left a polling loop of their own behind; then every Page read the agent's activity
// every ten seconds from the moment it opened, whether it ever asked or not.
//
//  (c) A Page that does not ask makes no reads; once it asks, it hears that the agent is working, and that it stopped
//      once the turn ends.
//  (d) Eight asks at once leave one read every ten seconds.
//
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createHarness } from '@openartifactsai/harness-kit';
import { findChrome, launch } from './lib/browser.mjs';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, skipFor, tmpDir, typePath } from './lib/target.mjs';

const T = { timeout: 120000 };
const CLI = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const AGENT = 'Turner';
const IDLE_PROMPT = 'Press B and drag to add an artboard';
const WORKING = `${AGENT} is working`;

/** A Page that keeps what the frame tells it of the agent, and can ask. */
const ACTIVITY_PAGE = `<!doctype html><title>Activity page</title><p>activity</p><script>
window.heard = [];
addEventListener('message', (e) => { if (e.data && e.data.__frame_agent_activity === true) heard.push(e.data.working); });
window.askMany = (n) => { for (let i = 0; i < n; i++) parent.postMessage({ __frame_agent_activity_ask: true }, '*'); };
</script>`;

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const missing = skipFor('design');
  if (missing) return missing;
  const built = ['dist/daemon/shell/index.html', 'dist/daemon/frame-host/client/shell.html'];
  return built.every(f => fs.existsSync(path.join(repoRoot, f))) ? false : 'the Shell or the frame host is not built (npm run build)';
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

/** `expression` in the framed artifact page (the frame where it is not undefined). */
const framed = async (page, expression) => (await page.evaluateAll(expression).catch(() => [])).find(v => v !== undefined && v !== null);

/**
 * The empty canvas's line: `idle`, `working`, or `none` while it shows neither. Only the Design page's frame answers:
 * the Shell's top bar says "<Agent> is working…" too.
 */
const canvasLine = page =>
  framed(page, `(() => { if (!location.pathname.startsWith('/design/')) return undefined; const t = document.body?.innerText ?? ''; return t.includes(${JSON.stringify(IDLE_PROMPT)}) ? 'idle' : t.includes(${JSON.stringify(WORKING)}) ? 'working' : 'none'; })()`);

/** What the Shell's top bar says of the agent. */
/** What the Page has heard of the agent, oldest first. */
const heard = page => framed(page, 'window.heard ? [...window.heard] : undefined');

/** How many activity reads the inner shell (the frame with the stage) has made. */
const activityReads = page =>
  framed(page, `document.getElementById('stage') ? performance.getEntriesByType('resource').filter(e => new URL(e.name).pathname.endsWith('/api/frame/activity')).length : undefined`);

const topBarWorking = page => page.evaluate(`(document.querySelector('header')?.innerText ?? '').includes(${JSON.stringify(WORKING)})`);

describe('an empty Design canvas while the owner session runs a turn', { skip: skip() }, () => {
  const ctx = {};
  const caller = () => ({ session: 'turn-1', workspace: ctx.workspace });
  const call = async args => {
    const result = await ctx.host.call('Artifact', args, caller());
    assert.equal(result.error, undefined, `${args.action}: ${JSON.stringify(result.error)}`);
    return result;
  };

  before(async () => {
    const root = tmpDir('shell-agent-turn');
    ctx.home = path.join(root, 'home');
    ctx.workspace = path.join(root, 'work');
    const builtin = path.join(root, 'builtin');
    const user = path.join(root, 'user');
    for (const dir of [builtin, ctx.workspace, user]) fs.mkdirSync(dir, { recursive: true });
    for (const type of ['design', 'page']) fs.cpSync(typePath(type), path.join(builtin, type), { recursive: true });
    const env = {
      ...process.env,
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_USER_TYPES: user,
      OPEN_ARTIFACTS_BUILTIN_TYPES: builtin,
      OPEN_ARTIFACTS_BROWSER: 'none',
      OPEN_ARTIFACTS_IDLE_MS: '0',
    };
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_DAEMON_BIN']) delete env[name];
    const port = await freePort();
    assert.notEqual(port, 4800);
    ctx.daemonOut = '';
    ctx.daemon = spawn(process.execPath, [CLI, 'daemon', 'run', '--port', String(port)], { env, cwd: ctx.workspace, stdio: ['ignore', 'pipe', 'pipe'] });
    ctx.daemon.stdout.on('data', chunk => (ctx.daemonOut += chunk));
    ctx.daemon.stderr.on('data', chunk => (ctx.daemonOut += chunk));
    ctx.exited = new Promise(resolve => ctx.daemon.once('exit', resolve));
    ctx.kill = () => ctx.daemon.exitCode === null && ctx.daemon.kill('SIGKILL');
    process.on('exit', ctx.kill);
    assert.ok(await until(() => fs.existsSync(path.join(ctx.home, 'daemon.json')), 30000), `the daemon did not start:\n${ctx.daemonOut}`);
    ctx.host = await createHarness({ harness: 'turn-e2e', agentName: AGENT, home: ctx.home, autoStart: false, caps: { tools: 'native', library: 'own' }, wake: () => 'queued' });
    await ctx.host.ready();
    await ctx.host.attach({ ...caller(), title: 'Turn chat', status: 'idle' });
    ctx.browser = await launch({ width: 1280, height: 800 });
  });

  after(async () => {
    await ctx.browser?.close();
    ctx.host?.close();
    if (ctx.daemon?.exitCode === null) {
      ctx.daemon.kill('SIGTERM');
      await Promise.race([ctx.exited, sleep(10000)]);
    }
    ctx.kill?.();
    if (ctx.kill) process.off('exit', ctx.kill);
    removeTmp();
  });

  it('(e) a turn about something else leaves the canvas be, (a) one that reads it shows the agent at work, (b) and the canvas asks for an artboard once it ends', T, async () => {
    const made = await call({ action: 'publish', type_url: 'open-artifacts://type/design', title: 'Turn canvas', open: 'never' });
    const opened = await call({ action: 'open', url: made.url });
    const page = await ctx.browser.load(opened.view_url, { ready: "document.querySelector('iframe')" });
    try {
      // The scaffold the server wrote counts as a change for a few seconds: wait it out.
      assert.ok(await until(async () => (await canvasLine(page)) === 'idle', 30000), `the empty canvas did not ask for an artboard: ${await canvasLine(page)}`);

      await ctx.host.status(caller(), 'running');
      // One full agent-status poll (3 s) and the Shell's refresh: the canvas would have heard by then.
      await sleep(3500);
      assert.equal(await canvasLine(page), 'idle', 'a turn that has not touched the canvas');
      assert.equal(await topBarWorking(page), false, 'the top bar says the agent is working on a turn about something else');

      await call({ action: 'read', url: made.url });
      assert.ok(await until(() => topBarWorking(page), 10000), 'the top bar did not say the agent is working');
      assert.ok(await until(async () => (await canvasLine(page)) === 'working', 10000), `the canvas still says ${await canvasLine(page)} while the session runs`);
      assert.deepEqual(fs.readdirSync(path.join(made.root, 'project')).filter(f => f.endsWith('.dc.html')), [], 'nothing written by the agent');

      await ctx.host.status(caller(), 'idle');
      assert.ok(await until(async () => (await canvasLine(page)) === 'idle', 15000), `the canvas still says ${await canvasLine(page)} after the turn`);
      assert.equal(await topBarWorking(page), false);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(c) a Page reads the agent status only once it asks, (d) and eight asks at once leave one loop', T, async () => {
    await ctx.host.status(caller(), 'running');
    const made = await call({ action: 'publish', type_url: 'open-artifacts://type/page', title: 'Activity page', open: 'never' });
    await call({ action: 'publish', url: made.url, files: { 'index.html': ACTIVITY_PAGE } });
    const opened = await call({ action: 'open', url: made.url });
    const page = await ctx.browser.load(opened.view_url, { ready: "document.querySelector('iframe')" });
    try {
      assert.ok(await until(async () => (await activityReads(page)) !== undefined && (await heard(page)) !== undefined, 15000), 'the page did not load');
      await sleep(1500);
      assert.equal(await activityReads(page), 0, 'a page that did not ask read the agent status');
      assert.deepEqual(await heard(page), []);

      assert.equal(await framed(page, 'window.askMany ? (askMany(8), true) : undefined'), true);
      assert.ok(await until(async () => (await heard(page))?.at(-1) === true, 15000), `the page heard ${JSON.stringify(await heard(page))} after it asked`);
      await sleep(1000);
      const afterAsk = await activityReads(page);
      // Detailed 10 s cadence and overlap deduplication are verified deterministically in frame-activity.test.ts;
      // here we confirm the single loop delivers the next idle transition with at most one scheduled read.
      await ctx.host.status(caller(), 'idle');
      assert.ok(await until(async () => (await heard(page))?.at(-1) === false, 15000), `the page heard ${JSON.stringify(await heard(page))} after the turn`);
      const delta = (await activityReads(page)) - afterAsk;
      assert.ok(delta >= 1 && delta <= 2, `${delta} activity reads to observe idle`);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
      await ctx.host.status(caller(), 'idle');
    }
  });
});
