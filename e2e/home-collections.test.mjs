// End-to-end test of the Collections tab on the daemon's home page, in Chrome: a real daemon (in this process, from
// source, in a temporary home) whose official site is a fake share service with collections
// (`OPEN_ARTIFACTS_OFFICIAL_SITE_URL`, `lib/fake-share-server.mjs`): nothing reaches the real one.
//
// The tab with no collections (its sentence and New collection); a collection made from the project filter (it holds
// the project's artifacts and opens); its title and description edited; a section added and an artifact moved into it;
// an artifact hidden; the order changed with the keyboard (Move down in a row's menu) and by dragging; a new artifact
// of the project suggested and added; another added with Add artifacts; shared to the official site (sign-in, what goes
// up and what is left out, the progress, the link), the fake's collection holding the members in order without the
// hidden one; a change makes the card behind and Update now sends it; deleting a shared collection is refused with the
// way out; Stop sharing ends the link; then the collection is deleted. The library marks an artifact that is in it.
//
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { startFakeShareServer } from './lib/fake-share-server.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const IGNORE = [/favicon\.ico/];
const LIBRARY = "!!document.querySelector('[data-testid=tab-collections]') && !!document.querySelector('.oa-item .oa-name')";
const PAGE = "!!document.querySelector('[data-testid=collections-view][data-view=collection]:not([data-state])')";
const shots = screenshots();
const J = JSON.stringify;

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  if (!fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'home', 'library', 'index.html'))) return 'the home page is not built (npm run build -- --only shell)';
  return false;
}

/** A TCP port nobody listens on now. */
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

