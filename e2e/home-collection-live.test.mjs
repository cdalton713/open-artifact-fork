// A collection shared live from the home page, in Chrome: a real daemon (in this process, from source, in a temporary
// home) with a fake Link host added as a site (`packages/daemon/test/fake-host.ts`: live artifacts, the site's own
// collections, links that work only for people signed in, people by email address only); the built-in site is off and
// nothing reaches a real one.
//
//  (a) The confirmation: the artifacts published live there now (the site's copy becomes the original) and the one
//      already live there, general access ("Anyone signed in with the link") and the link's role; shared, the site has
//      the collection with that access and role.
//  (b) The shared card: Live, its link, general access and the link's role changed from here, a person added by email
//      address (a domain refused before anything is asked) and removed.
//  (c) Stop sharing says its artifacts stay live; stopped, the site's collection is in the trash and they are live.
//  (d) The confirmation in Chinese.
//  (e) The collection page at 800 and 420 pixels wide: nothing runs past the right edge.
//
// With OA_E2E_SHOTS=<folder>, screenshots go there.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const IGNORE = [/favicon\.ico/, /\/device\?code=/];
const LIBRARY = "!!document.querySelector('[data-testid=tab-collections]') && !!document.querySelector('.oa-item .oa-name')";
const PAGE = "!!document.querySelector('[data-testid=collections-view][data-view=collection]:not([data-state])')";
const CARD = '.oa-col-site-on[data-site="lab"]';
const shots = screenshots();
const J = JSON.stringify;
const q = selector => `document.querySelector(${J(selector)})`;
const sleep = ms => new Promise(done => setTimeout(done, ms));

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  if (!fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'home', 'library', 'index.html'))) return 'the home page is not built (npm run build -- --only shell)';
  return false;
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

