// Where the owner's export goes, on a real daemon (`open-artifacts daemon run`, from source, a temporary
// OPEN_ARTIFACTS_HOME and HOME on a free port) with the built Slides type, in Chrome: the Shell's Export tab, the same
// row, twice.
//
// 0.19.1 saved every export in the Downloads folder of the computer that runs the daemon. Right for the person at that
// computer; from a browser on another device (the daemon on a server, reached through a forwarded port) the browser
// showed no download and the file sat on a disk the person could not open (#79).
//
//  (a) A browser on the daemon's own system: the image lands in that computer's Downloads folder, and the browser
//      downloads nothing.
//  (b) A browser that says it runs on another system (so it cannot be on that computer): the same row gives the
//      browser's own download, and nothing more lands in the computer's folder.
//  (c) The daemon told `OPEN_ARTIFACTS_DOWNLOADS=browser`: the browser downloads on the daemon's own system too (for
//      the same system on both ends of a tunnel, where nothing tells the two apart).
//
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createHarness } from '@openartifactsai/harness-kit';
import { findChrome, launch } from './lib/browser.mjs';
import { filesIn, kindOf, nextDownload, noDownload } from './lib/downloads.mjs';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, skipFor, tmpDir, typePath } from './lib/target.mjs';

const T = { timeout: 120000 };
const CLI = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** A browser on a system the daemon's computer is not: Windows, or a Mac when the daemon runs on Windows. */
const ELSEWHERE = process.platform === 'win32'
  ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
  : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const missing = skipFor('slides');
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

/** `expression` in the framed artifact page (the frame where it is not undefined). */
const framed = async (page, expression) => (await page.evaluateAll(expression).catch(() => [])).find(v => v !== undefined && v !== null);