describe('the Collections tab on the home page: make, arrange, suggest, share, update, stop, delete', { skip: skip() }, () => {
  const ctx = {};
  const art = {};
  /** A real click in the middle of the first element `selector` matches whose text has `has` (any when null). */
  const clickOn = async (page, selector, has = null) => {
    const find = `[...document.querySelectorAll(${J(selector)})].find(e => ${J(has)} === null || e.textContent.includes(${J(has ?? '')}))`;
    assert.ok(await page.waitFor(`!!${find} && !${find}.disabled`, 10000), `nothing to click matches ${selector} ${has ?? ''}`);
    const at = await page.evaluate(`(() => { const e = ${find}; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    await page.click(...at);
  };
  /** Sets a React field's value as typing does (its own setter, then an input event). */
  const fill = (page, selector, value) =>
    page.evaluate(
      `(() => { const e = document.querySelector(${J(selector)}); const proto = e instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, ${J(value)}); e.dispatchEvent(new Event('input', { bubbles: true })); return e.value; })()`,
    );
  const text = (page, selector) => page.evaluate(`document.querySelector(${J(selector)})?.textContent ?? null`);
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
  /** The collection as the daemon has it. */
  const stored = async () => (await call('collections.get', undefined, `?id=${encodeURIComponent(ctx.collection)}`)).collection;
  /** Its items as `[title, section, hidden]`, in the order the page shows them. */
  const storedItems = async () => {
    const c = await stored();
    const sections = c.sections ?? [];
    // In the order the page shows them: no section first, then each section.
    const groupOf = i => (i.section && sections.includes(i.section) ? sections.indexOf(i.section) + 1 : 0);
    return c.items
      .map((i, n) => [i, n])
      .sort(([a, n], [b, m]) => groupOf(a) - groupOf(b) || n - m)
      .map(([i]) => [i.summary?.title ?? i.artifact, i.section ?? null, !!i.hidden]);
  };
  /** Waits until the daemon's items are `expected` (a change shows on the page before its call has answered). */
  const itemsBecome = expected => becomes(storedItems, expected);
  /** Waits until `read()` gives `expected`. */
  const becomes = async (read, expected) => {
    const deadline = Date.now() + 5000;
    let last;
    while (Date.now() < deadline) {
      last = await read();
      if (JSON.stringify(last) === JSON.stringify(expected)) return;
      await new Promise(done => setTimeout(done, 100));
    }
    assert.deepEqual(last, expected);
  };
  /** The rows of the page as `[title, section]`, in the page's order. */
  const ROWS = "[...document.querySelectorAll('.oa-col-group')].flatMap(g => [...g.querySelectorAll('.oa-col-row')].map(r => [r.querySelector('.oa-col-row-title').textContent, g.dataset.section || null]))";
  /** An artifact made as an agent makes one, in `workspace` (the project). */
  const make = async (title, workspace = ctx.workspace) => {
    const caller = { harness: 'e2e-collections', session: 's1', workspace };
    const made = await ctx.daemon.tools.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title, open: 'never' }, caller);
    assert.equal(made.error, undefined, JSON.stringify(made.error));
    await ctx.daemon.tools.call('Artifact', { action: 'publish', url: made.url, files: { 'index.html': `<!doctype html><title>${title}</title><p>${title}</p>` } }, caller);
    return ctx.daemon.store.require(made.url);
  };
  const approve = async () => {
    const deadline = Date.now() + 10000;
    while (!ctx.official.devices().some(d => d.state === 'pending')) {
      assert.ok(Date.now() < deadline, 'no sign-in waits at the fake');
      await new Promise(done => setTimeout(done, 50));
    }
    assert.ok(ctx.official.approve());
  };
  const row = (artifact, inner = '') => `.oa-col-row[data-artifact=${J(artifact)}]${inner ? ` ${inner}` : ''}`;
  /** Picks an item of a row's menu by its action. */
  const rowAction = async (page, artifact, action) => {
    await clickOn(page, row(artifact, '[data-testid=collection-item-menu]'));
    await clickOn(page, `[role=menu] [data-action=${J(action)}]`);
  };
  const openHome = () => ctx.browser.load(`${ctx.daemon.origin}/`, { ready: LIBRARY, ignore: IGNORE });
  const openCollection = async () => {
    const page = await openHome();
    await clickOn(page, '[data-testid=tab-collections]');
    await clickOn(page, `.oa-col-card[data-collection=${J(ctx.collection)}] .oa-card`);
    assert.ok(await page.waitFor(PAGE, 10000), 'the collection page did not open');
    return page;
  };
  /**
   * The fake's collection as `[artifact, section]` (the daemon's artifact ids), in the order a viewer shows it: no
   * section first, then each of its sections in order, the list's order inside each.
   */
  const fakeMembers = async () => {
    const share = (await stored()).shares.official;
    const byShare = new Map(Object.entries(share.members).map(([artifact, id]) => [id, artifact]));
    const c = ctx.official.collections.get(share.id);
    const sections = c.sections ?? [];
    const groupOf = i => (i.section ? sections.indexOf(i.section) + 1 : 0);
    return c.items
      .map((i, n) => [i, n])
      .sort(([a, n], [b, m]) => groupOf(a) - groupOf(b) || n - m)
      .map(([i]) => [byShare.get(i.share), i.section ?? null]);
  };

  before(async () => {
    const tmp = tmpDir('home-collections');
    ctx.home = path.join(tmp, 'home');
    ctx.workspace = path.join(tmp, 'harbour-guide');
    ctx.elsewhere = path.join(tmp, 'errands');
    for (const dir of [ctx.home, ctx.workspace, ctx.elsewhere]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(ctx.home, 'settings.json'), JSON.stringify({ homeWorkspace: path.join(tmp, 'home-workspace') }));
    ctx.official = await startFakeShareServer({
      discovery: origin => ({
        open_artifacts: 1,
        site: { name: 'Open Artifacts', account_url: `${origin}/account`, terms_url: `${origin}/terms`, privacy_url: `${origin}/privacy` },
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
      OPEN_ARTIFACTS_OFFICIAL_SITE_URL: ctx.official.origin,
    });
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({ port, idleMs: 0, quiet: true, browse: null, harnessCli: async () => [] });
    art.harbour = await make('Harbour notes');
    art.ferry = await make('Ferry times');
    art.tide = await make('Tide tables');
    art.packing = await make('Packing list', ctx.elsewhere);
    ctx.browser = await launch({ width: 1280, height: 900 });
  });

  after(async () => {
    await ctx.browser?.close();
    await ctx.zh?.close();
    await ctx.daemon?.close();
    await ctx.official?.close();
    removeTmp();
  });

  it('with no collections the tab says what one is and offers New collection', T, async () => {
    const page = await openHome();
    try {
      assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.oa-tabs .oa-tab')].map(b => b.textContent)"), ['Artifacts', 'Collections', 'Settings']);
      await clickOn(page, '[data-testid=tab-collections]');
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=collections-empty]')", 10000), 'no empty state');
      assert.equal(await page.evaluate("document.querySelector('[data-testid=tab-collections]').getAttribute('aria-current')"), 'page');
      assert.equal(await page.evaluate("document.querySelector('[data-testid=tab-artifacts]').getAttribute('aria-current')"), null);
      assert.match(await text(page, '[data-testid=collections-empty]'), /one name, in the order you choose/);
      assert.equal(await page.evaluate("!!document.querySelector('[data-testid=collections-empty] [data-testid=collection-new]')"), true);
      // The library's tools belong to the library.
      assert.equal(await page.evaluate("!!document.querySelector('.oa-tools .oa-tool[aria-label=\"Sort and filter\"]')"), false);
      await shots(page, 'collections-1-empty.png');
      // New collection asks for a title before it makes anything.
      await clickOn(page, '[data-testid=collection-new]');
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=collection-new-dialog]')", 5000));
      assert.equal(await page.evaluate("document.querySelector('[data-testid=collection-new-create]').disabled"), true);
      await page.press('Escape');
      assert.ok(await page.waitFor("!document.querySelector('[data-testid=collection-new-dialog]')", 5000));
      assert.deepEqual((await call('collections')).collections, []);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("the project filter makes a collection of the project, which opens holding the project's artifacts", T, async () => {
    const page = await openHome();
    try {
      await clickOn(page, '.oa-tools .oa-tool[aria-label="Sort and filter"]');
      // The Project row opens its choices when the pointer is over it (a click there would close them again).
      const projectRow = "[...document.querySelectorAll('.oa-menu-item[aria-haspopup=menu]')].find(e => e.textContent.includes('Project'))";
      assert.ok(await page.waitFor(`!!${projectRow}`, 5000));
      await page.hover(...(await page.evaluate(`(() => { const r = ${projectRow}.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`)));
      await clickOn(page, '[role=menuitemcheckbox][data-project]', 'harbour-guide');
      // The project as the daemon has it (on macOS the temporary folder may be named through /private).
      ctx.project = await page.evaluate("[...document.querySelectorAll('[role=menuitemcheckbox][data-project]')].find(e => e.textContent.includes('harbour-guide')).dataset.project");
      assert.equal(path.basename(ctx.project), 'harbour-guide');
      await clickOn(page, '[data-testid=filter-make-collection]');
      assert.ok(await page.waitFor(PAGE, 10000), 'the new collection did not open');
      assert.equal(await text(page, '[data-testid=collection-title]'), 'harbour-guide');
      const list = (await call('collections')).collections;
      assert.equal(list.length, 1);
      ctx.collection = list[0].id;
      assert.deepEqual(list[0].source, { kind: 'project', project: ctx.project });
      assert.equal(list[0].follow, 'suggest');
      assert.deepEqual(await page.evaluate(ROWS), [
        ['Harbour notes', null],
        ['Ferry times', null],
        ['Tide tables', null],
      ]);
      assert.match(await text(page, '.oa-col-meta'), /^3 artifacts · Follows harbour-guide · New artifacts are suggested$/);
      // The official site offers collections: its card, not shared.
      assert.ok(
        await page.waitFor("document.querySelector('.oa-col-site[data-site=official]')?.dataset.state === 'off'", 10000),
        `no card for the official site: ${await text(page, '[data-testid=collection-sharing]')} ${JSON.stringify((await call('sites')).sites.map(s => [s.id, s.enabled, s.state, s.caps]))}`,
      );

      // The title and the description, in their dialog.
      await clickOn(page, '[data-testid=collection-edit]');
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=collection-details-dialog]')", 5000));
      await fill(page, '[data-testid=collection-edit-title]', 'Harbour guide');
      await fill(page, '[data-testid=collection-edit-description]', 'Everything for the crossing.');
      await clickOn(page, '[data-testid=collection-edit-save]');
      assert.ok(await page.waitFor("document.querySelector('[data-testid=collection-title]')?.textContent === 'Harbour guide'", 5000));
      assert.equal(await text(page, '[data-testid=collection-description]'), 'Everything for the crossing.');
      await becomes(async () => [(await stored()).title, (await stored()).description], ['Harbour guide', 'Everything for the crossing.']);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('a section, an artifact moved into it, one hidden, the order changed with the keyboard and by dragging', T, async () => {
    const page = await openCollection();
    try {
      await clickOn(page, '[data-testid=collection-add-section]');
      assert.ok(await page.waitFor("document.activeElement?.closest('[data-testid=collection-section-dialog]') !== null", 5000), 'the name field has the focus');
      await page.type('Crossings');
      await page.press('Enter');
      assert.ok(await page.waitFor("!!document.querySelector('.oa-col-group[data-section=Crossings]')", 5000), 'no section');
      await becomes(async () => (await stored()).sections, ['Crossings']);

      // Move to section, from the row's menu.
      await rowAction(page, art.ferry.id, 'section:Crossings');
      assert.ok(await page.waitFor(`!!document.querySelector('.oa-col-group[data-section=Crossings] ${row(art.ferry.id)}')`, 5000));
      await itemsBecome([
        ['Harbour notes', null, false],
        ['Tide tables', null, false],
        ['Ferry times', 'Crossings', false],
      ]);

      // Hidden: it stays here, never on a shared copy.
      assert.match(await page.evaluate(`document.querySelector(${J(row(art.tide.id, '[data-testid=collection-item-hide]'))}).title`), /never appears on a shared copy/);
      await clickOn(page, row(art.tide.id, '[data-testid=collection-item-hide]'));
      assert.ok(await page.waitFor(`document.querySelector(${J(row(art.tide.id))})?.dataset.hidden === 'true'`, 5000));
      assert.ok(await page.waitFor(`!!document.querySelector(${J(row(art.tide.id, '[data-mark=hidden]'))})`, 5000));
      await itemsBecome([
        ['Harbour notes', null, false],
        ['Tide tables', null, true],
        ['Ferry times', 'Crossings', false],
      ]);

      // The keyboard: the row's menu, Move down; the keyboard comes back to the row.
      await page.evaluate(`document.querySelector(${J(row(art.harbour.id, '[data-testid=collection-item-menu]'))}).focus()`);
      await page.press('Enter');
      assert.ok(await page.waitFor("!!document.querySelector('[role=menu] [data-action=down]')", 5000), 'the menu did not open');
      assert.ok(await page.waitFor("document.activeElement?.closest('[role=menu]') !== null", 5000), 'the menu has no focus');
      for (let n = 0; n < 8 && (await page.evaluate("document.activeElement?.dataset.action ?? ''")) !== 'down'; n++) await page.press('ArrowDown');
      assert.equal(await page.evaluate("document.activeElement?.dataset.action"), 'down');
      await page.press('Enter');
      assert.ok(await page.waitFor(`${ROWS}[0]?.[0] === 'Tide tables'`, 5000), JSON.stringify(await page.evaluate(ROWS)));
      assert.ok(await page.waitFor(`document.activeElement === document.querySelector(${J(row(art.harbour.id, '[data-testid=collection-item-menu]'))})`, 5000), 'the focus did not come back to the row');
      // Down again: past the end of no section, into the start of Crossings.
      await rowAction(page, art.harbour.id, 'down');
      assert.ok(await page.waitFor(`!!document.querySelector('.oa-col-group[data-section=Crossings] ${row(art.harbour.id)}')`, 5000));
      await itemsBecome([
        ['Tide tables', null, true],
        ['Harbour notes', 'Crossings', false],
        ['Ferry times', 'Crossings', false],
      ]);

      // Dragging Ferry times above Harbour notes.
      const middle = sel => page.evaluate(`(() => { const r = document.querySelector(${J(sel)}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
      const from = await middle(row(art.ferry.id, '.oa-col-handle'));
      const box = await page.evaluate(`(() => { const r = document.querySelector(${J(row(art.harbour.id))}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + 6]; })()`);
      await page.dragDrop(from, box);
      assert.ok(await page.waitFor(`JSON.stringify(${ROWS}) === ${J(JSON.stringify([['Tide tables', null], ['Ferry times', 'Crossings'], ['Harbour notes', 'Crossings']]))}`, 5000), JSON.stringify(await page.evaluate(ROWS)));
      await itemsBecome([
        ['Tide tables', null, true],
        ['Ferry times', 'Crossings', false],
        ['Harbour notes', 'Crossings', false],
      ]);
      await shots(page, 'collections-3-page-sections.png');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("a new artifact of the project is suggested and added; Add artifacts adds one from elsewhere; the library marks them", T, async () => {
    const page = await openCollection();
    try {
      assert.equal(await page.evaluate("!!document.querySelector('[data-testid=collection-suggested]')"), false);
      art.lighthouse = await make('Lighthouse log');
      assert.ok(await page.waitFor(`!!document.querySelector('[data-testid=collection-suggested] [data-artifact=${J(art.lighthouse.id)}]')`, 10000), 'not suggested');
      assert.match(await text(page, '[data-testid=collection-suggested]'), /harbour-guide/);
      await shots(page, 'collections-5-suggestions.png');
      await clickOn(page, `[data-testid=collection-suggested] [data-artifact=${J(art.lighthouse.id)}] [data-testid=collection-suggested-add]`);
      assert.ok(await page.waitFor(`!!document.querySelector(${J(row(art.lighthouse.id))}) && !document.querySelector('[data-testid=collection-suggested]')`, 5000));

      // Add artifacts: search and pick one that is in no project of this collection.
      await clickOn(page, '[data-testid=collection-add]');
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=collection-add-dialog]')", 5000));
      assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[data-testid=collection-add-dialog] .oa-col-choice[data-artifact]')].map(e => e.querySelector('.oa-col-choice-label').textContent)"), ['Packing list']);
      await shots(page, 'collections-4-add-picker.png');
      await fill(page, '[data-testid=collection-add-search]', 'nothing like it');
      assert.ok(await page.waitFor("document.querySelectorAll('[data-testid=collection-add-dialog] .oa-col-choice[data-artifact]').length === 0", 5000));
      await fill(page, '[data-testid=collection-add-search]', 'pack');
      await clickOn(page, `[data-testid=collection-add-dialog] .oa-col-choice[data-artifact=${J(art.packing.id)}]`);
      await clickOn(page, '[data-testid=collection-add-confirm]');
      assert.ok(await page.waitFor(`!!document.querySelector(${J(row(art.packing.id))})`, 5000));
      await itemsBecome([
        ['Tide tables', null, true],
        ['Lighthouse log', null, false],
        ['Packing list', null, false],
        ['Ferry times', 'Crossings', false],
        ['Harbour notes', 'Crossings', false],
      ]);

      // The library: the mark on a card, naming the collection.
      await clickOn(page, '[data-testid=tab-artifacts]');
      const mark = title => `[...document.querySelectorAll('.oa-item')].find(i => i.querySelector('.oa-name')?.textContent === ${J(title)})?.querySelector('.oa-in-collection')`;
      assert.ok(await page.waitFor(`(${mark('Packing list')})?.title === 'In collections: Harbour guide'`, 5000), await page.evaluate(`(${mark('Packing list')})?.title ?? 'none'`));
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('shared to the official site: sign-in, what goes up and what is left out, the progress, the link; the members in order without the hidden one', T, async () => {
    const page = await openCollection();
    try {
      await clickOn(page, '.oa-col-site[data-site=official] [data-testid=collection-share-start]');
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=collection-share-facts]')", 10000), 'no facts');
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=collection-share-signin]')", 5000), 'no sign-in box');
      assert.equal(await page.evaluate("document.querySelector('[data-testid=collection-share-confirm]').disabled"), true, 'Share waits for the sign-in');
      await clickOn(page, '[data-testid=collection-share-signin-start]');
      await approve();
      assert.ok(await page.waitFor("!document.querySelector('[data-testid=collection-share-signin]') && document.querySelector('[data-testid=collection-share-confirm]').disabled === false", 10000), 'not signed in');
      assert.match(await text(page, '[data-testid=collection-share-uploads]'), /^4 artifacts will be uploaded, \d+ B in all\.$/);
      assert.match(await text(page, '[data-testid=collection-share-skipped]'), /Tide tables — hidden/);
      assert.equal(await text(page, '[data-testid=collection-share-link]'), 'Anyone with the link can view the collection and each of its artifacts.');
      assert.match(await text(page, '[data-testid=collection-share-places]'), /4/);
      assert.equal(await page.evaluate("document.querySelector('[data-testid=collection-share-terms]').href"), `${ctx.official.origin}/terms`);
      assert.equal(await page.evaluate("document.querySelector('[data-testid=collection-share-copies]').getAttribute('aria-checked')"), 'true');
      await shots(page, 'collections-6-share-confirm.png');

      // The progress, while the fake holds the uploads after the first.
      const release = ctx.official.holdUploads({ after: 1 });
      await clickOn(page, '[data-testid=collection-share-confirm]');
      assert.ok(await page.waitFor("document.querySelector('[data-testid=collection-share-progress]')?.dataset.phase === 'uploading'", 10000), 'no progress');
      assert.match(await text(page, '[data-testid=collection-share-progress]'), /Uploading \d of 4/);
      await shots(page, 'collections-7-share-progress.png');
      release();
      assert.ok(await page.waitFor("!!document.querySelector('.oa-col-site-on[data-site=official]')", 20000), 'not shared');
      const share = (await stored()).shares.official;
      assert.equal(await page.evaluate("document.querySelector('[data-testid=collection-share-url]').href"), share.url);
      assert.equal(share.url, `${ctx.official.origin}/c/${share.id}`);
      assert.match(await text(page, '[data-testid=collection-share-summary]'), /4 of 5 shared/);
      assert.equal(await page.evaluate("document.querySelector('.oa-col-site-on').dataset.behind"), 'false');
      assert.equal(await page.evaluate("document.querySelector('[data-testid=collection-share-update]').disabled"), true);
      assert.match(await text(page, '[data-testid=collection-share-leftout]'), /Tide tables — hidden/);
      assert.equal(share.allow_copy, true);
      // The fake's collection: the shown order, without the hidden one; the link and each member answer.
      assert.deepEqual(await fakeMembers(), [
        [art.lighthouse.id, null],
        [art.packing.id, null],
        [art.ferry.id, 'Crossings'],
        [art.harbour.id, 'Crossings'],
      ]);
      assert.equal((await fetch(share.url)).status, 200);
      for (const id of Object.values(share.members)) assert.equal((await fetch(`${share.url}/${id}`)).status, 200, id);
      assert.equal(share.members[art.tide.id], undefined);
      await shots(page, 'collections-8-shared.png');
      await page.colorScheme('dark');
      await shots(page, 'collections-9-shared-dark.png');
      await page.colorScheme('light');

      // The grid says where it is shared.
      await clickOn(page, '[data-testid=collection-back]');
      assert.ok(await page.waitFor(`document.querySelector('.oa-col-card[data-collection=${J(ctx.collection)}] .oa-col-shared')?.textContent.includes('Shared on Open Artifacts')`, 5000), 'the card does not say it is shared');
      assert.match(await text(page, `.oa-col-card[data-collection=${J(ctx.collection)}] .oa-meta`), /^5 artifacts/);
      await shots(page, 'collections-2-grid.png');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('in Chinese: the grid and the shared collection', T, async () => {
    ctx.zh = await launch({ width: 1280, height: 900, args: ['--lang=zh-CN', '--accept-lang=zh-CN'] });
    const page = await ctx.zh.load(`${ctx.daemon.origin}/`, { ready: LIBRARY, ignore: IGNORE });
    try {
      assert.equal(await text(page, '[data-testid=tab-collections]'), '合集');
      await clickOn(page, '[data-testid=tab-collections]');
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=collections-grid]')", 10000));
      await shots(page, 'collections-zh-1-grid.png');
      await clickOn(page, `.oa-col-card[data-collection=${J(ctx.collection)}] .oa-card`);
      assert.ok(await page.waitFor(PAGE, 10000));
      assert.ok(await page.waitFor("!!document.querySelector('.oa-col-site-on[data-site=official]')", 10000));
      assert.match(await text(page, '[data-testid=collection-share-stop]'), /停止分享/);
      await shots(page, 'collections-zh-2-shared.png');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('a change makes the card behind and Update now sends it; delete is refused while shared; Stop sharing ends the link; then delete', T, async () => {
    const page = await openCollection();
    try {
      assert.ok(await page.waitFor("document.querySelector('.oa-col-site-on[data-site=official]')?.dataset.behind === 'false'", 10000));
      // Packing list up, above Lighthouse log.
      await rowAction(page, art.packing.id, 'up');
      assert.ok(await page.waitFor("document.querySelector('.oa-col-site-on[data-site=official]')?.dataset.behind === 'true'", 10000), 'the card is not behind');
      assert.equal(await page.evaluate("document.querySelector('[data-testid=collection-share-update]').disabled"), false);
      await clickOn(page, '[data-testid=collection-share-update]');
      assert.ok(await page.waitFor("document.querySelector('.oa-col-site-on[data-site=official]')?.dataset.behind === 'false'", 20000), 'still behind after the update');
      assert.deepEqual(await fakeMembers(), [
        [art.packing.id, null],
        [art.lighthouse.id, null],
        [art.ferry.id, 'Crossings'],
        [art.harbour.id, 'Crossings'],
      ]);

      // Deleting a shared collection: the daemon refuses, and the dialog says how.
      await clickOn(page, '[data-testid=collection-menu]');
      await clickOn(page, '[role=menu] [data-action=delete]');
      await clickOn(page, '[data-testid=collection-delete-dialog-confirm]');
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=collection-delete-refusal]')", 5000), 'no refusal');
      assert.match(await text(page, '[data-testid=collection-delete-refusal]'), /Stop sharing it first/i);
      await clickOn(page, '[data-testid=collection-delete-go-share]');
      assert.ok(await page.waitFor("!document.querySelector('[data-testid=collection-delete-dialog]')", 5000));
      assert.ok(await page.waitFor("document.activeElement?.dataset.testid === 'collection-share-stop'", 5000), 'Stop sharing does not have the focus');

      // Stop sharing: asked first; the link ends.
      const url = (await stored()).shares.official.url;
      await clickOn(page, '[data-testid=collection-share-stop]');
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=collection-stop-dialog]')", 5000));
      assert.match(await text(page, '[data-testid=collection-stop-dialog]'), /link stops working/);
      await clickOn(page, '[data-testid=collection-stop-dialog-confirm]');
      assert.ok(await page.waitFor("document.querySelector('.oa-col-site[data-site=official]')?.dataset.state === 'off'", 20000), 'still shared');
      assert.notEqual((await fetch(url)).status, 200);
      assert.deepEqual((await stored()).shares ?? {}, {});

      // Delete: back to the grid, with nothing in it.
      await clickOn(page, '[data-testid=collection-menu]');
      await clickOn(page, '[role=menu] [data-action=delete]');
      await clickOn(page, '[data-testid=collection-delete-dialog-confirm]');
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=collections-empty]')", 10000), 'not back at the empty grid');
      assert.deepEqual((await call('collections')).collections, []);
      // The one failed call is the refused delete.
      assert.deepEqual(
        page.problems.map(p => p.replace(/127\.0\.0\.1:\d+/, 'daemon')),
        ['HTTP 409: http://daemon/api/open-artifacts.collections.delete'],
      );
    } finally {
      await page.close();
    }
  });
});
