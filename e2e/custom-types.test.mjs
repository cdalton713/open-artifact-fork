// End-to-end test of the types people make, in Chrome: a real daemon (in this process, from source, in a temporary home
// and user types folder), and a `page` and a `data` type made by `types new`. An artifact of each opens in the Shell,
// renders, and uses the capability it declares (the page template saves content.json through `artifact`, the data
// template adds a record through `db`). Then Settings → Types on the home page (the library page) makes a type from its
// "New type" dialog and turns a type off and on with its switch.
//
// `open-artifacts types new`, `check` and `list` are checked without a browser in
// packages/daemon/test/type-packages-cli.test.ts and type-authoring.test.ts.
//
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { browserOff, fixtures, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 60000 };
const CONTENT = path.join(fixtures, 'custom-types', 'content.json');
/** In the page's own frame. */
const IN_PAGE = "location.hostname.endsWith('.frame.localhost')";

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  for (const ui of ['shell', 'home']) {
    if (!fs.existsSync(path.join(repoRoot, 'dist', 'daemon', ui, 'index.html'))) return `the ${ui} page is not built (npm run build)`;
  }
  return false;
}

describe('types people make', { skip: skip() }, () => {
  const ctx = {};
  const tool = async args => {
    const out = await ctx.daemon.tools.call('Artifact', args, ctx.caller);
    assert.equal(out.error, undefined, JSON.stringify(out.error));
    return out;
  };
  /** The page's own frame answers `expression`, or undefined. */
  const inPage = async (page, expression) => (await page.evaluateAll(`${IN_PAGE} ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined);
  /** A real click in the middle of the element `selector` of the top page (the home page). */
  // Clicks the middle of the element once it has stopped moving (two frames apart): under load the page may still be
  // laying out after a tab switch, and a click measured before that lands somewhere else.
  const clickOn = async (page, selector) => {
    const box = await page.evaluate(`(async () => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      let last = null;
      for (let i = 0; i < 20; i++) {
        await frame();
        const r = el.getBoundingClientRect();
        const now = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        if (last && last.x === now.x && last.y === now.y) return now;
        last = now;
      }
      return last;
    })()`);
    assert.ok(box, `nothing matches ${selector}`);
    await page.click(box.x, box.y);
  };
  const settings = () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(ctx.home, 'settings.json'), 'utf8'));
    } catch {
      return {};
    }
  };

  before(async () => {
    const tmp = tmpDir('custom-types');
    ctx.workspace = path.join(tmp, 'workspace');
    ctx.home = path.join(tmp, 'home');
    ctx.types = path.join(tmp, 'types');
    fs.mkdirSync(ctx.workspace, { recursive: true });
    // The home page creates in the home workspace: here, not ~/OpenArtifacts.
    fs.mkdirSync(ctx.home, { recursive: true });
    fs.writeFileSync(path.join(ctx.home, 'settings.json'), JSON.stringify({ homeWorkspace: path.join(tmp, 'home-workspace') }));
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_TRUST_PROJECTS']) delete process.env[name];
    Object.assign(process.env, {
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_USER_TYPES: ctx.types,
      OPEN_ARTIFACTS_INSTALLED_TYPES: path.join(tmp, 'installed-types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'),
    });
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({ port: 0, idleMs: 0, quiet: true, browse: null });
    ctx.caller = { harness: 'dsh', session: 'e2e-custom-types', workspace: ctx.workspace };
    for (const type of [{ id: 'trip-notes', name: 'Trip notes' }, { id: 'chores', template: 'data' }]) {
      const r = await fetch(`${ctx.daemon.origin}/api/open-artifacts.types.new`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ctx.daemon.token}` }, body: JSON.stringify(type) });
      assert.ok(r.ok, await r.text());
    }
    ctx.browser = await launch({ width: 1100, height: 800 });
  });

  after(async () => {
    await ctx.browser?.close();
    await ctx.daemon?.close();
    removeTmp();
  });

  it('a page-template artifact renders its content.json and saves the person\'s edit through artifact', T, async () => {
    const made = await tool({ action: 'publish', type_url: 'open-artifacts://type/trip-notes', title: 'Lisbon', open: 'never' });
    await tool({ action: 'publish', url: made.url, files: { 'content.json': fs.readFileSync(CONTENT, 'utf8') } });
    const id = ctx.daemon.store.require(made.url).id;
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${id}`, {
      ready: `${IN_PAGE} && document.querySelectorAll('#sections section').length === 2`,
      ignore: [/favicon\.ico/],
    });
    try {
      assert.deepEqual(page.problems, []);
      assert.equal(await inPage(page, "document.getElementById('title').textContent"), 'Trip to Lisbon');
      assert.equal(await inPage(page, "getComputedStyle(document.querySelector('main')).maxWidth"), '720px', 'artifact-type/style.css loads from the type');
      // The person edits the title and presses Save: `artifact.publish` writes content.json into the artifact.
      await inPage(page, "(document.getElementById('title').textContent = 'Lisbon, edited', document.getElementById('save').click(), true)");
      assert.ok(await page.waitFor(`${IN_PAGE} && document.getElementById('status')?.textContent === 'Saved'`, 15000), `not saved: ${await inPage(page, "document.getElementById('status')?.textContent")}`);
      const saved = JSON.parse(fs.readFileSync(path.join(made.root, 'content.json'), 'utf8'));
      assert.equal(saved.title, 'Lisbon, edited');
      assert.equal(saved.sections.length, 2);
      assert.equal(fs.existsSync(path.join(made.root, 'index.html')), false, 'the page stays the type\'s');
    } finally {
      await page.close();
    }
  });

  it('a data-template artifact adds a record through db', T, async () => {
    const made = await tool({ action: 'publish', type_url: 'open-artifacts://type/chores', title: 'Chores', open: 'never' });
    const id = ctx.daemon.store.require(made.url).id;
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${id}`, {
      ready: `${IN_PAGE} && !document.getElementById('empty').hidden`,
      ignore: [/favicon\.ico/],
    });
    try {
      assert.deepEqual(page.problems, []);
      await inPage(page, "(document.getElementById('text').value = 'Water the plants', document.getElementById('add').requestSubmit(), true)");
      assert.ok(await page.waitFor(`${IN_PAGE} && document.querySelector('#items li span')?.textContent === 'Water the plants'`, 15000), 'the snapshot did not list the item');
      const dir = path.join(made.root, 'db', 'items');
      const docs = fs.readdirSync(dir).filter(f => f.endsWith('.json'));
      assert.equal(docs.length, 1);
      const doc = JSON.parse(fs.readFileSync(path.join(dir, docs[0]), 'utf8'));
      assert.equal(doc.text, 'Water the plants');
      assert.equal(doc.done, false);
    } finally {
      await page.close();
    }
  });

  it("the home page's Settings → Types makes a type from its dialog, and turns a type off and on", T, async () => {
    const page = await ctx.browser.load(`${ctx.daemon.origin}/#settings/types`, { ready: "!!document.querySelector('[data-testid=new-type]')", ignore: [/favicon\.ico/] });
    try {
      assert.deepEqual(page.problems, []);
      assert.ok(await page.waitFor("!!document.querySelector('[data-type-id=\"trip-notes\"]')", 10000), 'Settings → Types lists the user types');
      // A user type that runs gets "New …"; the explanation names the user folder.
      assert.equal(await page.evaluate("[...document.querySelectorAll('[data-type-id=\"trip-notes\"] button')].some(b => b.textContent === 'New Trip notes')"), true);
      assert.equal(await page.evaluate(`document.body.innerText.includes(${JSON.stringify(ctx.types)})`), true);

      // New type: id, Data, Create.
      await clickOn(page, '[data-testid=new-type]');
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=new-type-form] input[name=id]')", 10000), 'the dialog opened');
      await clickOn(page, '[data-testid=new-type-form] input[name=id]');
      await page.type('Reading-Log');
      await clickOn(page, '[aria-label=Template] button:nth-child(2)');
      await clickOn(page, '[data-testid=new-type-form] button[type=submit]');
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=type-made-dir]')", 15000), `not made: ${await page.evaluate("document.querySelector('[role=alert]')?.textContent ?? ''")}`);
      const dir = path.join(ctx.types, 'reading-log');
      assert.equal(await page.evaluate("document.querySelector('[data-testid=type-made-dir] code').textContent"), dir);
      assert.match(await page.evaluate("document.querySelector('[data-testid=type-made-prompt] code').textContent"), /types check reading-log/);
      assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'artifact-type.json'), 'utf8')).openArtifacts.store, 'db', 'the Data template');
      await clickOn(page, '[data-testid=type-made-done]');
      assert.ok(await page.waitFor("!document.querySelector('[data-testid=type-made]') && !!document.querySelector('[data-type-id=\"reading-log\"]')", 10000), 'the new type is listed');

      // Off: the switch writes disabledTypes, and no artifact of it can be made.
      const toggle = '[data-type-id="reading-log"] [role=switch]';
      await clickOn(page, toggle);
      assert.ok(await page.waitFor(`document.querySelector(${JSON.stringify(toggle)})?.getAttribute('aria-checked') === 'false'`, 10000), 'switched off');
      assert.deepEqual(settings().disabledTypes, ['reading-log']);
      const refused = await ctx.daemon.tools.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/reading-log', title: 'x', open: 'never' }, ctx.caller);
      assert.equal(refused.error?.code, 'unsupported');
      assert.equal(await page.evaluate("[...document.querySelectorAll('[data-type-id=\"reading-log\"] button')].some(b => b.textContent.startsWith('New '))"), false, 'no "New" while off');
      // On again.
      await clickOn(page, toggle);
      assert.ok(await page.waitFor(`document.querySelector(${JSON.stringify(toggle)})?.getAttribute('aria-checked') === 'true'`, 10000), 'switched on');
      assert.deepEqual(settings().disabledTypes, []);
      // "New Reading log" on the home page: `artifacts.create`, from the home page's own origin, makes one.
      const created = await page.evaluate(`fetch('/api/open-artifacts.artifacts.create', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'reading-log', title: 'Books' }) }).then(async r => ({ status: r.status, body: await r.json() }))`);
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.equal(created.body.type, 'reading-log');
      assert.equal(ctx.daemon.store.require(created.body.id).type, 'reading-log');
      assert.ok(created.body.root.startsWith(path.join(path.dirname(ctx.home), 'home-workspace')), created.body.root);
    } finally {
      await page.close();
    }
  });
});
