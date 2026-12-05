// The Share panel and collections, in Chrome: a real daemon (in this process, from source, in a temporary home) whose
// official site is a fake share service with collections (`lib/fake-share-server.mjs`); nothing reaches the real one.
//
//  (a) A snapshot in two collections shared on the site: "In <title> (+1)", a link to the collection on the home page,
//      and the "Its own link" switch.
//  (b) Stop sharing it: "Stop everywhere" or "Keep it in its collections"; kept, it has no link of its own, and the
//      switch gives it one again.
//  (c) A snapshot reached only through its collections: Stop says it leaves them too, with one choice.
//  (d) "Add to collection…": the collections, ticked where it is; one shared says it goes there at the collection's next
//      update; ticking adds it; "New collection…" makes one with it.
//  (e) A share the service took down (`SharesView.ended`): the card says so, and that sharing again makes a new link.
//  (f) The member's card and the picker in Chinese.
//
// With OA_E2E_SHOTS=<folder>, screenshots of the panel go there.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { startFakeShareServer } from './lib/fake-share-server.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const IGNORE = [/favicon\.ico/, /\/device\?code=/, /\/account$/];
const SHARE_BUTTON = `header button[aria-label="Share"], header button[aria-label="分享"]`;
const shots = screenshots();
const J = JSON.stringify;
const q = selector => `document.querySelector(${J(selector)})`;
const inCard = (site, selector = '') => `[data-share-card="${site}"] ${selector}`.trim();

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  return fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'shell', 'index.html')) ? false : 'the Shell is not built (npm run build)';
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

