// Pages left open in the Shell while the daemon restarts, on a real daemon (`open-artifacts daemon run`, from source, a
// temporary OPEN_ARTIFACTS_HOME on a free port) with the built types, in Chrome.
//
// Each page is served at an address with a name of its own. The same release of the daemon gives the same name again, so
// a page left open goes on where it was: what was changed while the daemon was down is saved once it is back, and an app
// that shows the artifact in a top-level view keeps it. Another release (here: a home whose key is gone) gives another
// name: the Shell opens the page there by itself; a page with changes that could not be saved stays as it is, says so,
// and offers Reload; an app is told that its view ended (`view_ended`), and can ask for another.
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
import { browserOff, copyFixture, removeTmp, repoRoot, skipFor, tmpDir, typePath } from './lib/target.mjs';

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
  /** Whether a file of the artifact holds `word`. */
  const kept = async (id, word) => {
    const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).some(e => (e.isDirectory() ? walk(path.join(dir, e.name)) : fs.readFileSync(path.join(dir, e.name), 'utf8').includes(word)));
    return walk((await api(`artifact?id=${id}`)).root);
  };
  /** Stops the daemon and starts it as another release would be: the names it gave are not made again. */
  const startAnother = async () => {
    fs.rmSync(path.join(ctx.home, 'home-key.json'));
    await startDaemon();
  };
  /** The board's page, where it shows, and a note put on it that says `text`. */
  const framedIn = page => async expression => (await page.evaluateAll(`parent === window ? undefined : (${expression})`).catch(() => [])).find(v => v !== undefined && v !== null);
  async function openBoard(title) {
    const { url } = await readDaemon(ctx.home);
    const { id } = await make('whiteboard', title);
    const page = await ctx.browser.load(`${url}/a/${id}`, { ready: "document.querySelector('iframe')", ignore: IGNORE });
    const framed = framedIn(page);
    assert.ok(await until(() => framed(`document.querySelector('[data-wb-drags="note"]') ? true : undefined`), 20000), 'the board did not show');
    const note = async (text, x, y) => {
      const [fx, fy, bx, by] = [
        ...(await page.evaluate("(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return [r.x, r.y]; })()")),
        ...(await framed(`(() => { const r = document.querySelector('[data-wb-drags="note"]').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`)),
      ];
      await page.click(fx + bx, fy + by);
      await page.click(x, y);
      await page.type(text);
      await page.press('Escape');
      assert.ok(await until(() => framed(`document.body.innerText.includes(${JSON.stringify(text)}) || undefined`), 5000), `${text}: the note is not on the board`);
    };
    return { id, page, framed, note };
  }
  /** An app's top-level view of an artifact, on a page of its own. */
  async function openView(id) {
    const opened = await ctx.host.view(`open-artifacts://artifact/${id}`);
    const view = { opened, ended: [], ready: 0, saved: [] };
    view.embedded = embedArtifact(
      { send: command => ctx.host.shellCommand(opened.view, command), onEvent: listener => ctx.host.on('shell', e => e.view === opened.view && listener(e.event)) },
      { url: opened.embedUrl, toolbar: true, onViewEnded: event => view.ended.push(event), onReady: () => view.ready++, onSaved: event => view.saved.push(event.state) },
    );
    view.page = await ctx.browser.load(opened.embedUrl, { ready: "document.querySelector('iframe')", ignore: IGNORE });
    await view.embedded.ready;
    return view;
  }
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

  it('every page stays where it is, in a tab and in an app’s view, which keeps its app', T, async () => {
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
    const shown = await make('whiteboard', 'Left open in an app');
    const view = await openView(shown.id);
    tabs.push({ type: 'whiteboard in a view', id: shown.id, page: view.page });
    for (const tab of tabs) {
      tab.was = await tab.page.evaluate(FRAME);
      assert.equal(tab.was, await addressOf(tab.id), `${tab.type}: the page is where the daemon says`);
      await tab.page.evaluateAll('window.__same = true');
    }

    await stopDaemon();
    await startDaemon();

    assert.ok(await until(() => view.ready === 2, 20000), 'the view did not greet its app again');
    await Promise.all(tabs.map(async ({ type, id, page, was }) => {
      assert.equal(await addressOf(id), was, `${type}: the daemon gives the page another address`);
      assert.equal(await page.evaluate(FRAME), was, `${type}: the page was moved`);
      assert.equal(await page.evaluate(`!!${NOTICE}`), false, `${type}: something is said although nothing was lost`);
      assert.deepEqual([...new Set(await page.evaluateAll('window.__same === true'))], [true], `${type}: something was loaded again`);
    }));

    // Both ways of the view's channel: what its page saves, and what the app says to it.
    view.saved.length = 0;
    const framed = framedIn(view.page);
    const [fx, fy] = await view.page.evaluate("(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return [r.x, r.y]; })()");
    const [bx, by] = await framed(`(() => { const r = document.querySelector('[data-wb-drags="note"]').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    await view.page.click(fx + bx, fy + by);
    await view.page.click(640, 400);
    await view.page.type('After it');
    await view.page.press('Escape');
    assert.ok(await until(() => kept(shown.id, 'After it'), 10000), 'what was drawn after the restart was not saved');
    assert.ok(await until(() => view.saved.at(-1) === 'saved', 10000), `the app heard ${JSON.stringify(view.saved)}`);
    view.embedded.setTheme({ scheme: 'dark' });
    assert.ok(await until(() => view.page.evaluate("document.documentElement.dataset.theme === 'dark' || document.documentElement.classList.contains('dark')"), 5000), 'the page does not hear its app');
    assert.deepEqual(view.ended, [], 'the app was told that its view ended');
    await Promise.all(tabs.map(({ page }) => page.close()));
  });

  it('what was changed while the daemon was down is saved once it is back', T, async () => {
    const { id, page, note } = await openBoard('Drawn while it was away');
    const was = await page.evaluate(FRAME);
    await note('Before it', 440, 400);
    assert.ok(await until(() => kept(id, 'Before it'), 10000), 'a note is saved');
    await stopDaemon();
    await note('While it was away', 640, 400);
    await startDaemon();
    assert.ok(await until(() => kept(id, 'While it was away'), 20000), 'the note was not saved');
    assert.ok(await kept(id, 'Before it'));
    assert.equal(await page.evaluate(FRAME), was, 'the page was moved');
    assert.equal(await page.evaluate(`!!${NOTICE}`), false, 'something is said although nothing was lost');
    await page.close();
  });

  it('a design system edited while the daemon was down for longer than its quick retries is saved without Retry (#231)', T, async () => {
    const { url } = await readDaemon(ctx.home);
    const { id } = await make('design-system', 'Edited while it was away');
    const { root } = await api(`artifact?id=${id}`);
    copyFixture('design-system', root);
    const page = await ctx.browser.load(`${url}/a/${id}`, { ready: "document.querySelector('iframe')", ignore: IGNORE });
    const framed = framedIn(page);
    const BOOK = `document.querySelector('[contenteditable=true][aria-label="README.md"]')`;
    const type = text => framed(`(() => {
      const editor = ${BOOK};
      editor.focus();
      const range = document.createRange();
      range.selectNodeContents(editor.querySelector('p')); range.collapse(false);
      const selection = getSelection();
      selection.removeAllRanges(); selection.addRange(range);
      return document.execCommand('insertText', false, ${JSON.stringify(text)});
    })()`);
    const bar = () => framed("[...document.querySelectorAll('[role=status]')].map(e => e.innerText).find(text => /sav/i.test(text)) ?? ''");
    assert.ok(await until(() => framed(`${BOOK} ? true : undefined`), 20000), 'the design system did not show');
    await type(' Before it.');
    assert.ok(await until(() => kept(id, 'Before it.'), 10000), 'an edit is saved');

    await stopDaemon();
    await type(' While it was away.');
    // The quick tries come within 7.2 s. The page used to stop after them for good.
    await sleep(8500);
    assert.match(await bar(), /^Not saved yet\. The server couldn’t be reached\./, 'the page does not say that its edits wait');
    await startDaemon();
    await type(' Once it was back.');
    assert.ok(await until(() => kept(id, 'While it was away.'), 8000), `not saved: ${await bar()}`);
    assert.ok(await until(() => kept(id, 'Once it was back.'), 5000), 'what was typed next was not saved');
    assert.ok(await until(async () => (await bar()) === '', 5000), 'the page still says that something waits');
    await page.close();
  });

  it('another release: a page with nothing unsaved opens at its new address by itself, and an app is told that its view ended', T, async () => {
    const tabs = [];
    const { url } = await readDaemon(ctx.home);
    const deck = await make('slides', 'Left open over an update');
    tabs.push({ type: 'slides', id: deck.id, page: await ctx.browser.load(`${url}/a/${deck.id}`, { ready: "document.querySelector('iframe')", ignore: IGNORE }) });
    const shown = await make('slides', 'Left open in an app over an update');
    const view = await openView(shown.id);
    tabs.push({ type: 'slides in a view', id: shown.id, page: view.page });
    for (const tab of tabs) {
      tab.was = await tab.page.evaluate(FRAME);
      await tab.page.evaluate('window.__same = true');
    }
    await stopDaemon();
    await startAnother();
    await Promise.all(tabs.map(async ({ type, id, page, was }) => {
      assert.ok(await until(async () => ![was, undefined, null].includes(await page.evaluate(FRAME)), 40000), `${type}: still at its old address`);
      assert.equal(await page.evaluate(FRAME), await addressOf(id), `${type}: not where the daemon says`);
      assert.equal(await page.evaluate(`!!${NOTICE}`), false, `${type}: something is said although nothing was lost`);
      assert.equal(await page.evaluate('window.__same === true'), true, `${type}: the Shell was loaded again, not only its page`);
    }));
    assert.ok(await until(() => view.ended.length, 10000), 'the app was not told that its view ended');
    assert.deepEqual(view.ended, [{ artifact: `open-artifacts://artifact/${shown.id}`, place: view.embedded.place, unsaved: false }]);
    const again = await ctx.host.view(`open-artifacts://artifact/${shown.id}`);
    assert.notEqual(again.view, view.opened.view);
    await Promise.all(tabs.map(({ page }) => page.close()));
  });

  it('another release, changes that could not be saved: the page stays and says so, and its Reload opens it again', T, async () => {
    const { id, page, framed, note } = await openBoard('Drawn before an update');
    const was = await page.evaluate(FRAME);
    await stopDaemon();
    await note('Only here', 640, 400);
    await startAnother();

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
