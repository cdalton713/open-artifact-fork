// One `page` artifact with comments, open in the Shell in Chrome, for suites about commenting on a page: a real daemon
// (in this process, from source, in a temporary home), the page as the agent publishes it, and a person's mouse and keys
// on it in the page's own pixels.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { launch } from './browser.mjs';
import { tmpDir } from './target.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));
/** In the page's own frame, and in the frame that draws its comments. */
export const IN_PAGE = "location.hostname.endsWith('.frame.localhost') && !document.getElementById('comments-ui')";
const IN_SHELL = "!!document.getElementById('comments-ui')";
const OUTER_ENV = ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION'];

const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

/** Everything matching a selector in a document, inside open shadow roots too, as an expression. */
export const deep = sel => `((sel) => { const out = []; const walk = r => { for (const el of r.querySelectorAll('*')) { if (el.matches(sel)) out.push(el); if (el.shadowRoot) walk(el.shadowRoot); } }; walk(document); return out; })(${JSON.stringify(sel)})`;

export async function openCommentedPage(name, { capabilities = { comments: true }, html = '<!doctype html><title>Page</title><p>…</p>' } = {}) {
  const tmp = tmpDir(name);
  const workspace = path.join(tmp, 'workspace');
  fs.mkdirSync(workspace, { recursive: true });
  for (const variable of OUTER_ENV) delete process.env[variable];
  Object.assign(process.env, {
    OPEN_ARTIFACTS_HOME: path.join(tmp, 'home'),
    OPEN_ARTIFACTS_USER_TYPES: path.join(tmp, 'types'),
    OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'),
  });
  const { startDaemon } = await import('../../packages/daemon/src/daemon.ts');
  const daemon = await startDaemon({ port: await freePort(), idleMs: 0, quiet: true, browse: null });
  const caller = { harness: 'dsh', session: `e2e-${name}`, workspace };
  const call = async (tool, args) => {
    const out = await daemon.tools.call(tool, args, caller);
    assert.equal(out.error, undefined, JSON.stringify(out.error));
    return out;
  };
  const made = await call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title: 'Test page', capabilities, open: 'never' });
  await call('Artifact', { action: 'publish', url: made.url, files: { 'index.html': html } });
  const { id } = daemon.store.require(made.url);
  const browser = await launch({ width: 1100, height: 760 });
  const page = await browser.load(`${daemon.origin}/a/${id}`, { ready: `${IN_PAGE} && document.readyState === 'complete'`, ignore: [/favicon\.ico/] });

  const inFrame = async (where, expression) => (await page.evaluateAll(`(${where}) ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined);
  const inPage = expression => inFrame(IN_PAGE, expression);
  const inShell = expression => inFrame(IN_SHELL, expression);
  const until = async (fn, ms = 8000) => {
    const end = Date.now() + ms;
    for (;;) {
      const value = await fn();
      if (value || Date.now() > end) return value;
      await sleep(80);
    }
  };

  const composer = `${deep('textarea')}.find(t => !t.closest('[data-comment-marks-line]'))`;
  const threads = () => {
    const file = path.join(made.root, 'comments.json');
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).threads : [];
  };
  /** Where the page's viewport is on the tab. */
  const onTab = async ([x, y]) => {
    const frames = (await page.evaluateAll(`(() => { const f = document.querySelector('iframe'); if (!f || (${IN_PAGE})) return undefined; const r = f.getBoundingClientRect(); return [r.x + f.clientLeft, r.y + f.clientTop]; })()`)).filter(Boolean);
    return frames.reduce(([a, b], f) => [a + f[0], b + f[1]], [x, y]);
  };
  const mouse = async (type, at, buttons, modifiers = 0) => {
    const [x, y] = await onTab(at);
    await page.cdp('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1, modifiers });
    await sleep(20);
  };
  const commenting = "document.querySelector('[data-comments-button] button')?.getAttribute('aria-pressed') === 'true'";

  const rig = {
    page, browser, url: made.url, root: made.root, call, inPage, inShell, until, threads, onTab, mouse, composer, sleep,
    /** The agent writes the page anew; resolves once the new one is shown. */
    async write(next) {
      const mark = `v${Date.now()}`;
      await call('Artifact', { action: 'publish', url: made.url, files: { 'index.html': next.replace('</title>', `</title><meta name="version" content="${mark}">`) } });
      assert.ok(await until(() => inPage(`document.querySelector('meta[name=version]')?.content === '${mark}' && document.readyState === 'complete'`), 15000), 'the new version did not show');
      await sleep(400);
    },
    async setComments(on) {
      if ((await page.evaluate(commenting)) !== on) await page.evaluate("document.querySelector('[data-comments-button] button').click(); 1");
      assert.ok(await page.waitFor(on ? commenting : `!(${commenting})`, 6000), `comment mode did not turn ${on ? 'on' : 'off'}`);
      if (on) assert.ok(await until(() => inPage("getComputedStyle(document.documentElement).cursor.includes('svg')")), 'the page is not in comment mode');
    },
    commenting: () => page.evaluate(commenting),
    boxOf: sel => inPage(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`),
    async click(at) {
      await mouse('mouseMoved', at, 0);
      await mouse('mousePressed', at, 1);
      await mouse('mouseReleased', at, 0);
    },
    /** Press at `from` and move to `to`, the button still down. */
    async dragTo(from, to, modifiers = 0) {
      await mouse('mouseMoved', from, 0, modifiers);
      await mouse('mousePressed', from, 1, modifiers);
      for (let n = 1; n <= 6; n++) await mouse('mouseMoved', [from[0] + (to[0] - from[0]) * n / 6, from[1] + (to[1] - from[1]) * n / 6], 1, modifiers);
    },
    hasComposer: () => inShell(`!!${composer}`),
    /** Writes in the composer that is open and posts it; the thread as stored. */
    async post(text) {
      assert.ok(await until(() => inShell(`!!${composer} && ${composer} === ${composer}.getRootNode().activeElement`)), `no composer to write "${text}" in`);
      await page.type(text);
      await page.press('Enter');
      const thread = await until(() => threads().find(t => t.messages.some(m => m.text === text)));
      assert.ok(thread, `"${text}" was not posted`);
      assert.ok(await until(() => inShell(`${deep('[data-comment-card]')}.some(c => c.textContent.includes('#${thread.n}'))`)), `the card does not say #${thread.n}`);
      return thread;
    },
    async closeCard() {
      const close = `${deep('[data-comment-card] button')}.find(b => b.getAttribute('aria-label') === 'Close')`;
      await inShell(`${close}?.click(), 1`);
      assert.ok(await until(() => inShell(`!${close}`)), 'the card stayed open');
    },
    /** The numbers on the pins drawn over the page now. */
    pins: () => inShell(`${deep('[data-comment-pin]')}.filter(p => p.checkVisibility()).map(p => p.textContent.replace(/\\D+/g, '')).filter(Boolean).sort()`),
    async close() {
      await page.close();
      await browser.close();
      await daemon.close();
    },
  };
  assert.ok(await page.waitFor("!!document.querySelector('[data-comments-button] button')", 10000), 'the Shell offers no comments');
  return rig;
}
