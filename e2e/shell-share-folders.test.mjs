// The Share panel of an artifact in shared library folders, in Chrome: a real daemon (in this process, from source, in
// a temporary home) whose official site is a fake share service that takes folders (`lib/fake-share-server.mjs`);
// nothing reaches the real one.
//
// "Harbour guide" holds the lighthouse and the folder "Coast walk", which holds the tide chart; both folders are shared
// to the site as snapshots. The tide chart was shared on its own first (the service says `link`); the lighthouse went up
// with its folder (`folder`). Everything in a shared folder can be seen: each has its own link either way.
//
//  (a) The tide chart's card: "In the folder “Coast walk”" (the nearest) " and 1 more", which opens that folder on the
//      home page (`/#folder/<id>`); its settings page (the gear in its row) has no "Its own link" switch.
//  (b) Stop sharing, on the settings page, has one choice, "Stop everywhere", saying it leaves its folders too; Cancel
//      changes nothing.
//  (c) The lighthouse, shared through its folder: its address is its own link, which the service serves; Stop, confirmed,
//      stops it everywhere: the share ends, its folder leaves it out, and the card offers Share again.
//  (d) In Chinese: the tide chart's card and its settings page, with no "独立链接".
//  (e) An open artifact's title menu moves it to a shared folder, which asks with Cancel and Move and share only; it is
//      sent with the move, then the menu opens that folder.
//  (f) An artifact shared with its folder before it had a thumbnail: once one is stored here (as the Shell posts it),
//      the service gets it as the preview of the live revision, and `webshare.status` says the share has one.
//
// With OA_E2E_SHOTS=<folder>, pictures of the panel and title menu go there (names start `panel-` or `shell-`).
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
const LINE = inCard('official', '[data-share-folders] .truncate');
// The switch that is gone: every share has its own link.
const OWN = '[data-share-setting="own-link"]';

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
  const UNCLIP = `[document.querySelector('[data-share-pop]'), ...document.querySelectorAll('[data-share-body]')]`;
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

