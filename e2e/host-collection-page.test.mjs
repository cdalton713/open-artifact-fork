// End-to-end test of a collection's page on the cloud host (`packages/host`, `/c/<id>`) in Chrome.
//
// The real Node host on a free port with three imported artifacts (a whiteboard, a doc and a deck). The owner signs in
// with the printed address and makes a collection of the three (the deck in a section of its own). Then, in Chrome:
//
// - Wide window: `/c/<id>` shows the rail (title, count, the three items in the rail's order, the first one current) and
//   the first item in the Shell, its page drawn on its own content origin. A click on the second item (the real mouse) is
//   a navigation to `/c/<id>/<item>`: the address bar stays on the collection, that item is current and its page draws.
//   The page is never framed, and `/a/<id>` still refuses to be.
// - Narrow window (390 wide): the rail is a bar with the title and "1 / 3" and previous / next; the list button opens the
//   drawer (the HTML `popover`), the open item has the focus, Escape closes it and gives the focus back to the button;
//   it opens again and a click outside closes it; "Next" goes to the next item.
// - With JavaScript off the rail is the same list of links.
//
// Screenshots go to `OA_E2E_SHOTS` when it is set: the wide window in light and dark, and the narrow one with the drawer open.
//
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 180000 };
const MAIN = path.join(repoRoot, 'packages', 'host', 'src', 'node', 'main.ts');
const SAMPLES = [
  path.join(repoRoot, 'test-artifacts', 'whiteboard', 'elements'),
  path.join(repoRoot, 'test-artifacts', 'docs', 'browser-qa'),
  path.join(repoRoot, 'test-artifacts', 'slides', 'browser-smoke'),
];
const IGNORE = [/favicon\.ico/];
const shots = screenshots();

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const built = ['dist/daemon/shell/index.html', 'dist/daemon/home/index.html', 'dist/server/editors/whiteboard/index.html', 'dist/server/editors/docs/index.html', 'dist/server/editors/slides/index.html', 'dist/server/support.js'];
  const missing = built.filter(f => !fs.existsSync(path.join(repoRoot, f)));
  return missing.length ? `the host's pages are not built (npm run build): no ${missing.join(', ')}` : false;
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

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** The middle of the element `selector` (an expression) finds; null when there is none. */
const centerOf = selector => `(() => { const e = ${selector}; if (!e) return null; const r = e.getBoundingClientRect(); return r.width && r.height ? [r.x + r.width / 2, r.y + r.height / 2] : null; })()`;

async function clickOn(page, selector, what = selector) {
  assert.ok(await page.waitFor(`!!${centerOf(selector)}`, 15000), `nothing to click: ${what}`);
  await page.click(...(await page.evaluate(centerOf(selector))));
}

/** The artifact's page on its content origin has drawn something. */
const FRAME_DRAWN = "location.hostname.endsWith('.content.localhost') && document.readyState === 'complete' && document.body?.childElementCount > 0";

/** What the wide rail lists: the item ids in order, and the current one. */
const RAIL = `(() => { const links = [...document.querySelectorAll('nav.oa-c-rail a.oa-c-item')]; return { ids: links.map(a => a.getAttribute('href').split('/').pop()), current: links.filter(a => a.getAttribute('aria-current') === 'page').map(a => a.getAttribute('href').split('/').pop()), shown: getComputedStyle(document.querySelector('nav.oa-c-rail')).display !== 'none' }; })()`;