/** A picture of the Share panel alone, its whole height (it scrolls inside when taller than the window); put back after. */
async function panelShot(page, name) {
  if (!shots.dir) return;
  const UNCLIP = `[document.querySelector('[data-share-pop]'), ...document.querySelectorAll('[data-share-pop] .overflow-auto')]`;
  await page.evaluate(`${UNCLIP}.forEach(e => e && (e.dataset.shotMax = e.style.maxHeight, e.style.maxHeight = 'none'))`);
  try {
    await new Promise(done => setTimeout(done, 150));
    const rect = await page.evaluate(`(() => { const r = document.querySelector('[data-share-pop]').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);
    const { data } = await page.cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: rect.x - 8, y: rect.y - 8, width: rect.width + 16, height: rect.height + 16, scale: 1 } });
    fs.mkdirSync(shots.dir, { recursive: true });
    fs.writeFileSync(path.join(shots.dir, name), Buffer.from(data, 'base64'));
  } finally {
    await page.evaluate(`${UNCLIP}.forEach(e => e && (e.style.maxHeight = e.dataset.shotMax ?? '', delete e.dataset.shotMax))`);
  }
}

describe('the Share panel and collections', { skip: skip() }, () => {
  const ctx = {};

  const call = async (name, body, query) => {
    const res = await fetch(`${ctx.daemon.origin}/api/open-artifacts.${name}${query ? `?${new URLSearchParams(query)}` : ''}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${ctx.daemon.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const out = await res.json();
    assert.equal(out.code, undefined, `${name}: ${JSON.stringify(out)}`);
    return out;
  };
  const make = async title => {
    const caller = { harness: 'e2e-share-collections', session: 's1', workspace: ctx.workspace };
    const made = await ctx.daemon.tools.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title, open: 'never' }, caller);
    assert.equal(made.error, undefined, JSON.stringify(made.error));
    await ctx.daemon.tools.call('Artifact', { action: 'publish', url: made.url, files: { 'index.html': `<!doctype html><title>${title}</title><p>${title}</p>` } }, caller);
    return ctx.daemon.store.require(made.url);
  };
  /** The share service's copy of an artifact's snapshot. */
  const remote = artifact => ctx.service.shares.get(ctx.daemon.store.require(artifact.id).share?.id);
  const openPanel = async (artifact, browser = ctx.browser) => {
    const page = await browser.load(`${ctx.daemon.origin}/a/${artifact.id}`, { ready: `!!document.querySelector(${J(SHARE_BUTTON)})`, ignore: IGNORE });
    await page.evaluate(`document.querySelector(${J(SHARE_BUTTON)}).click()`);
    assert.ok(await page.waitFor(`!!${q('[data-share-targets] [data-share-card="official"]')}`, 15000), await body(page));
    return page;
  };
  const body = page => page.evaluate('document.body.innerText');
  const text = (page, selector) => page.evaluate(`${q(selector)}?.textContent ?? null`);
  const click = (page, selector) => page.evaluate(`${q(selector)}.click()`);

  before(async () => {
    const tmp = tmpDir('shell-share-collections');
    ctx.home = path.join(tmp, 'home');
    ctx.workspace = path.join(tmp, 'workspace');
    fs.mkdirSync(ctx.home, { recursive: true });
    fs.mkdirSync(ctx.workspace, { recursive: true });
    fs.writeFileSync(path.join(ctx.home, 'settings.json'), JSON.stringify({ homeWorkspace: path.join(tmp, 'home-workspace') }));
    ctx.service = await startFakeShareServer({
      discovery: origin => ({
        open_artifacts: 1,
        site: { name: 'Open Artifacts', account_url: `${origin}/account` },
        snapshot: { protocol: 1, api: `${origin}/api/v1`, access: ['link'], roles: ['viewer'], copy: true, collections: true },
      }),
    });
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_TRUST_PROJECTS', 'OPEN_ARTIFACTS_OFFICIAL_SITE', 'OPEN_ARTIFACTS_DEFAULT_SITE']) delete process.env[name];
    const port = await freePort();
    Object.assign(process.env, {
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_USER_TYPES: path.join(tmp, 'types'),
      OPEN_ARTIFACTS_INSTALLED_TYPES: path.join(tmp, 'installed-types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'),
      OPEN_ARTIFACTS_PORT: String(port),
      OPEN_ARTIFACTS_OFFICIAL_SITE_URL: ctx.service.origin,
    });
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({ port, idleMs: 0, quiet: true, browse: null, harnessCli: async () => [] });
    // Signed in to the site, as the command line does.
    const started = await call('sites.signin', { site: 'official', browse: false });
    assert.ok(ctx.service.approve(), 'a sign-in waits at the service');
    let done;
    do done = await call('sites.add.wait', { site: started.site, ms: 5000 });
    while (done.status === 'pending');
    ctx.tide = await make('Tide chart');
    ctx.light = await make('Lighthouse');
    ctx.buoys = await make('Buoys');
    ctx.map = await make('Old map');
    // The tide chart has a link of its own and is in two collections shared on the site; the lighthouse only in one.
    await call('shares.start', { id: ctx.tide.id, site: 'official', sync: 'snapshot' });
    ctx.guide = (await call('collections.create', { title: 'Harbour guide', artifacts: [ctx.tide.id, ctx.light.id] })).collection;
    ctx.walk = (await call('collections.create', { title: 'Coast walk', artifacts: [ctx.tide.id] })).collection;
    await call('collections.share', { id: ctx.guide.id, site: 'official' });
    await call('collections.share', { id: ctx.walk.id, site: 'official' });
    ctx.browser = await launch({ width: 1280, height: 1000 });
  });

  after(async () => {
    await ctx.browser?.close();
    await ctx.zh?.close();
    await ctx.daemon?.close();
    await ctx.service?.close();
    removeTmp();
  });

  it('a snapshot in two collections: “In Harbour guide (+1)”, its link to the home page, and its own link', T, async () => {
    const page = await openPanel(ctx.tide);
    try {
      assert.ok(await page.waitFor(`!!${q(inCard('official', '[data-share-collections]'))}`, 10000), await body(page));
      // The first of its collections, and how many more.
      const first = await text(page, inCard('official', '[data-share-collections] .truncate'));
      assert.match(first, /^In (Harbour guide|Coast walk) \(\+1\)$/);
      const shown = first.includes('Harbour guide') ? ctx.guide : ctx.walk;
      assert.equal(await page.evaluate(`${q('[data-share-collection]')}.getAttribute('href')`), `/#collections/${shown.id}`);
      assert.equal(await page.evaluate(`${q('[data-share-setting="own-link"]')}.dataset.on`), 'true');
      assert.match(await text(page, '[data-share-setting="own-link"]'), /Its own link.*Has its own link/);
      await panelShot(page, 'collection-member.png');
      // The collection on the home page.
      await click(page, '[data-share-collection]');
      assert.ok(await page.waitFor(`location.pathname === '/' && location.hash === ${J(`#collections/${shown.id}`)}`, 10000), await page.evaluate('location.href'));
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('Stop: everywhere, or kept in its collections without a link of its own; the switch gives it one again', T, async () => {
    const page = await openPanel(ctx.tide);
    try {
      await click(page, '[data-share-stop="official"]');
      assert.ok(await page.waitFor(`!!${q('[data-ask-alt]')}`, 5000), await body(page));
      assert.equal(await text(page, '[data-ask-ok]'), 'Stop everywhere');
      assert.equal(await text(page, '[data-ask-alt]'), 'Keep it in its collections');
      assert.match(await body(page), /Stop it everywhere, or keep it in its collections without a link of its own\?/);
      await panelShot(page, 'collection-stop-ask.png');
      await click(page, '[data-ask-alt]');
      assert.ok(await page.waitFor(`${q('[data-share-setting="own-link"]')}?.dataset.on === 'false'`, 15000), await body(page));
      assert.equal(remote(ctx.tide)?.visibility, 'collection');
      assert.equal(await page.evaluate(`${q(inCard('official'))}.dataset.shared`), 'snapshot');
      assert.match(await text(page, '[data-share-setting="own-link"]'), /Reached only through its collections/);
      // Its own link again.
      await click(page, '[data-share-setting="own-link"] [role="switch"]');
      assert.ok(await page.waitFor(`${q('[data-share-setting="own-link"]')}?.dataset.on === 'true'`, 15000), await body(page));
      assert.equal(remote(ctx.tide)?.visibility, 'link');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('a snapshot reached only through its collections: Stop takes it out of them too, one choice', T, async () => {
    const page = await openPanel(ctx.light);
    try {
      assert.ok(await page.waitFor(`${q('[data-share-setting="own-link"]')}?.dataset.on === 'false'`, 10000), await body(page));
      assert.equal(await text(page, inCard('official', '[data-share-collections] .truncate')), 'In Harbour guide');
      await click(page, '[data-share-stop="official"]');
      assert.ok(await page.waitFor(`!!${q('[data-ask-ok]')}`, 5000), await body(page));
      assert.equal(await page.evaluate(`!!${q('[data-ask-alt]')}`), false);
      assert.match(await body(page), /It is reached only through its collections on Open Artifacts: stopping takes it out of them too\./);
      await click(page, '[data-ask-cancel]');
      assert.ok(await page.waitFor(`!${q('[data-ask-ok]')}`, 5000));
      assert.equal(await page.evaluate(`${q(inCard('official'))}.dataset.shared`), 'snapshot');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('Add to collection…: ticked where it is, the next update of a shared one, and a new collection', T, async () => {
    const page = await openPanel(ctx.buoys);
    try {
      await click(page, '[data-share-add-collection]');
      assert.ok(await page.waitFor(`${q('[data-share-collections-picker]')}?.dataset.shareCollectionsPicker === 'open'`, 10000), await body(page));
      const rows = () => page.evaluate(`[...document.querySelectorAll('[data-share-collection-row]')].map(r => [r.querySelector('.truncate').textContent, r.dataset.in, r.querySelector('[data-share-collection-shared]')?.textContent ?? null])`);
      assert.deepEqual((await rows()).sort(), [
        ['Coast walk', 'false', 'Shared · it goes there at the collection’s next update'],
        ['Harbour guide', 'false', 'Shared · it goes there at the collection’s next update'],
      ]);
      await click(page, `[data-share-collection-check="${ctx.guide.id}"]`);
      assert.ok(await page.waitFor(`${q(`[data-share-collection-row="${ctx.guide.id}"]`)}?.dataset.in === 'true'`, 10000), await body(page));
      assert.equal(await text(page, `[data-share-collection-row="${ctx.guide.id}"] [data-share-collection-shared]`), 'Waiting for the collection’s next update');
      const guide = (await call('collections.get', undefined, { id: ctx.guide.id })).collection;
      assert.ok(guide.items.some(item => item.artifact === ctx.buoys.id), 'it is in the collection');
      // A new collection, with it.
      await click(page, '[data-share-collection-new]');
      assert.ok(await page.waitFor(`!!${q('[data-share-collection-new-form] input')}`, 5000));
      await page.evaluate(`${q('[data-share-collection-new-form] input')}.focus()`);
      await page.type('Night lights');
      await page.press('Enter');
      assert.ok(await page.waitFor(`[...document.querySelectorAll('[data-share-collection-row]')].some(r => r.textContent.includes('Night lights') && r.dataset.in === 'true')`, 10000), await body(page));
      const all = (await call('collections')).collections;
      const night = all.find(c => c.title === 'Night lights');
      assert.deepEqual(night?.items.map(item => item.artifact), [ctx.buoys.id]);
      await panelShot(page, 'add-to-collection.png');
      // Taken out again.
      await click(page, `[data-share-collection-check="${night.id}"]`);
      assert.ok(await page.waitFor(`${q(`[data-share-collection-row="${night.id}"]`)}?.dataset.in === 'false'`, 10000), await body(page));
      await click(page, '[data-share-collections-done]');
      assert.ok(await page.waitFor(`!!${q('[data-share-add-collection]')}`, 5000));
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('a share the service took down: the card says so, and that sharing again makes a new link', T, async () => {
    await call('shares.start', { id: ctx.map.id, site: 'official', sync: 'snapshot' });
    const id = ctx.daemon.store.require(ctx.map.id).share.id;
    assert.ok(ctx.service.takeDown(id, 'Reported and removed.'));
    const view = await call('shares.refresh', { id: ctx.map.id, site: 'official' });
    assert.equal(view.ended?.official?.status, 'removed');
    const page = await openPanel(ctx.map);
    try {
      assert.ok(await page.waitFor(`${q(inCard('official', '[data-share-ended]'))}?.dataset.shareEnded === 'removed'`, 10000), await body(page));
      assert.equal(await page.evaluate(`${q(inCard('official'))}.dataset.shared`), 'no');
      assert.match(await text(page, inCard('official', '[data-share-ended]')), /Reported and removed\./);
      assert.ok(await page.evaluate(`!!${q('[data-share-start="official"]')}`), 'Share… again');
      await panelShot(page, 'share-ended.png');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('in Chinese: the member’s card and the picker', T, async () => {
    ctx.zh = await launch({ width: 1280, height: 1000, args: ['--lang=zh-CN', '--accept-lang=zh-CN'] });
    const page = await openPanel(ctx.tide, ctx.zh);
    try {
      assert.equal(await page.evaluate('navigator.language'), 'zh-CN');
      assert.ok(await page.waitFor(`!!${q(inCard('official', '[data-share-collections]'))}`, 10000), await body(page));
      assert.match(await text(page, inCard('official', '[data-share-collections] .truncate')), /^在“(Harbour guide|Coast walk)”中（另有 1 个）$/);
      await click(page, '[data-share-add-collection]');
      assert.ok(await page.waitFor(`${q('[data-share-collections-picker]')}?.dataset.shareCollectionsPicker === 'open'`, 10000), await body(page));
      assert.equal(await text(page, '[data-share-collections-picker] .font-medium'), '合集');
      await panelShot(page, 'zh-collection-member-and-picker.png');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });
});
