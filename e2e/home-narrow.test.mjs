// End-to-end test of the daemon's home page in a narrow panel (an agent app's side panel, 420 and 360 px wide), in
// Chrome: a real daemon (in this process, from source, in a temporary home) with the official marketplace on a
// stand-in for GitHub and a third party's folder marketplace, a few artifacts and a folder. Nothing asks the network.
//
// The page lays itself out for the panel below 600 px of its own width: a bar (Open Artifacts, search, settings), New
// chips with More…, the official templates as rows with Use, and Recent with All artifacts ›. The whole library,
// Templates and Settings open under a bar with back; the template dialogs and the start form take the whole panel.
// Nothing spills sideways: the document is no wider than the window, no element sticks out of it, and nothing scrolls
// sideways.
//
// - `OA_E2E_SHOTS=<folder>`: the narrow home, the whole library, Templates, the add-marketplace panel, a template's
//   details, a third party's confirmation and the install-and-start and start panels go there, at 420 and 360 px, in
//   English and Chinese, light and dark.
//
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { fakeGitHub } from './lib/fake-github.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const BIN = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
const FIXTURE = path.join(repoRoot, 'e2e', 'fixtures', 'template-start', 'talk-brief');
const OFFICIAL_REPO = 'openartifactsai/open-artifacts-templates';
/** A 2×2 PNG: the official templates' pictures. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR42mP8z8DAwMDAxMDAwMDAAAAOGAEFbB8mXgAAAABJRU5ErkJggg==', 'base64');
const IGNORE = [/favicon\.ico/];
const shots = screenshots();
/** The narrow home, with the official templates read. */
const HOME = "!!document.querySelector('[data-testid=narrow-home] [data-testid=narrow-template]')";
/** The talk brief's row on the narrow home. */
const BRIEF_ROW = '[data-testid=narrow-template][data-gallery-card^="talk-brief@"]';
/** What sticks out sideways: how much wider the document is than the window, the elements past its edges (not inside a box that cuts them off), and what scrolls sideways. */
const SPILLS = `(() => {
  const width = innerWidth;
  const name = (el) => el.tagName.toLowerCase() + (el.dataset?.testid ? '[' + el.dataset.testid + ']' : '') + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/).join('.') : '');
  // Cut off by a box of its own inside the window (a card, a line that ends in …), not by the page or a panel.
  const cut = (el) => {
    for (let p = el.parentElement; p && !p.classList.contains('oa-page'); p = p.parentElement) {
      if (getComputedStyle(p).overflowX === 'visible') continue;
      const r = p.getBoundingClientRect();
      if (r.width < width - 8 && r.left >= -1 && r.right <= width + 1) return true;
    }
    return false;
  };
  const wide = [];
  const sideways = [];
  for (const el of document.querySelectorAll('.oa-page *')) {
    // The drag picture waits off screen on purpose.
    if (el.closest('.oa-drag-pill')) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if ((r.left < -1 || r.right > width + 1) && !cut(el)) wide.push(name(el) + ' ' + Math.round(r.left) + '..' + Math.round(r.right));
    const x = getComputedStyle(el).overflowX;
    // Settings' sections on a narrow page are a row of pills, and the wide home's templates one line, that scroll sideways on purpose.
    if ((x === 'auto' || x === 'scroll') && el.scrollWidth > el.clientWidth + 1 && !el.matches('.oa-set-nav, .oa-shelf-scroll')) sideways.push(name(el) + ' ' + el.scrollWidth + '>' + el.clientWidth);
  }
  return { page: Math.max(0, document.documentElement.scrollWidth - width), wide: wide.slice(0, 8), sideways: sideways.slice(0, 8) };
})()`;
/** The box of the element `selector`, and the window's size. */
const boxOf = (selector) => `(() => { const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); return r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), W: innerWidth, H: innerHeight } : null; })()`;

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  if (!fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'home', 'library', 'index.html'))) return 'the home page is not built (npm run build)';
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

/** A template folder: its manifest, its SKILL.md and its pictures. */
function writeTemplate(dir, manifest, skill) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'artifact-type.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, 'SKILL.md'), skill);
  for (const file of manifest.gallery?.preview ?? []) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), PNG);
  }
}

/** A plain template on `base`, with a picture. */
const plain = (slug, name, summary, base) => [
  { slug, uid: randomUUID(), name, title: name, description: summary, summary, version: '1.0.0', skill: 'SKILL.md', base, intents: [slug], when: `The person asks for a ${name}.`, engines: { openArtifacts: '>=1' }, gallery: { category: 'writing', preview: ['preview/1.png'] } },
  `---\nname: ${slug}\ndescription: >-\n  ${summary}\n---\n\n# ${name}\n\nA template on ${base}.\n`,
];

function writeMarketplace(dir, { name, title, entries }) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'marketplace.json'), JSON.stringify({ schema: 1, name, title, description: `${title}, for the test.`, owner: { name: title }, entries: entries.map((e) => ({ source: `./types/${e}` })) }, null, 2));
}