/** A daemon of its own, a session attached to it, and a deck with one slide. */
async function start(name, extraEnv = {}) {
  const ctx = {};
  const root = tmpDir(`shell-away-${name}`);
  ctx.home = path.join(root, 'oa-home');
  ctx.workspace = path.join(root, 'work');
  // The computer's Downloads folder is under HOME: a folder of this run's, never the person's own.
  const userHome = path.join(root, 'user-home');
  ctx.folder = path.join(userHome, 'Downloads');
  const builtin = path.join(root, 'builtin');
  const user = path.join(root, 'user');
  for (const dir of [builtin, ctx.workspace, user, ctx.folder]) fs.mkdirSync(dir, { recursive: true });
  fs.cpSync(typePath('slides'), path.join(builtin, 'slides'), { recursive: true });
  const env = {
    ...process.env,
    HOME: userHome,
    USERPROFILE: userHome,
    OPEN_ARTIFACTS_HOME: ctx.home,
    OPEN_ARTIFACTS_USER_TYPES: user,
    OPEN_ARTIFACTS_BUILTIN_TYPES: builtin,
    OPEN_ARTIFACTS_BROWSER: 'none',
    OPEN_ARTIFACTS_IDLE_MS: '0',
    // A computer with a screen, on a CI machine without one too: (a) and (c) are the person at the computer.
    DISPLAY: process.env.DISPLAY || ':0',
    ...extraEnv,
  };
  for (const key of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_DAEMON_BIN']) delete env[key];
  if (!('OPEN_ARTIFACTS_DOWNLOADS' in extraEnv)) delete env.OPEN_ARTIFACTS_DOWNLOADS;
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
  ctx.host = await createHarness({ harness: 'away-e2e', agentName: 'Exporter', home: ctx.home, autoStart: false, caps: { tools: 'native', library: 'own' }, wake: () => 'queued' });
  await ctx.host.ready();
  const caller = { session: 'away-1', workspace: ctx.workspace };
  await ctx.host.attach({ ...caller, title: 'Export chat', status: 'idle' });
  const call = async args => {
    const result = await ctx.host.call('Artifact', args, caller);
    assert.equal(result.error, undefined, `${args.action}: ${JSON.stringify(result.error)}`);
    return result;
  };
  const made = await call({ action: 'publish', type_url: 'open-artifacts://type/slides', title: 'Away deck', open: 'never' });
  ctx.viewUrl = (await call({ action: 'open', url: made.url })).view_url;
  const deckFile = path.join(made.root, 'project', 'deck.json');
  assert.ok(await until(() => fs.existsSync(deckFile), 15000), 'the server scaffolds the deck');
  const deck = JSON.parse(fs.readFileSync(deckFile, 'utf8'));
  await call({ action: 'publish', url: made.url, files: { 'project/slides/s1.html': '<section class="slide"><h1>Quarter in review</h1><p>Body</p></section>\n', 'project/deck.json': JSON.stringify({ ...deck, order: ['s1'] }, null, 2) } });
  ctx.stop = async () => {
    ctx.host?.close();
    if (ctx.daemon.exitCode === null) {
      ctx.daemon.kill('SIGTERM');
      await Promise.race([ctx.exited, sleep(10000)]);
    }
    ctx.kill();
    process.off('exit', ctx.kill);
  };
  return ctx;
}

/** Opens the deck's Shell and starts "Current slide as image" from its Export tab. */
async function exportImage(browser, viewUrl, userAgent) {
  const page = await browser.load(viewUrl, { ready: "document.querySelector('iframe')", ...(userAgent ? { userAgent } : {}) });
  assert.ok(await until(() => framed(page, `document.querySelector('[data-open-artifacts-mode="edit"] h1') ? true : undefined`), 20000), 'the slide did not show');
  await page.evaluate(`document.querySelector('header button[aria-label="Share"]').click()`);
  const exportTab = `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Export')`;
  assert.ok(await page.waitFor(exportTab, 4000), await page.evaluate('document.body.innerText'));
  await page.evaluate(exportTab + '.click()');
  const row = `[...document.querySelectorAll('[data-export-row]')].find(el => el.dataset.exportRow.includes('Current slide as image'))`;
  assert.ok(await page.waitFor(row, 8000), await page.evaluate('document.body.innerText'));
  await page.evaluate(row + '.click()');
  return page;
}

describe("where the owner's export goes: the computer's folder, or the browser away from it", { skip: skip() }, () => {
  const ctx = {};

  before(async () => {
    ctx.plain = await start('plain');
    ctx.browser = await launch({ width: 1280, height: 800 });
    ctx.dl = tmpDir('shell-away-browser-downloads');
    await ctx.browser.downloadsTo(ctx.dl);
    ctx.seen = filesIn(ctx.dl);
  });

  after(async () => {
    await ctx.browser?.close();
    await ctx.plain?.stop();
    await ctx.told?.stop();
    removeTmp();
  });

  it("(a) at the computer: the image is saved in its Downloads folder, and the browser downloads nothing", T, async () => {
    const page = await exportImage(ctx.browser, ctx.plain.viewUrl);
    try {
      const png = () => fs.readdirSync(ctx.plain.folder).find(name => name.endsWith('.png'));
      assert.ok(await until(png, 30000), `no file in the computer's folder; the page said: ${await page.evaluate('document.body.innerText')}`);
      assert.equal(kindOf(fs.readFileSync(path.join(ctx.plain.folder, png()))), 'png');
      assert.equal(await noDownload(ctx.dl, ctx.seen, 2500), true, 'the browser downloaded a file too');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  // 2026-11-30 (#79): from a Windows browser the file landed on the Linux server, and the browser showed no download.
  it('(b) from a browser on another system: the browser downloads the image, and the folder gets nothing', T, async () => {
    const before = fs.readdirSync(ctx.plain.folder).length;
    const page = await exportImage(ctx.browser, ctx.plain.viewUrl, ELSEWHERE);
    try {
      const file = await nextDownload(ctx.dl, ctx.seen, 30000);
      assert.ok(file, `the browser downloaded nothing; the page said: ${await page.evaluate('document.body.innerText')}`);
      assert.ok(file.name.endsWith('.png'), file.name);
      assert.equal(kindOf(file.bytes), 'png');
      await sleep(1500);
      assert.equal(fs.readdirSync(ctx.plain.folder).length, before, "a file landed in the computer's folder too");
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(c) OPEN_ARTIFACTS_DOWNLOADS=browser: the browser downloads on the same system too', T, async () => {
    ctx.told = await start('told', { OPEN_ARTIFACTS_DOWNLOADS: 'browser' });
    const page = await exportImage(ctx.browser, ctx.told.viewUrl);
    try {
      const file = await nextDownload(ctx.dl, ctx.seen, 30000);
      assert.ok(file, `the browser downloaded nothing; the page said: ${await page.evaluate('document.body.innerText')}`);
      assert.equal(kindOf(file.bytes), 'png');
      await sleep(1500);
      assert.deepEqual(fs.readdirSync(ctx.told.folder), [], "a file landed in the computer's folder");
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });
});