describe('a collection shared live from the home page', { skip: skip() }, () => {
  const ctx = {};
  const art = {};
  const call = async (name, body, query = '') => {
    const res = await fetch(`${ctx.daemon.origin}/api/open-artifacts.${name}${query}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${ctx.daemon.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const out = await res.json();
    assert.equal(out.code, undefined, `${name}: ${JSON.stringify(out)}`);
    return out;
  };
  const make = async title => {
    const caller = { harness: 'e2e-collection-live', session: 's1', workspace: ctx.workspace };
    const made = await ctx.daemon.tools.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title, open: 'never' }, caller);
    assert.equal(made.error, undefined, JSON.stringify(made.error));
    await ctx.daemon.tools.call('Artifact', { action: 'publish', url: made.url, files: { 'index.html': `<!doctype html><title>${title}</title><p>${title}</p>` } }, caller);
    return ctx.daemon.store.require(made.url);
  };
  const clickOn = async (page, selector) => {
    assert.ok(await page.waitFor(`!!${q(selector)} && !${q(selector)}.disabled`, 10000), `nothing to click matches ${selector}`);
    const at = await page.evaluate(`(() => { const e = ${q(selector)}; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    await page.click(...at);
  };
  /** Picks a value of a `<select>` as a person does (its value, then a change event). */
  const pick = (page, selector, value) =>
    page.evaluate(`(() => { const e = ${q(selector)}; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(e, ${J(value)}); e.dispatchEvent(new Event('change', { bubbles: true })); return e.value; })()`);
  const fill = (page, selector, value) =>
    page.evaluate(`(() => { const e = ${q(selector)}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, ${J(value)}); e.dispatchEvent(new Event('input', { bubbles: true })); return e.value; })()`);
  const text = (page, selector) => page.evaluate(`${q(selector)}?.textContent ?? null`);
  const body = page => page.evaluate('document.body.innerText');
  const titles = (page, selector) => page.evaluate(`[...document.querySelectorAll(${J(selector)})].map(e => e.textContent.trim())`);
  const optionText = (page, selector) => page.evaluate(`${q(selector)}.selectedOptions[0]?.textContent ?? null`);
  const shot = async (page, name) => {
    if (!shots.dir) return;
    fs.mkdirSync(shots.dir, { recursive: true });
    const { data } = await page.cdp('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots.dir, name), Buffer.from(data, 'base64'));
  };
  const openCollection = async (browser = ctx.browser) => {
    const page = await browser.load(`${ctx.daemon.origin}/`, { ready: LIBRARY, ignore: IGNORE });
    await clickOn(page, '[data-testid=tab-collections]');
    await clickOn(page, `.oa-col-card[data-collection=${J(ctx.collection)}] .oa-card`);
    assert.ok(await page.waitFor(PAGE, 10000), 'the collection page did not open');
    return page;
  };
  const siteCollection = () => ctx.host.siteCollections.get(ctx.collection);
  const sharing = () => ctx.host.sharing.get(ctx.collection);

  before(async () => {
    const tmp = tmpDir('home-collection-live');
    ctx.tmp = tmp;
    ctx.home = path.join(tmp, 'home');
    ctx.workspace = path.join(tmp, 'workspace');
    for (const dir of [ctx.home, ctx.workspace]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(ctx.home, 'settings.json'), JSON.stringify({ homeWorkspace: path.join(tmp, 'home-workspace') }));
    const { FakeHost } = await import('../packages/daemon/test/fake-host.ts');
    // Live artifacts and the site's collections; a link works only for people signed in; people by email only.
    ctx.host = await new FakeHost().start();
    ctx.host.share = true;
    ctx.host.pages = true;
    ctx.host.collections = true;
    ctx.host.capabilities = { live: { access: ['restricted', 'link', 'public'], roles: ['viewer', 'commenter', 'editor'], people: ['email'], collections: true, guests: false } };
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_TRUST_PROJECTS', 'OPEN_ARTIFACTS_OFFICIAL_SITE', 'OPEN_ARTIFACTS_DEFAULT_SITE', 'OPEN_ARTIFACTS_OFFICIAL_SITE_URL']) delete process.env[name];
    const port = await freePort();
    Object.assign(process.env, {
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_USER_TYPES: path.join(tmp, 'types'),
      OPEN_ARTIFACTS_INSTALLED_TYPES: path.join(tmp, 'installed-types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'),
      OPEN_ARTIFACTS_PORT: String(port),
      OPEN_ARTIFACTS_OFFICIAL_SITE_URL: 'http://127.0.0.1:9',
    });
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({ port, idleMs: 0, quiet: true, browse: null, harnessCli: async () => [] });
    await call('sites.settings', { site: 'official', enabled: false });
    const started = await call('sites.add', { url: ctx.host.url, name: 'lab', browse: false });
    const deadline = Date.now() + 10000;
    while (ctx.host.lastDevice()?.state !== 'pending') {
      assert.ok(Date.now() < deadline, 'no sign-in waits at the Link host');
      await sleep(50);
    }
    ctx.host.lastDevice().state = 'approved';
    let done;
    do done = await call('sites.add.wait', { site: started.site, ms: 5000 });
    while (done.status === 'pending');
    art.board = await make('Harbour board');
    art.notes = await make('Ferry notes');
    // One of them live there already: used as it is.
    await call('shares.start', { id: art.notes.id, site: 'lab', sync: 'live' });
    ctx.collection = (await call('collections.create', { title: 'Harbour guide', artifacts: [art.board.id, art.notes.id] })).collection.id;
    ctx.browser = await launch({ width: 1280, height: 900 });
  });

  after(async () => {
    await ctx.browser?.close();
    await ctx.zh?.close();
    await ctx.daemon?.close();
    ctx.host?.close();
    removeTmp(ctx.tmp);
  });

  it('(d) in Chinese: the confirmation', T, async () => {
    ctx.zh = await launch({ width: 1280, height: 900, args: ['--lang=zh-CN', '--accept-lang=zh-CN'] });
    const page = await openCollection(ctx.zh);
    try {
      await clickOn(page, '.oa-col-site[data-site="lab"] [data-testid=collection-share-start]');
      assert.ok(await page.waitFor(`!!${q('[data-testid=collection-share-publishes]')}`, 10000), await body(page));
      assert.match(await text(page, '[data-testid=collection-share-publishes] p'), /^这些作品会现在实时发布到 \S+：那里的版本成为原件/);
      assert.equal(await optionText(page, '[data-testid=collection-share-access]'), '登录后凭链接');
      await shot(page, 'zh-live-confirm.png');
    } finally {
      await page.close();
    }
  });

  it('(a) the confirmation lists what is published and what is live already; shared with its access and role', T, async () => {
    const page = await openCollection();
    ctx.page = page;
    await clickOn(page, '.oa-col-site[data-site="lab"] [data-testid=collection-share-start]');
    assert.ok(await page.waitFor(`!!${q('[data-testid=collection-share-facts]')}`, 10000), await body(page));
    assert.match(await text(page, '[data-testid=collection-share-publishes] p'), /^These are published live on \S+ now: the copy there becomes the original/);
    assert.deepEqual(await titles(page, '[data-testid=collection-share-publishes] li'), ['Harbour board']);
    assert.deepEqual(await titles(page, '[data-testid=collection-share-reused] li'), ['Ferry notes']);
    // No snapshot words: nothing uploaded, no copies, no share places.
    assert.equal(await page.evaluate(`!!${q('[data-testid=collection-share-uploads]')} || !!${q('[data-testid=collection-share-copies]')} || !!${q('[data-testid=collection-share-places]')}`), false);
    // A link here works only for people signed in.
    assert.equal(await page.evaluate(`${q('[data-testid=collection-share-access]')}.value`), 'link');
    assert.equal(await optionText(page, '[data-testid=collection-share-access]'), 'Anyone signed in with the link');
    await pick(page, '[data-testid=collection-share-role]', 'commenter');
    await shot(page, 'live-confirm.png');
    await clickOn(page, '[data-testid=collection-share-confirm]');
    assert.ok(await page.waitFor(`!!${q(`${CARD}[data-sync="live"]`)}`, 20000), await body(page));
    assert.ok(siteCollection(), 'the site has the collection');
    assert.deepEqual(siteCollection().items.map(i => i.artifact).sort(), [art.board.id, art.notes.id].sort());
    assert.equal(sharing().access, 'link');
    assert.equal(sharing().links?.commenter?.on ?? sharing().links?.commenter, true, JSON.stringify(sharing()));
  });

  it('(b) the shared card: Live, its access and role changed here, a person added by email and removed', T, async () => {
    const page = ctx.page;
    assert.match(await text(page, `${CARD} [data-testid=collection-share-summary]`), /^Live · /);
    assert.ok(await page.waitFor(`!!${q(`${CARD} [data-testid=collection-share-live]`)}`, 10000), await body(page));
    assert.equal(await page.evaluate(`${q(`${CARD} [data-testid=collection-share-live]`)}.dataset.role`), 'commenter');
    await shot(page, 'live-card.png');
    await pick(page, `${CARD} [data-testid=collection-share-role]`, 'viewer');
    assert.ok(await page.waitFor(`${q(`${CARD} [data-testid=collection-share-live]`)}?.dataset.role === 'viewer'`, 10000), await body(page));
    await pick(page, `${CARD} [data-testid=collection-share-access]`, 'restricted');
    assert.ok(await page.waitFor(`${q(`${CARD} [data-testid=collection-share-live]`)}?.dataset.access === 'restricted'`, 10000), await body(page));
    assert.equal(sharing().access, 'restricted');
    assert.equal(await page.evaluate(`!!${q(`${CARD} [data-testid=collection-share-role]`)}`), false, 'no link role while restricted');
    // A domain is not an email address: refused before anything is asked.
    await fill(page, `${CARD} [data-testid=collection-share-people-field]`, '@example.com');
    await clickOn(page, `${CARD} [data-testid=collection-share-people-add]`);
    assert.equal(await text(page, `${CARD} [data-testid=collection-share-people-error]`), 'Not an email address: @example.com');
    await fill(page, `${CARD} [data-testid=collection-share-people-field]`, 'ann@example.com');
    await clickOn(page, `${CARD} [data-testid=collection-share-people-add]`);
    assert.ok(await page.waitFor(`!!${q(`${CARD} [data-member="email:ann@example.com"]`)}`, 10000), await body(page));
    assert.ok(sharing().members.some(m => m.id === 'email:ann@example.com'), 'the site has her');
    await shot(page, 'live-card-people.png');
    await clickOn(page, `${CARD} [data-member="email:ann@example.com"] [data-testid=collection-share-people-remove]`);
    assert.ok(await page.waitFor(`!${q(`${CARD} [data-member="email:ann@example.com"]`)}`, 10000), await body(page));
    assert.equal(sharing().members.some(m => m.id === 'email:ann@example.com'), false);
  });

  it('(e) narrow: at 800 and 420 pixels wide nothing runs past the page', T, async () => {
    const page = ctx.page;
    try {
      for (const width of [800, 420]) {
        await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
        await sleep(300);
        const over = await page.evaluate(`[...document.querySelectorAll('[data-testid=collections-view] *')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > innerWidth + 1; }).slice(0, 5).map(e => e.className || e.tagName)`);
        assert.deepEqual(over, [], `at ${width}: past the right edge`);
        assert.ok(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), `at ${width}: the page scrolls sideways`);
        await shot(page, `collection-${width}.png`);
      }
    } finally {
      await page.cdp('Emulation.clearDeviceMetricsOverride');
    }
  });

  it('(c) Stop sharing says its artifacts stay live; stopped, the site has it in the trash and they stay live', T, async () => {
    const page = ctx.page;
    await clickOn(page, `${CARD} [data-testid=collection-share-stop]`);
    assert.ok(await page.waitFor(`!!${q('[data-testid=collection-stop-dialog]')}`, 5000));
    assert.match(await text(page, '[data-testid=collection-stop-dialog] p'), /Its artifacts stay live there\.$/);
    await shot(page, 'live-stop.png');
    await clickOn(page, '[data-testid=collection-stop-dialog-confirm]');
    assert.ok(await page.waitFor(`!${q(CARD)}`, 10000), await body(page));
    assert.equal(siteCollection().trashed, true);
    assert.ok(ctx.host.artifacts.has(art.board.id) && ctx.host.artifacts.has(art.notes.id), 'its artifacts stay live');
    assert.deepEqual(page.problems, []);
  });
});