describe('the Share panel of an artifact in shared folders', { skip: skip() }, () => {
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
    const caller = { harness: 'e2e-share-folders', session: 's1', workspace: ctx.workspace };
    const made = await ctx.daemon.tools.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title, open: 'never' }, caller);
    assert.equal(made.error, undefined, JSON.stringify(made.error));
    await ctx.daemon.tools.call('Artifact', { action: 'publish', url: made.url, files: { 'index.html': `<!doctype html><title>${title}</title><p>${title}</p>` } }, caller);
    return ctx.daemon.store.require(made.url);
  };
  /** How the share service has an artifact's snapshot: `link` or `folder`. */
  const visibility = artifact => ctx.service.visibility.get(ctx.daemon.store.require(artifact.id).share?.id);
  const openPanel = async (artifact, browser = ctx.browser) => {
    const page = await browser.load(`${ctx.daemon.origin}/a/${artifact.id}`, { ready: `!!document.querySelector(${J(SHARE_BUTTON)})`, ignore: IGNORE });
    await page.colorScheme('light');
    await page.evaluate(`document.querySelector(${J(SHARE_BUTTON)}).click()`);
    assert.ok(await page.waitFor(`!!${q('[data-share-targets] [data-share-card="official"]')}`, 15000), await body(page));
    // Every card starts closed: the site's card is opened by its row, as a person does.
    if ((await page.evaluate(`${q(inCard('official'))}.dataset.open`)) !== 'true') await click(page, '[data-share-card-toggle="official"]');
    assert.ok(await page.waitFor(`${q(inCard('official'))}.dataset.open === 'true'`, 4000), await body(page));
    return page;
  };
  const body = page => page.evaluate('document.body.innerText');
  const text = (page, selector) => page.evaluate(`${q(selector)}?.textContent ?? null`);
  const click = (page, selector) => page.evaluate(`${q(selector)}.click()`);
  /** The card's settings page (its switches, the account, Stop sharing), by the gear in its row; and Back. */
  const openSettings = async page => {
    await click(page, '[data-share-card-settings="official"]');
    assert.ok(await page.waitFor(`!!${q('[data-share-card-settings-page="official"]')}`, 8000), await body(page));
  };
  const leaveSettings = async page => {
    await click(page, '[data-share-settings-back]');
    assert.ok(await page.waitFor(`!${q('[data-share-card-settings-page]')} && !!${q(inCard('official'))}`, 8000), await body(page));
  };

  before(async () => {
    const tmp = tmpDir('shell-share-folders');
    ctx.tmp = tmp;
    ctx.home = path.join(tmp, 'home');
    ctx.workspace = path.join(tmp, 'workspace');
    fs.mkdirSync(ctx.home, { recursive: true });
    fs.mkdirSync(ctx.workspace, { recursive: true });
    fs.writeFileSync(path.join(ctx.home, 'settings.json'), JSON.stringify({ homeWorkspace: path.join(tmp, 'home-workspace') }));
    ctx.service = await startFakeShareServer({
      folders: true,
      discovery: origin => ({
        open_artifacts: 1,
        site: { name: 'Open Artifacts', account_url: `${origin}/account` },
        snapshot: { protocol: 1, api: `${origin}/api/v1`, access: ['link'], roles: ['viewer'], copy: true, folders: { max: 50 } },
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
    // The tide chart is shared on its own; then both folders are shared.
    await call('shares.start', { id: ctx.tide.id, site: 'official', sync: 'snapshot' });
    ctx.guide = (await call('folders.create', { name: 'Harbour guide', artifacts: [ctx.light.id] })).folder;
    ctx.walk = (await call('folders.create', { name: 'Coast walk', parentId: ctx.guide.id, artifacts: [ctx.tide.id] })).folder;
    for (const folder of [ctx.guide, ctx.walk]) {
      const shared = await call('folders.share', { id: folder.id, site: 'official', sync: 'snapshot' });
      assert.equal(shared.progress?.official?.phase, 'done', JSON.stringify(shared));
    }
    assert.equal(visibility(ctx.tide), 'link');
    assert.equal(visibility(ctx.light), 'folder');
    ctx.browser = await launch({ width: 1280, height: 1000 });
  });

  after(async () => {
    await ctx.browser?.close();
    await ctx.zh?.close();
    await ctx.daemon?.close();
    await ctx.service?.close();
    removeTmp(ctx.tmp);
  });

  it('(a) in two shared folders: “In the folder “Coast walk” and 1 more”, its way to the folder, and no own-link switch', T, async () => {
    const page = await openPanel(ctx.tide);
    try {
      assert.ok(await page.waitFor(`!!${q(LINE)}`, 10000), await body(page));
      assert.equal(await text(page, LINE), 'In the folder “Coast walk” and 1 more');
      assert.equal(await page.evaluate(`${q('[data-share-folder]')}.getAttribute('href')`), `/#folder/${ctx.walk.id}`);
      await panelShot(page, 'panel-folder-line.png');
      assert.equal(await page.evaluate(`!!${q(OWN)}`), false);
      await openSettings(page);
      assert.ok(await page.waitFor(`!!${q('[data-share-setting="auto"]')}`, 10000), await body(page));
      assert.equal(await page.evaluate(`!!${q(OWN)}`), false, 'no own-link switch: every share has its own link');
      assert.doesNotMatch(await body(page), /Its own link|Reached only through its folders/);
      await panelShot(page, 'panel-folder-settings.png');
      await leaveSettings(page);
      // The folder on the home page.
      await click(page, '[data-share-folder]');
      assert.ok(await page.waitFor(`location.pathname === '/' && location.hash === ${J(`#folder/${ctx.walk.id}`)}`, 10000), await page.evaluate('location.href'));
      assert.ok(await page.waitFor(`${q('[data-testid=folder-title]')}?.textContent === 'Coast walk'`, 15000), 'the library opens on the folder');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(b) Stop has one choice, Stop everywhere, which says it leaves its folders too', T, async () => {
    const page = await openPanel(ctx.tide);
    try {
      await openSettings(page);
      await click(page, '[data-share-stop="official"]');
      assert.ok(await page.waitFor(`!!${q('[data-ask-ok]')}`, 5000), await body(page));
      assert.equal(await page.evaluate(`!!${q('[data-ask-alt]')}`), false, 'no “Keep it in its folders”');
      assert.equal(await text(page, '[data-ask-ok]'), 'Stop everywhere');
      assert.match(await body(page), /It is in shared folders on Open Artifacts: stopping takes it out of them too\./);
      assert.doesNotMatch(await body(page), /Keep it in its folders/);
      await panelShot(page, 'panel-stop-question.png');
      await click(page, '[data-ask-cancel]');
      assert.ok(await page.waitFor(`!${q('[data-ask-ok]')}`, 5000));
      // Cancelled: the settings page stays, and back on the card it is still shared, on its own as before.
      assert.equal(await page.evaluate(`!!${q('[data-share-card-settings-page="official"]')}`), true, 'Cancel left the settings page');
      await leaveSettings(page);
      assert.equal(await page.evaluate(`${q(inCard('official'))}.dataset.shared`), 'snapshot', 'still shared');
      assert.equal(visibility(ctx.tide), 'link');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(c) shared through its folder: its own link opens it, and Stop, confirmed, stops it everywhere', T, async () => {
    const share = ctx.daemon.store.require(ctx.light.id).share;
    assert.equal(share.visibility, 'folder', 'uploaded with the folder');
    assert.equal((await fetch(share.url)).status, 200, 'its own link opens it');
    const page = await openPanel(ctx.light);
    try {
      assert.ok(await page.waitFor(`!!${q(LINE)}`, 10000), await body(page));
      assert.equal(await text(page, LINE), 'In the folder “Harbour guide”');
      assert.equal(await page.evaluate(`${q(inCard('official'))}.dataset.shareAddress`), share.url, 'its address is its own link');
      await openSettings(page);
      assert.equal(await page.evaluate(`!!${q(OWN)}`), false);
      await click(page, '[data-share-stop="official"]');
      assert.ok(await page.waitFor(`!!${q('[data-ask-ok]')}`, 5000), await body(page));
      assert.equal(await page.evaluate(`!!${q('[data-ask-alt]')}`), false);
      assert.equal(await text(page, '[data-ask-ok]'), 'Stop everywhere');
      assert.match(await body(page), /It is in shared folders on Open Artifacts: stopping takes it out of them too\./);
      await click(page, '[data-ask-ok]');
      // Stopped everywhere: the share ends at the service, its folder leaves it out, and the card offers Share again.
      assert.ok(await page.waitFor(`!${q('[data-share-card-settings-page]')} && ${q(inCard('official'))}?.dataset.shared !== 'snapshot'`, 15000), await body(page));
      assert.equal(ctx.service.shares.get(share.id).status, 'revoked');
      assert.equal(ctx.daemon.store.require(ctx.light.id).share ?? null, null);
      const guide = (await call('folders')).folders.find(f => f.id === ctx.guide.id);
      assert.deepEqual(guide.shares.official.excluded, [ctx.light.id], 'its folder leaves it out from then on');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(d) in Chinese: the card of an artifact in two shared folders', T, async () => {
    ctx.zh = await launch({ width: 1280, height: 1000, args: ['--lang=zh-CN', '--accept-lang=zh-CN'] });
    const page = await openPanel(ctx.tide, ctx.zh);
    try {
      assert.equal(await page.evaluate('navigator.language'), 'zh-CN');
      assert.ok(await page.waitFor(`!!${q(LINE)}`, 10000), await body(page));
      assert.equal(await text(page, LINE), '在文件夹「Coast walk」里（还有 1 个）');
      await panelShot(page, 'panel-folder-line-zh.png');
      await openSettings(page);
      assert.ok(await page.waitFor(`!!${q('[data-share-setting="auto"]')}`, 10000), await body(page));
      assert.equal(await page.evaluate(`!!${q(OWN)}`), false);
      assert.doesNotMatch(await body(page), /独立链接/);
      assert.equal(await text(page, '[data-share-pop] h2'), 'Open Artifacts 设置');
      await panelShot(page, 'panel-folder-settings-zh.png');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(e) the title menu moves an open artifact into a shared folder, sends it with the move, and opens its current folder', T, async () => {
    const artifact = await make('Harbour map');
    const trigger = 'header button[aria-label="Artifact options"]';
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${artifact.id}`, {
      // This page type offers no invite links (the menu checks for Copy link); the first move asks for confirmation.
      ready: `!!${q(trigger)}`, ignore: [...IGNORE, /HTTP 409: \S+artifact\.share\?/, /HTTP 409: \S+folders\.move$/, /status of 409/],
    });
    const tap = async selector => {
      assert.ok(await page.waitFor(`!!${q(selector)}`, 10000), `missing ${selector}: ${await body(page)}`);
      const at = await page.evaluate(`(() => { const e = ${q(selector)}; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
      await page.click(...at);
    };
    try {
      await tap(trigger);
      assert.ok(await page.waitFor(`!!${q('[data-move-artifact]')}`, 10000), await body(page));
      assert.equal(await text(page, '[data-open-folder]'), null, 'at the top level');
      await tap('[data-move-artifact]');
      await tap(`[role=option][data-folder-id="${ctx.guide.id}"]`);
      await shots(page, 'shell-artifact-move.png');
      await tap('[data-testid=folder-move-dialog] button[type=submit]');
      // The move asks with Cancel and Move and share only: what joins a shared folder is shared.
      assert.ok(await page.waitFor(`!!${q('[data-testid=folder-move-confirm]')}`, 10000), await body(page));
      const buttons = await page.evaluate(`[...document.querySelectorAll('[data-testid=folder-move-confirm] .oa-dialog-actions button')].map(b => [b.dataset.testid, b.textContent])`);
      assert.deepEqual(buttons, [['move-cancel', 'Cancel'], ['move-confirm', 'Move and share']]);
      await tap('[data-testid=move-confirm]');
      assert.ok(await page.waitFor(`!!${q(trigger)} && !${q('[data-testid=folder-move-confirm]')}`, 10000), await body(page));
      assert.equal((await call('artifact', undefined, { id: artifact.id })).folderId, ctx.guide.id);
      const end = Date.now() + 15000;
      while (visibility(artifact) === undefined && Date.now() < end) await new Promise(done => setTimeout(done, 100));
      assert.equal(visibility(artifact), 'folder', 'sent with the move, through the folder');
      await tap(trigger);
      const folder = `[data-open-folder="${ctx.guide.id}"]`;
      assert.ok(await page.waitFor(`!!${q(folder)}`, 10000), 'the next visit reads the new location');
      assert.match(await text(page, folder), /Harbour guide/);
      await shots(page, 'shell-artifact-folder.png');
      await tap(folder);
      assert.ok(await page.waitFor(`location.pathname === '/' && location.hash === ${J(`#folder/${ctx.guide.id}`)}`, 10000));
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });
  it('(f) shared with its folder before it had a thumbnail: a thumbnail stored here goes to the live revision as its preview', T, async () => {
    const pier = await make('Pier');
    const folder = (await call('folders.create', { name: 'Piers', artifacts: [pier.id] })).folder;
    const shared = await call('folders.share', { id: folder.id, site: 'official', sync: 'snapshot' });
    assert.equal(shared.progress?.official?.phase, 'done', JSON.stringify(shared));
    const share = ctx.daemon.store.require(pier.id).share;
    assert.equal(share.visibility, 'folder');
    // Never opened here: no thumbnail went up with it, and the service says its revision has no preview.
    assert.equal(ctx.service.shares.get(share.id).live.preview, null);
    assert.equal((await call('webshare.status', undefined, { id: pier.id })).share.preview, false);
    // (Not read again from the service here: that sends a missing preview too, and this case is about the thumbnail.)
    // The thumbnail the library page takes, posted as it posts it (a JPEG body).
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
    const saved = await fetch(`${ctx.daemon.origin}/api/open-artifacts.artifacts.thumbnail?id=${encodeURIComponent(pier.id)}&drawn=1`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ctx.daemon.token}`, 'content-type': 'image/jpeg' },
      body: jpeg,
    });
    assert.equal(saved.status, 200, await saved.text());
    const live = () => ctx.service.previews.filter(p => p.share === share.id && p.live);
    const end = Date.now() + 15000;
    while (!live().length && Date.now() < end) await new Promise(done => setTimeout(done, 100));
    assert.deepEqual(live().map(p => [p.content, p.type]), [[share.content_id, 'image/jpeg']], 'the live revision got it, no new revision');
    assert.deepEqual([...ctx.service.shares.get(share.id).live.preview], [...jpeg]);
    // The share says so, here and at the service.
    const status = await call('webshare.status', undefined, { id: pier.id });
    assert.equal(status.share.preview, true);
    assert.equal(status.share.content_id, share.content_id);
    assert.equal((await call('webshare.refresh', { id: pier.id })).remote.content.preview, true);
    await call('folders.share.stop', { id: folder.id, site: 'official' });
  });
});