describe('a collection page on the cloud host, in Chrome', { skip: skip() }, () => {
  const ctx = { ids: [] };

  before(async () => {
    const data = path.join(tmpDir('host-collection-page'), 'data');
    const port = await freePort();
    ctx.app = `http://localhost:${port}`;
    ctx.env = { ...process.env, OA_DATA_DIR: data, OA_PORT: String(port), OA_BIND: '127.0.0.1', OA_APP_ORIGIN: ctx.app, OA_CONTENT_ORIGIN: `http://{id}.content.localhost:${port}` };
    for (const name of ['OA_OWNER_KEY', 'OA_SIGNING_KEYS', 'OA_CONTENT_SAME_SITE', 'OA_GUESTS', 'OA_COLLECTIONS', 'OA_PUBLIC_ACCESS']) delete ctx.env[name];
    for (const sample of SAMPLES) {
      const imported = spawnSync(process.execPath, [MAIN, 'import', sample], { env: ctx.env, encoding: 'utf8', timeout: 60000 });
      assert.equal(imported.status, 0, `import failed: ${imported.stderr}`);
      const id = /as (art_[0-9a-z]+)/.exec(imported.stdout)?.[1];
      assert.ok(id, imported.stdout);
      ctx.ids.push(id);
    }
    ctx.log = '';
    ctx.host = spawn(process.execPath, [MAIN, 'serve'], { env: ctx.env, stdio: ['ignore', 'pipe', 'pipe'] });
    ctx.host.stdout.on('data', chunk => (ctx.log += chunk));
    ctx.host.stderr.on('data', chunk => (ctx.log += chunk));
    ctx.stopHost = () => ctx.host.exitCode === null && ctx.host.kill('SIGKILL');
    process.on('exit', ctx.stopHost);
    const signIn = () => /(http:\/\/\S+\/auth\/sign-in#key=\S+)/.exec(ctx.log)?.[1];
    await until(signIn, 30000);
    ctx.signIn = signIn();
    assert.ok(ctx.signIn, `the host printed no sign-in address:\n${ctx.log}`);
    ctx.wide = await launch({ width: 1280, height: 800 });
    ctx.narrow = await launch({ width: 390, height: 844 });
  });

  after(async () => {
    await ctx.wide?.close();
    await ctx.narrow?.close();
    if (ctx.host) {
      const exited = new Promise(resolve => (ctx.host.exitCode !== null ? resolve() : ctx.host.once('exit', resolve)));
      ctx.host.kill('SIGTERM');
      await Promise.race([exited, sleep(5000)]);
      ctx.stopHost();
      process.off('exit', ctx.stopHost);
    }
    removeTmp();
  });

  /** Signs the owner in in `browser` with the printed address; the home page's tab. */
  async function signIn(browser) {
    const page = await browser.load(ctx.signIn, { ready: "document.getElementById('key')?.value.length > 0", ignore: IGNORE });
    await clickOn(page, "document.querySelector('form[action=\"/auth/owner-key\"] button[type=submit]')", 'Sign in');
    assert.ok(await page.waitFor(`location.href === ${JSON.stringify(`${ctx.app}/`)}`, 20000), 'did not land on the home page');
    return page;
  }

  it('shows the rail beside the Shell, and moves between items by plain navigation', T, async () => {
    const home = await signIn(ctx.wide);
    const [board, doc, deck] = ctx.ids;
    // The collection, made with the site's own API from the signed-in page (the home page has no editor for it yet).
    const made = await home.evaluate(`fetch('/api/open-artifacts.site.collections.create', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Field guide', description: 'Three things to read.', sections: ['Talks'], items: [{ artifact: '${deck}', section: 'Talks' }, { artifact: '${board}' }, { artifact: '${doc}' }] }) }).then(r => r.json())`);
    ctx.collection = made.collection.id;
    assert.match(ctx.collection, /^col_/);
    ctx.order = [board, doc, deck];

    const page = await ctx.wide.load(`${ctx.app}/c/${ctx.collection}`, { ready: FRAME_DRAWN, ignore: IGNORE });
    const rail = await page.evaluate(RAIL);
    assert.deepEqual(rail, { ids: ctx.order, current: [board], shown: true });
    assert.equal(await page.evaluate("document.querySelector('.oa-c-title').textContent"), 'Field guide');
    assert.equal(await page.evaluate("document.querySelector('.oa-c-count').textContent"), '3 artifacts');
    assert.equal(await page.evaluate("getComputedStyle(document.querySelector('.oa-c-bar')).display"), 'none');
    // The Shell is the page itself (never framed): its root sits right of the rail, and its frame is the board's.
    assert.equal(await page.evaluate('window.top === window'), true);
    const layout = await page.evaluate("(() => { const rail = document.querySelector('nav.oa-c-rail').getBoundingClientRect(); const root = document.getElementById('root').getBoundingClientRect(); return { rail: Math.round(rail.right), root: Math.round(root.left), width: Math.round(root.width) }; })()");
    assert.ok(Math.abs(layout.rail - layout.root) <= 1, JSON.stringify(layout));
    assert.ok(layout.width > 900, JSON.stringify(layout));
    assert.ok(await page.waitFor("!!document.querySelector('header button[aria-label=\"Share\"]')", 20000), "the Shell's bar did not show");
    const origins = await page.evaluateAll('location.origin');
    assert.ok(origins.includes(`http://${board.replace('_', '-')}.content.localhost:${new URL(ctx.app).port}`), origins.join(', '));
    await shots(page, 'desktop-light.png');
    await page.colorScheme('dark');
    await sleep(300);
    await shots(page, 'desktop-dark.png');
    await page.colorScheme('light');

    // The doc, with the real mouse: a navigation to its address in the collection.
    await clickOn(page, `document.querySelector('nav.oa-c-rail a[href$="/${doc}"]')`, 'the doc in the rail');
    assert.ok(await page.waitFor(`location.pathname === '/c/${ctx.collection}/${doc}'`, 15000), await page.evaluate('location.href'));
    assert.ok(await page.waitFor(`(${RAIL}).current[0] === '${doc}'`, 15000));
    assert.ok(await page.waitFor(`!!document.querySelector('header button[aria-label="Share"]')`, 20000));
    let framed;
    assert.ok(await until(async () => (framed = await page.evaluateAll('location.origin')).some(o => o.startsWith(`http://${doc.replace('_', '-')}.content.localhost`)), 30000), `the doc's page is not framed: ${framed}`);
    assert.ok(await until(async () => (await page.evaluateAll(FRAME_DRAWN)).includes(true), 30000), "the doc's page did not draw");
    await shots(page, 'desktop-doc.png');

    // The deck: the last in the rail (its section after the items with none).
    await clickOn(page, `document.querySelector('nav.oa-c-rail a[href$="/${deck}"]')`, 'the deck in the rail');
    assert.ok(await page.waitFor(`location.pathname === '/c/${ctx.collection}/${deck}'`, 15000));
    assert.ok(await page.waitFor(`(${RAIL}).current[0] === '${deck}'`, 15000));
    assert.ok(await until(async () => (await page.evaluateAll(FRAME_DRAWN)).includes(true), 30000), "the deck's page did not draw");
    assert.deepEqual(page.problems, []);

    // /a/<id> still may not be framed by anyone, this site included.
    const direct = await fetch(`${ctx.app}/a/${board}`, { redirect: 'manual' });
    assert.equal(direct.headers.get('x-frame-options'), 'DENY');
    const collectionAnswer = await fetch(`${ctx.app}/c/${ctx.collection}`, { redirect: 'manual' });
    assert.equal(collectionAnswer.status, 303, 'someone not signed in is sent to sign in');
    await page.close();
    await home.close();
  });

  it('on a narrow screen, the rail is a drawer opened from a bar, closed by Escape or a click outside', T, async () => {
    assert.ok(ctx.collection, 'the first case made the collection');
    const home = await signIn(ctx.narrow);
    const [board, doc] = ctx.order;
    const page = await ctx.narrow.load(`${ctx.app}/c/${ctx.collection}`, { ready: FRAME_DRAWN, ignore: IGNORE });
    assert.equal((await page.evaluate(RAIL)).shown, false, 'no wide rail');
    assert.equal(await page.evaluate("getComputedStyle(document.querySelector('.oa-c-bar')).display"), 'flex');
    assert.equal(await page.evaluate("document.querySelector('.oa-c-pos').textContent"), '1 / 3');
    assert.equal(await page.evaluate("document.querySelector('.oa-c-bar-title').textContent"), 'Field guide');
    const below = await page.evaluate("Math.round(document.getElementById('root').getBoundingClientRect().top) === Math.round(document.querySelector('.oa-c-bar').getBoundingClientRect().bottom)");
    assert.equal(below, true, "the Shell starts below the bar");
    await shots(page, 'mobile-closed.png');

    const OPEN = "document.getElementById('oa-c-drawer').matches(':popover-open')";
    await clickOn(page, "document.querySelector('.oa-c-open')", 'the list button');
    assert.ok(await page.waitFor(OPEN, 5000), 'the drawer did not open');
    assert.ok(await page.waitFor(`document.activeElement?.getAttribute('href') === '/c/${ctx.collection}/${board}'`, 5000), `the focus is not on the open item: ${await page.evaluate('document.activeElement?.outerHTML.slice(0, 120)')}`);
    await sleep(200);
    await shots(page, 'mobile-drawer.png');
    await page.press('Escape');
    assert.ok(await page.waitFor(`!(${OPEN})`, 5000), 'Escape did not close the drawer');
    assert.equal(await page.evaluate("document.activeElement?.classList.contains('oa-c-open')"), true, 'the focus went back to the list button');

    await clickOn(page, "document.querySelector('.oa-c-open')", 'the list button');
    assert.ok(await page.waitFor(OPEN, 5000));
    await page.click(370, 600);
    assert.ok(await page.waitFor(`!(${OPEN})`, 5000), 'a click outside did not close the drawer');

    await clickOn(page, "document.querySelector('.oa-c-step[rel=next]')", 'Next');
    assert.ok(await page.waitFor(`location.pathname === '/c/${ctx.collection}/${doc}'`, 15000));
    assert.ok(await page.waitFor("document.querySelector('.oa-c-pos')?.textContent === '2 / 3'", 15000));
    assert.deepEqual(page.problems, []);
    await page.close();
    await home.close();
  });

  it('lists the same links with JavaScript off', T, async () => {
    const home = await signIn(ctx.wide);
    const page = await ctx.wide.load('about:blank');
    await page.cdp('Emulation.setScriptExecutionDisabled', { value: true });
    await page.cdp('Page.navigate', { url: `${ctx.app}/c/${ctx.collection}` });
    await sleep(1500);
    await page.cdp('Emulation.setScriptExecutionDisabled', { value: false });
    // Read with scripts back on (the page's own did not run: the Shell never booted).
    const rail = await page.evaluate(RAIL);
    assert.deepEqual(rail.ids, ctx.order);
    assert.equal(await page.evaluate("document.getElementById('root').childElementCount"), 0, 'the Shell did not run');
    await page.close();
    await home.close();
  });
});