describe("the daemon's home page in a narrow panel", { skip: skip() }, () => {
  const ctx = {};
  const cli = async (args) => {
    try {
      const { stdout, stderr } = await promisify(execFile)(process.execPath, [BIN, ...args], { cwd: ctx.workspace, env: ctx.env, timeout: 60000 });
      return { code: 0, stdout, stderr };
    } catch (e) {
      return { code: e.code, stdout: String(e.stdout ?? ''), stderr: String(e.stderr ?? '') };
    }
  };
  const build = async (dir) => {
    const run = await cli(['marketplace', 'build', dir]);
    assert.equal(run.code, 0, run.stdout + run.stderr);
  };
  /** The page at `width`×`height`, as a panel that size shows it. */
  const panel = async (page, width, height = 860) => {
    await page.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false });
    assert.ok(await page.waitFor(`innerWidth === ${width}`, 5000), `the window is not ${width} px wide`);
  };
  /** The home page in `browser` at `width`, with its official templates read. */
  const home = async (browser, width, height = 860) => {
    const page = await browser.load(`${ctx.daemon.origin}/`, { ready: HOME, ignore: IGNORE, timeout: 40000 });
    await panel(page, width, height);
    assert.ok(await page.waitFor(HOME, 10000), `no narrow home at ${width} px`);
    return page;
  };
  /** A real click in the middle of the element `selector`, once it has stopped moving. */
  const clickOn = async (page, selector) => {
    assert.ok(await page.waitFor(`!!document.querySelector(${JSON.stringify(selector)})`, 15000), `nothing matches ${selector}`);
    const at = await page.evaluate(`(async () => {
      const e = document.querySelector(${JSON.stringify(selector)});
      e.scrollIntoView({ block: 'center' });
      const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      let last = null;
      for (let i = 0; i < 20; i++) {
        await frame();
        const r = e.getBoundingClientRect();
        const now = [r.x + r.width / 2, r.y + r.height / 2];
        if (last && last[0] === now[0] && last[1] === now[1]) return now;
        last = now;
      }
      return last;
    })()`);
    await page.click(...at);
  };
  const text = (page, selector) => page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`);
  const texts = (page, selector) => page.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map(e => e.textContent)`);
  /** Nothing on the page sticks out of the window sideways, or scrolls sideways. */
  const fits = async (page, where) => {
    const got = await page.evaluate(SPILLS);
    assert.deepEqual(got, { page: 0, wide: [], sideways: [] }, `${where} spills sideways: ${JSON.stringify(got)}`);
  };
  /** The dialog `testId` takes the whole window, as a panel. */
  const whole = async (page, testId) => {
    const selector = `[data-testid=${testId}][data-panel=true]`;
    assert.ok(await page.waitFor(`!!document.querySelector(${JSON.stringify(selector)})`, 15000), `${testId} does not take the whole panel`);
    const box = await page.evaluate(boxOf(selector));
    assert.deepEqual(box, { x: 0, y: 0, w: box.W, h: box.H, W: box.W, H: box.H }, `${testId} is not the whole window`);
    assert.ok(await page.evaluate(`!!document.querySelector(${JSON.stringify(`${selector} .oa-pbar [data-testid=panel-back]`)})`), `${testId} has no back`);
  };
  /** Back on a whole-panel dialog: it closes. */
  const back = async (page, testId) => {
    await clickOn(page, `[data-testid=${testId}] .oa-pbar [data-testid=panel-back]`);
    assert.ok(await page.waitFor(`!document.querySelector('[data-testid=${testId}]')`, 5000), `back did not close ${testId}`);
  };
  /** The installed version of `id`, or null. */
  const installedVersion = (id) => {
    const file = path.join(ctx.installed, id, 'artifact-type.json');
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).version : null;
  };
  /** Wait for a frame or two. */
  const settle = (page) => page.evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))');

  before(async () => {
    const tmp = tmpDir('home-narrow');
    Object.assign(ctx, {
      home: path.join(tmp, 'home'),
      workspace: path.join(tmp, 'workspace'),
      installed: path.join(tmp, 'installed-types'),
      official: path.join(tmp, 'official-repo'),
      team: path.join(tmp, 'team-market'),
    });
    for (const dir of [ctx.home, ctx.workspace]) fs.mkdirSync(dir, { recursive: true });
    // The official marketplace: the talk brief on Docs (its start form, a picture), and three plain ones.
    const brief = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'artifact-type.json'), 'utf8'));
    delete brief.openArtifacts;
    writeTemplate(
      path.join(ctx.official, 'types', 'talk-brief'),
      { ...brief, base: 'docs', license: 'MIT', author: { name: 'Open Artifacts' }, gallery: { category: 'writing', preview: ['preview/1.png'] } },
      fs.readFileSync(path.join(FIXTURE, 'SKILL.md'), 'utf8'),
    );
    writeTemplate(path.join(ctx.official, 'types', 'tech-talk'), ...plain('tech-talk', 'Tech talk slides', 'Material, time and audience in; slides with speaker notes out, said plainly and with room for questions at the end.', 'slides'));
    writeTemplate(path.join(ctx.official, 'types', 'podcast-guide'), ...plain('podcast-guide', 'Podcast guide', 'A transcript or a link in; a guide that leads with what matters.', 'docs'));
    writeTemplate(path.join(ctx.official, 'types', 'book-cards'), ...plain('book-cards', 'Book cards', 'A book in; eight to twelve cards that tell it.', 'design'));
    writeTemplate(path.join(ctx.official, 'types', 'weekly'), ...plain('weekly', 'Weekly report', 'A week of notes in; a report out.', 'docs'));
    writeMarketplace(ctx.official, { name: 'open-artifacts', title: 'Open Artifacts', entries: ['talk-brief', 'tech-talk', 'podcast-guide', 'book-cards', 'weekly'] });
    // A third party's: a memo on Slides.
    writeTemplate(path.join(ctx.team, 'types', 'memo'), ...plain('memo', 'Memo', 'Five slides from a memo.', 'slides'));
    writeMarketplace(ctx.team, { name: 'team', title: 'Team shelf with a long title', entries: ['memo'] });
    fs.writeFileSync(
      path.join(ctx.home, 'settings.json'),
      JSON.stringify({
        homeWorkspace: path.join(tmp, 'home-workspace'),
        marketplaces: { 'open-artifacts': { source: { source: 'github', repo: OFFICIAL_REPO, ref: 'main' } }, team: { source: { source: 'directory', path: ctx.team } } },
      }),
    );
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_TRUST_PROJECTS', 'CLAUDECODE']) delete process.env[name];
    ctx.github = fakeGitHub();
    const github = await ctx.github.listen();
    const port = await freePort();
    Object.assign(process.env, {
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_USER_TYPES: path.join(tmp, 'types'),
      OPEN_ARTIFACTS_INSTALLED_TYPES: ctx.installed,
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'),
      OPEN_ARTIFACTS_PORT: String(port),
      OPEN_ARTIFACTS_OFFICIAL_SITE_URL: `http://127.0.0.1:${await freePort()}`,
      OPEN_ARTIFACTS_GITHUB_API: `${github}/api`,
      OPEN_ARTIFACTS_GITHUB_RAW: `${github}/raw`,
    });
    ctx.env = { ...process.env };
    for (const name of ['NODE_TEST_CONTEXT', 'NODE_OPTIONS']) delete ctx.env[name];
    await build(ctx.official);
    await build(ctx.team);
    ctx.github.push(OFFICIAL_REPO, ctx.official);
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({ port, idleMs: 0, quiet: true, browse: null, harnessCli: async () => [] });
    // The window is a side panel's from the start: the page is laid out narrow on its first paint.
    ctx.browser = await launch({ width: 420, height: 860 });
    // A few artifacts and a folder, made as the page makes them.
    const page = await ctx.browser.load(`${ctx.daemon.origin}/`, { ignore: IGNORE, timeout: 40000 });
    try {
      ctx.made = await page.evaluate(`(async () => {
        const call = async (name, body) => {
          const response = await fetch('/api/open-artifacts.' + name, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
          if (!response.ok) throw new Error(name + ': ' + response.status + ' ' + await response.text());
          return response.json();
        };
        const made = {};
        for (const [type, title] of [['whiteboard', 'Q1 roadmap'], ['docs', 'What a sourdough starter does, and why it takes a week to wake'], ['slides', 'Retries without regret']]) {
          made[title] = (await call('artifacts.create', { type, title })).id;
          await new Promise((done) => setTimeout(done, 30));
        }
        made.folder = (await call('folders.create', { name: 'Talks', parentId: null })).folder.id;
        return made;
      })()`);
    } finally {
      await page.close();
    }
  });

  after(async () => {
    await ctx.browser?.close();
    await ctx.daemon?.close();
    await ctx.github?.close();
    removeTmp();
  });

  it('at 420 px: a bar, New chips, the official templates as rows, and Recent', T, async () => {
    const page = await home(ctx.browser, 420);
    try {
      assert.equal(await page.evaluate("document.querySelector('[data-testid=open-artifacts-page]').dataset.narrow"), 'true');
      // The bar: the title, search and settings; no tabs, no tiles, no wide row of templates.
      assert.equal(await text(page, '[data-testid=narrow-bar] h1'), 'Open Artifacts');
      assert.ok(await page.evaluate("!!document.querySelector('[data-testid=narrow-bar] [data-testid=narrow-search]') && !!document.querySelector('[data-testid=narrow-bar] [data-testid=narrow-settings]')"), 'no search or settings in the bar');
      assert.equal(await page.evaluate("document.querySelectorAll('.oa-tabbar, [data-testid=tab-artifacts], [data-testid=home-templates]').length"), 0);
      const bar = await page.evaluate(boxOf('[data-testid=narrow-bar]'));
      assert.ok(bar.y === 0 && bar.h >= 48 && bar.h <= 50, `the bar is not 48 px at the top: ${JSON.stringify(bar)}`);
      // New: the types made (Docs, Slides, Whiteboard) and Sheets, in their order, then More….
      assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[data-testid=narrow-new-chip]')].map(c => c.dataset.type)"), ['docs', 'slides', 'sheets', 'whiteboard']);
      assert.equal(await text(page, '[data-testid=narrow-new-more]'), 'More…');
      // The templates (none installed here: the official ones): four rows, each with its picture, Official, one line and Use.
      assert.equal(await text(page, '[data-testid=narrow-templates] .oa-nsection-title'), 'Templates');
      assert.equal(await text(page, '[data-testid=narrow-templates-all]'), 'All templates ›');
      const rows = await page.evaluate(`[...document.querySelectorAll('[data-testid=narrow-template]')].map(r => ({
        name: r.querySelector('.oa-ntemplate-name [dir]').textContent,
        official: r.querySelector('[data-testid=template-official]')?.textContent ?? null,
        pic: !!r.querySelector('.oa-ntemplate-pic img, .oa-ntemplate-pic .oa-shelf-art'),
        use: r.querySelector('[data-testid=template-use]')?.textContent ?? null,
        lineHeight: Math.round(r.querySelector('.oa-ntemplate-line').getBoundingClientRect().height),
        clipped: r.querySelector('.oa-ntemplate-line').scrollWidth > r.querySelector('.oa-ntemplate-line').clientWidth,
      }))`);
      assert.equal(rows.length, 4, JSON.stringify(rows));
      assert.deepEqual(rows.map((r) => r.name).sort(), ['Book cards', 'Podcast guide', 'Talk brief', 'Tech talk slides']);
      for (const row of rows) {
        assert.deepEqual([row.official, row.pic, row.use], ['Official', true, 'Use'], row.name);
        assert.ok(row.lineHeight <= 18, `${row.name}: its line is more than one line (${row.lineHeight} px)`);
      }
      assert.ok(rows.find((r) => r.name === 'Tech talk slides').clipped, 'the long line is not cut to one line');
      // Recent: the artifacts changed last, the newest first, each with its type and when.
      assert.equal(await text(page, '[data-testid=narrow-recent] .oa-nsection-title'), 'Recent');
      assert.equal(await text(page, '[data-testid=narrow-all-open]'), 'All artifacts ›');
      const recent = await page.evaluate("[...document.querySelectorAll('[data-testid=narrow-recent-row]')].map(r => [r.querySelector('.oa-nrow-name').textContent, r.querySelector('.oa-nrow-meta').textContent, r.dataset.type])");
      assert.deepEqual(recent, [
        ['Retries without regret', 'Slides · now', 'slides'],
        ['What a sourdough starter does, and why it takes a week to wake', 'Docs · now', 'docs'],
        ['Q1 roadmap', 'Whiteboard · now', 'whiteboard'],
      ]);
      assert.ok(await page.evaluate("[...document.querySelectorAll('.oa-nrow-name')][1].scrollWidth > [...document.querySelectorAll('.oa-nrow-name')][1].clientWidth"), 'the long title is not cut to one line');
      await fits(page, 'the narrow home');
      await shots(page, 'narrow-home-420.png');
      // More… is the New menu: every type, a folder, and nothing else to learn.
      await clickOn(page, '[data-testid=narrow-new-more]');
      assert.ok(await page.waitFor("document.querySelectorAll('[role=menu] [data-type]').length >= 8", 5000), 'More… did not open the New menu');
      assert.ok(await page.evaluate("!!document.querySelector('[role=menu] [data-testid=new-folder]')"), 'no New folder in the menu');
      await page.press('Escape');
      assert.ok(await page.waitFor("!document.querySelector('[role=menu]')", 5000));
      // A row opens the artifact, as a card does on the wide page: on this host its page, in the same tab.
      await clickOn(page, `[data-testid=narrow-recent-row][data-artifact="${ctx.made['Q1 roadmap']}"]`);
      assert.ok(await page.waitFor(`location.pathname.includes(${JSON.stringify(ctx.made['Q1 roadmap'])})`, 20000), `Recent did not open the artifact: ${await page.evaluate('location.href')}`);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('All artifacts ›, search, a folder and Settings each have a way back to the home', T, async () => {
    const page = await home(ctx.browser, 420);
    try {
      // The whole library: back, its title, search, filter, layout and New; the folder and every artifact.
      await clickOn(page, '[data-testid=narrow-all-open]');
      assert.ok(await page.waitFor("document.querySelector('[data-testid=narrow-title]')?.textContent === 'All artifacts'", 5000), 'All artifacts › did not open the library');
      assert.equal(await page.evaluate("document.activeElement?.matches('[data-testid=narrow-bar] h1')"), true, 'the keyboard is not on the title');
      assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[data-testid=narrow-bar] .oa-tools .oa-tool')].map(b => b.getAttribute('aria-label'))"), ['Search artifacts', 'Sort and filter', 'List view', 'New']);
      assert.ok(await page.waitFor("!!document.querySelector('[data-folder-card]') && document.querySelectorAll('[data-artifact]').length === 3", 5000), 'the library does not list the folder and the three artifacts');
      await fits(page, 'the whole library');
      await shots(page, 'narrow-all-420.png');
      await clickOn(page, '[data-testid=narrow-back]');
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=narrow-home]')", 5000), 'back did not go home');

      // Search, from the bar: the library with the box under it, the keyboard in it.
      await clickOn(page, '[data-testid=narrow-search]');
      assert.ok(await page.waitFor("document.activeElement?.matches('.oa-nsearch input[type=search]')", 5000), 'the search box does not have the keyboard');
      await page.type('sourdough');
      assert.ok(await page.waitFor("document.querySelectorAll('[data-artifact]').length === 1", 5000), 'the search does not find the one artifact');
      await fits(page, 'a search');
      await shots(page, 'narrow-search-420.png');
      await clickOn(page, '[data-testid=narrow-back]');
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=narrow-home]')", 5000));
      // Back put the search away.
      await clickOn(page, '[data-testid=narrow-all-open]');
      assert.ok(await page.waitFor("document.querySelectorAll('[data-artifact]').length === 3 && !document.querySelector('.oa-nsearch')", 5000), 'the search is still on');

      // A folder: its own page; its path's first step is the library again.
      await clickOn(page, '[data-folder-card] button.oa-folder-card');
      assert.ok(await page.waitFor("document.querySelector('[data-testid=folder-title]')?.textContent === 'Talks'", 5000), 'the folder did not open');
      await fits(page, "a folder's page");
      await clickOn(page, '.oa-path .oa-crumb-link[data-move-to=""]');
      assert.ok(await page.waitFor("document.querySelector('[data-testid=narrow-title]')?.textContent === 'All artifacts'", 5000), "the folder's path does not go back to the library");
      await clickOn(page, '[data-testid=narrow-back]');

      // Settings: under its bar; back comes home.
      await clickOn(page, '[data-testid=narrow-settings]');
      assert.ok(await page.waitFor("document.querySelector('[data-testid=narrow-title]')?.textContent === 'Settings' && !!document.querySelector('[data-testid=settings-view]')", 5000), 'Settings did not open');
      await fits(page, 'Settings');
      await shots(page, 'narrow-settings-420.png');
      await clickOn(page, '[data-testid=narrow-back]');
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=narrow-home]')", 5000), 'back from Settings did not go home');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("Use on an official template opens install-and-start over the whole panel; the installed one's start form does too", T, async () => {
    let page = await home(ctx.browser, 420);
    try {
      await clickOn(page, `${BRIEF_ROW} [data-testid=template-use]`);
      await whole(page, 'template-start-install');
      const install = '[data-testid=template-start-install]';
      // The bar: back, the name and Official; then its picture, what it is and what it is based on, the fields and the
      // prompt they make, and at the foot what starting installs, who takes the work and the one button.
      assert.equal(await text(page, `${install} .oa-pbar h2`), 'Talk brief');
      assert.equal(await text(page, `${install} .oa-pbar [data-testid=template-official]`), 'Official');
      assert.ok(await page.evaluate(`!!document.querySelector('${install} .oa-pbody .oa-ppic :is(img, .oa-gcard-art)')`), 'no picture');
      assert.equal(await text(page, `${install} [data-testid=panel-line]`), 'Give your material, get a one-page brief for the talk.');
      assert.deepEqual(await texts(page, `${install} .oa-gtags .oa-gtype`), ['Docs']);
      assert.ok(await page.evaluate(`!!document.querySelector('${install} .oa-pfoot [data-testid=template-start-banner]') && !!document.querySelector('${install} .oa-pbody textarea[data-input=material]')`), 'no banner or fields');
      assert.ok(await page.evaluate(`!!document.querySelector('${install} .oa-pbody [data-testid=start-prompt-text]')`), 'no prompt');
      const button = await page.evaluate(boxOf(`${install} .oa-pfoot [data-testid=template-start-submit]`));
      const target = await page.evaluate(boxOf(`${install} .oa-pfoot [data-testid=start-target]`));
      assert.ok(button.w >= button.W - 44 && button.h >= 40 && target.h >= 40, `the footer: ${JSON.stringify([target, button])}`);
      // The keyboard starts in the first field, not on back.
      assert.equal(await page.evaluate('document.activeElement?.dataset.input'), 'material');
      await fits(page, 'install-and-start');
      await shots(page, 'narrow-use-420.png');
      // Back: nothing installed, home again.
      await back(page, 'template-start-install');
      assert.equal(installedVersion('talk-brief'), null);
      assert.ok(await page.evaluate("!!document.querySelector('[data-testid=narrow-home]')"));

      // Filled in and started: it installs, makes the artifact and shows it.
      await clickOn(page, `${BRIEF_ROW} [data-testid=template-use]`);
      await whole(page, 'template-start-install');
      await clickOn(page, `${install} textarea[data-input=material]`);
      await page.type('Moving our builds to a shared cache');
      await clickOn(page, `${install} [data-testid=template-start-submit]`);
      assert.ok(await page.waitFor("location.pathname.startsWith('/a/')", 30000), `not on the artifact's page: ${await page.evaluate("location.href + ' ' + (document.querySelector('[role=alert]')?.textContent ?? '')")}`);
      assert.equal(installedVersion('talk-brief'), '1.0.0');
      assert.deepEqual(page.problems, []);
      await page.close();

      // Installed now: its Use opens its start form, over the whole panel, with the template's picture and Official.
      page = await home(ctx.browser, 420);
      await clickOn(page, `${BRIEF_ROW} [data-testid=template-use]`);
      await whole(page, 'start-dialog');
      const start = '[data-testid=start-dialog]';
      assert.equal(await text(page, `${start} .oa-pbar h2`), 'Talk brief');
      assert.equal(await text(page, `${start} .oa-pbar [data-testid=template-official]`), 'Official');
      assert.ok(await page.evaluate(`!!document.querySelector('${start} .oa-ppic img')`), "no picture of the template's");
      assert.equal(await text(page, `${start} [data-testid=panel-line]`), 'Give your material, get a one-page brief for the talk.');
      assert.deepEqual(await texts(page, `${start} .oa-gtags .oa-gtype`), ['Docs']);
      assert.ok(await page.evaluate(`!!document.querySelector('${start} .oa-pfoot [data-testid=start-target]') && !!document.querySelector('${start} .oa-pfoot [data-testid=start-submit]')`), 'no target or button at the foot');
      assert.equal(await page.evaluate("document.activeElement?.matches('[data-panel-back]')"), false, 'the keyboard is on back');
      await fits(page, 'the start form');
      await shots(page, 'narrow-start-420.png');
      await back(page, 'start-dialog');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("Templates, a template's details, a third party's confirmation and adding a marketplace fit the panel", T, async () => {
    const page = await home(ctx.browser, 420);
    try {
      await clickOn(page, '[data-testid=narrow-templates-all]');
      assert.ok(await page.waitFor("document.querySelector('[data-testid=narrow-title]')?.textContent === 'Templates' && document.querySelectorAll('[data-testid=gallery-cards] [data-testid=template-card]').length === 6", 15000), 'Templates did not open with its six cards');
      // One column of cards.
      assert.equal(await page.evaluate("new Set([...document.querySelectorAll('[data-testid=gallery-cards] .oa-gcard')].map(c => Math.round(c.getBoundingClientRect().left))).size"), 1, 'the cards are not one column');
      await fits(page, 'Templates');
      await shots(page, 'narrow-templates-420.png');
      // At its end the marketplaces' rows, their buttons in sight.
      await page.evaluate("document.querySelector('[data-testid=gallery-markets]').scrollIntoView({ block: 'end' })");
      await settle(page);
      assert.equal(await page.evaluate("document.querySelectorAll('[data-testid=market-row]').length"), 2);
      await fits(page, "Templates' marketplaces");
      await shots(page, 'narrow-marketplaces-420.png');

      // Add a marketplace: the whole panel, back instead of Cancel, Add marketplace at the foot.
      await clickOn(page, '[data-testid=market-add-open]');
      await whole(page, 'gallery-add-dialog');
      assert.equal(await text(page, '[data-testid=gallery-add-dialog] .oa-pbar h2'), 'Add a template marketplace');
      assert.ok(await page.evaluate("!document.querySelector('[data-testid=market-add-cancel]') && !!document.querySelector('[data-testid=gallery-add-dialog] .oa-gadd-foot [data-testid=market-add-submit]')"), 'not back and Add marketplace');
      assert.equal(await page.evaluate('document.activeElement?.dataset.testid'), 'market-add-source');
      await page.type('https://github.com/someone-with-a-long-name/a-repository-with-an-even-longer-name/tree/main/templates/of/many/kinds');
      await fits(page, 'adding a marketplace');
      await shots(page, 'narrow-add-420.png');
      await back(page, 'gallery-add-dialog');

      // A third party's Use: what it would install, over the whole panel; back cancels it.
      await clickOn(page, '[data-testid=template-card][data-gallery-card^="memo@"] [data-testid=template-use]');
      await whole(page, 'template-confirm-dialog');
      assert.ok(await page.waitFor("document.querySelector('[data-testid=template-confirm]')?.dataset.state === 'ready'", 15000), 'the confirmation did not read the template');
      assert.deepEqual(await texts(page, '[data-testid=template-confirm-dialog] .oa-pfoot .oa-btn'), ['Install only', 'Install and use']);
      await fits(page, "a third party's confirmation");
      await shots(page, 'narrow-confirm-420.png');
      await back(page, 'template-confirm-dialog');
      assert.equal(installedVersion('memo'), null);

      // A template's details, from its form: the bar names it; its buttons at the foot.
      await clickOn(page, '[data-testid=template-card][data-gallery-card^="tech-talk@"] [data-testid=template-use]');
      await whole(page, 'template-start-install');
      await clickOn(page, '[data-testid=template-start-install] [data-testid=start-details]');
      await whole(page, 'gallery-detail');
      assert.equal(await text(page, '[data-testid=gallery-detail] .oa-pbar h2'), 'Tech talk slides');
      assert.ok(await page.evaluate("!!document.querySelector('[data-testid=gallery-detail] .oa-pfoot [data-testid=gallery-start]') && !document.querySelector('[data-testid=gallery-detail-close]')"), 'no Use at the foot, or a close button still');
      // Use this template across the foot, Install under it; none beside the name.
      assert.deepEqual(await texts(page, '[data-testid=gallery-detail] .oa-pfoot [data-testid=gallery-detail-actions] .oa-btn'), ['Use this template', 'Install']);
      assert.equal(await page.evaluate("!!document.querySelector('[data-testid=gallery-detail] .oa-gdetail-head')"), false, 'buttons beside the name too');
      const foot = await page.evaluate(`(() => {
        const box = s => document.querySelector(s).getBoundingClientRect();
        const [use, install, row] = [box('.oa-pfoot [data-testid=gallery-start]'), box('.oa-pfoot [data-testid=gallery-install]'), box('.oa-pfoot [data-testid=gallery-detail-actions]')];
        return { across: Math.round(row.width - use.width), under: install.top >= use.bottom };
      })()`);
      assert.ok(foot.across <= 1 && foot.under, `Use is not across the foot with Install under it: ${JSON.stringify(foot)}`);
      await fits(page, "a template's details");
      await shots(page, 'narrow-detail-420.png');
      await back(page, 'gallery-detail');
      // Still in Templates; back from there goes home.
      assert.equal(await text(page, '[data-testid=narrow-title]'), 'Templates');
      await clickOn(page, '[data-testid=narrow-back]');
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=narrow-home]')", 5000), 'back from Templates did not go home');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('at 360 px, light and dark: the home, Templates, adding a marketplace and install-and-start fit', T, async () => {
    const page = await home(ctx.browser, 360, 780);
    try {
      assert.equal(await page.evaluate("document.querySelectorAll('[data-testid=narrow-new-chip]').length"), 4);
      assert.equal(await page.evaluate("document.querySelectorAll('[data-testid=narrow-template] [data-testid=template-use]').length"), 4);
      assert.equal(await page.evaluate("document.querySelectorAll('[data-testid=narrow-recent-row]').length"), 4, 'the talk brief made earlier is not in Recent');
      for (const scheme of ['light', 'dark']) {
        if (scheme === 'dark') {
          await page.colorScheme('dark');
          assert.ok(await page.waitFor("getComputedStyle(document.querySelector('.oa-page')).backgroundColor !== 'rgb(255, 255, 255)'", 5000), 'no dark look');
        }
        await page.evaluate("document.querySelector('.oa-scroll').scrollTop = 0");
        await fits(page, `the home at 360 px (${scheme})`);
        await shots(page, `narrow-home-360-${scheme}.png`);
        await clickOn(page, '[data-testid=narrow-template][data-gallery-card^="tech-talk@"] [data-testid=template-use]');
        await whole(page, 'template-start-install');
        await fits(page, `install-and-start at 360 px (${scheme})`);
        await shots(page, `narrow-use-360-${scheme}.png`);
        await back(page, 'template-start-install');
        await clickOn(page, '[data-testid=narrow-templates-all]');
        assert.ok(await page.waitFor("document.querySelectorAll('[data-testid=gallery-cards] [data-testid=template-card]').length === 6", 15000));
        await fits(page, `Templates at 360 px (${scheme})`);
        await shots(page, `narrow-templates-360-${scheme}.png`);
        await page.evaluate("document.querySelector('[data-testid=gallery-markets]').scrollIntoView({ block: 'end' })");
        await settle(page);
        await fits(page, `the marketplaces at 360 px (${scheme})`);
        await clickOn(page, '[data-testid=market-add-open]');
        await whole(page, 'gallery-add-dialog');
        await fits(page, `adding a marketplace at 360 px (${scheme})`);
        await shots(page, `narrow-add-360-${scheme}.png`);
        await back(page, 'gallery-add-dialog');
        await clickOn(page, '[data-testid=narrow-back]');
        assert.ok(await page.waitFor("!!document.querySelector('[data-testid=narrow-home]')", 5000));
      }
      // The wide pictures, dark, at 420.
      await panel(page, 420);
      await page.evaluate("document.querySelector('.oa-scroll').scrollTop = 0");
      await shots(page, 'narrow-home-420-dark.png');
      await clickOn(page, `${BRIEF_ROW} [data-testid=template-use]`);
      await whole(page, 'start-dialog');
      await shots(page, 'narrow-start-420-dark.png');
      await back(page, 'start-dialog');
      await page.colorScheme('');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('wide, the templates are one line: more than fit scroll, and ‹ and › move it on and back', T, async () => {
    const page = await home(ctx.browser, 420);
    try {
      await panel(page, 700);
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=home-templates] [data-testid=template-card]')", 5000), 'no line of templates at 700 px');
      const shelf = "document.querySelector('.oa-shelf-scroll')";
      // Five templates (the official ones, one perhaps installed by now), fewer than fit: one line all the same, its far edge fading.
      const row = await page.evaluate(`(() => {
        const cards = [...document.querySelectorAll('[data-testid=home-templates] .oa-shelf-row > li')];
        return { height: Math.round(document.querySelector('[data-testid=home-templates]').getBoundingClientRect().height), tops: [...new Set(cards.map(c => Math.round(c.getBoundingClientRect().top)))].length, count: cards.length, end: ${shelf}.dataset.moreEnd };
      })()`);
      assert.deepEqual([row.count, row.tops, row.end], [5, 1, 'true'], JSON.stringify(row));
      assert.ok(row.height <= 40, `the line is ${row.height}px high`);
      assert.equal(await page.evaluate("document.querySelector('[data-testid=home-templates-back]')?.disabled"), true, '‹ is not off at the start');
      await shots(page, 'home-shelf-700.png');
      // › : on, until the last one is whole and there is nothing more.
      for (let i = 0; i < 6 && (await page.evaluate(`${shelf}.dataset.moreEnd`)) === 'true'; i++) {
        const from = await page.evaluate(`${shelf}.scrollLeft`);
        await clickOn(page, '[data-testid=home-templates-on]');
        assert.ok(await page.waitFor(`${shelf}.scrollLeft > ${from}`, 5000), '› did not move the line');
        await new Promise((done) => setTimeout(done, 400));
      }
      assert.equal(await page.evaluate("document.querySelector('[data-testid=home-templates-on]').disabled"), true, '› is not off at the end');
      assert.ok(await page.evaluate(`document.querySelector('.oa-shelf-row > li:last-child').getBoundingClientRect().right <= ${shelf}.getBoundingClientRect().right + 1`), 'the last one is cut off');
      assert.equal(await page.evaluate(`${shelf}.dataset.moreStart`), 'true');
      for (let i = 0; i < 6 && (await page.evaluate(`${shelf}.dataset.moreStart`)) === 'true'; i++) {
        await clickOn(page, '[data-testid=home-templates-back]');
        await new Promise((done) => setTimeout(done, 400));
      }
      assert.ok(await page.waitFor(`${shelf}.scrollLeft === 0`, 5000), '‹ did not move it back');
      await page.colorScheme('dark');
      assert.ok(await page.waitFor("getComputedStyle(document.querySelector('.oa-page')).backgroundColor !== 'rgb(255, 255, 255)'", 5000), 'no dark look');
      await shots(page, 'home-shelf-700-dark.png');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("follows the page's own width: 600 px is wide, 599 px narrow, and back", T, async () => {
    const page = await home(ctx.browser, 420);
    try {
      const narrow = "document.querySelector('[data-testid=open-artifacts-page]').dataset.narrow === 'true'";
      const wide = "!document.querySelector('[data-testid=open-artifacts-page]').dataset.narrow && !!document.querySelector('[data-testid=tab-artifacts]') && !document.querySelector('[data-testid=narrow-bar]')";
      await panel(page, 1024);
      assert.ok(await page.waitFor(`${wide} && !!document.querySelector('[data-testid=home-templates]')`, 5000), 'not the wide page at 1024 px');
      await panel(page, 600);
      assert.ok(await page.waitFor(wide, 5000), 'not the wide page at 600 px');
      await fits(page, 'the wide page at 600 px');
      await panel(page, 599);
      assert.ok(await page.waitFor(`${narrow} && !!document.querySelector('[data-testid=narrow-home]')`, 5000), 'not narrow at 599 px');
      // A dialog open as the width changes lays itself out again.
      await clickOn(page, `${BRIEF_ROW} [data-testid=template-use]`);
      await whole(page, 'start-dialog');
      await panel(page, 800);
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=start-dialog]:not([data-panel])') && !document.querySelector('[data-testid=start-dialog] .oa-pbar')", 5000), 'the start form did not float again on a wide page');
      await page.press('Escape');
      assert.ok(await page.waitFor("!document.querySelector('[data-testid=start-dialog]')", 5000));
      await panel(page, 420);
      assert.ok(await page.waitFor(narrow, 5000));
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('in Chinese, light and dark, at 420 and 360 px', T, async () => {
    const browser = await launch({ width: 420, height: 860, args: ['--lang=zh-CN', '--accept-lang=zh-CN'] });
    const page = await home(browser, 420);
    try {
      assert.equal(await text(page, '[data-testid=narrow-bar] h1'), 'Open Artifacts');
      assert.equal(await text(page, '[data-testid=narrow-new] .oa-nsection-title'), '新建');
      assert.equal(await text(page, '[data-testid=narrow-new-more]'), '更多…');
      assert.equal(await text(page, '[data-testid=narrow-templates] .oa-nsection-title'), '模板');
      assert.equal(await text(page, '[data-testid=narrow-templates-all]'), '全部模板 ›');
      assert.equal(await text(page, '[data-testid=narrow-recent] .oa-nsection-title'), '最近');
      assert.equal(await text(page, '[data-testid=narrow-all-open]'), '全部作品 ›');
      assert.deepEqual([...new Set(await texts(page, '[data-testid=narrow-template] [data-testid=template-official]'))], ['官方']);
      assert.deepEqual([...new Set(await texts(page, '[data-testid=narrow-template] [data-testid=template-use]'))], ['使用']);
      assert.equal(await page.evaluate("document.querySelector('[data-testid=narrow-search]').getAttribute('aria-label')"), '搜索作品');
      await clickOn(page, '[data-testid=narrow-template][data-gallery-card^="tech-talk@"] [data-testid=template-use]');
      await whole(page, 'template-start-install');
      assert.deepEqual(await texts(page, '[data-testid=template-start-install] .oa-gtags .oa-gtype'), ['幻灯片']);
      assert.equal(await page.evaluate("document.querySelector('[data-testid=template-start-install] [data-testid=panel-back]').getAttribute('aria-label')"), '返回');
      await back(page, 'template-start-install');
      for (const width of [420, 360]) {
        await panel(page, width, width === 420 ? 860 : 780);
        for (const scheme of ['light', 'dark']) {
          await page.colorScheme(scheme === 'dark' ? 'dark' : '');
          await settle(page);
          await page.evaluate("document.querySelector('.oa-scroll').scrollTop = 0");
          await fits(page, `the home in Chinese at ${width} px (${scheme})`);
          await shots(page, `narrow-zh-home-${width}-${scheme}.png`);
          await clickOn(page, `${BRIEF_ROW} [data-testid=template-use]`);
          await whole(page, 'start-dialog');
          assert.deepEqual(await texts(page, '[data-testid=start-dialog] .oa-gtags .oa-gtype'), ['文档']);
          await fits(page, `the start form in Chinese at ${width} px (${scheme})`);
          await shots(page, `narrow-zh-start-${width}-${scheme}.png`);
          await back(page, 'start-dialog');
          await clickOn(page, '[data-testid=narrow-templates-all]');
          assert.ok(await page.waitFor("document.querySelector('[data-testid=narrow-title]')?.textContent === '模板库' && document.querySelectorAll('[data-testid=gallery-cards] [data-testid=template-card]').length === 6", 15000), 'Templates did not open in Chinese');
          await fits(page, `Templates in Chinese at ${width} px (${scheme})`);
          await shots(page, `narrow-zh-templates-${width}-${scheme}.png`);
          await clickOn(page, '[data-testid=market-add-open]');
          await whole(page, 'gallery-add-dialog');
          await fits(page, `adding a marketplace in Chinese at ${width} px (${scheme})`);
          await shots(page, `narrow-zh-add-${width}-${scheme}.png`);
          await back(page, 'gallery-add-dialog');
          await clickOn(page, '[data-testid=narrow-back]');
          assert.ok(await page.waitFor("!!document.querySelector('[data-testid=narrow-home]')", 5000));
        }
      }
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
      await browser.close();
    }
  });
});
