// Library folders on the daemon's home page, in Chrome, with no agent: a real daemon (`open-artifacts daemon run`, from
// source, a temporary OPEN_ARTIFACTS_HOME and HOME on a free port), three pages made as an agent app makes them, and
// the person's mouse and keyboard. What the page did is read back from the daemon's own records.
//
//  (a) New folder, the New menu's (+) first item: a dialog whose input has the keyboard; Enter makes the folder, a
//      card on the home page.
//  (b) The card opens the folder's page (`#folder/<id>`, its name as the heading); New folder there, now after the
//      New menu's types, makes a folder inside it.
//  (c) An artifact's menu, Move to: the folders as a submenu; one moves it there, off the home page and onto the
//      folder's.
//  (d) A folder's menu, Move to…: a dialog where the folder itself and the folders inside it are off; another one
//      takes it.
//  (e) An artifact dragged with the real mouse (Chrome's own drag and drop) onto a folder's card is moved into it,
//      no card showing its hover buttons on the way; dropped on the page, nowhere in particular, it stays, and the
//      page's link import does not open.
//  (f) On a folder's page, an artifact dragged onto "Artifacts" in the path above the heading leaves the folder.
//  (g) Rename and Pin from the folder's menu (the path's current folder, and the card's More).
//  (h) A search is flat: matching folders and artifacts from every folder, each saying the folder it is in.
//  (i) `#folder/<id>` opened directly shows that folder; Back goes to the page before.
//  (j) Deleting a folder that holds things moves them up to the folder it was in.
//  A folder's card is as tall as an artifact's beside it, in the light theme and the dark.
//
// `OA_E2E_SHOTS=<folder>` saves screenshots of the home page, a folder's page, the Move to submenu, a drag and the dark
// theme.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createHarness } from '@openartifactsai/harness-kit';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const CLI = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
const T = { timeout: 90000 };
const IGNORE = [/favicon\.ico/];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const idOf = url => url.slice('open-artifacts://artifact/'.length);
const shots = screenshots();
const q = selector => `document.querySelector(${JSON.stringify(selector)})`;
/** The heading's New button (+). */
const NEW = '.oa-tools .oa-tool[aria-label=New]';
/** The home page is on screen, its tiles and artifacts drawn. */
const HOME = `!!document.querySelector('.oa-tile[data-type]') && !!document.querySelector('[data-artifact]')`;
const NAME_DIALOG = '[data-testid=folder-name-dialog]';
const MOVE_DIALOG = '[data-testid=folder-move-dialog]';
const DELETE_DIALOG = '[data-testid=folder-delete-dialog]';
const IMPORT_DIALOG = '[data-testid=import-link-dialog]';
const TITLE = '[data-testid=folder-title]';
const card = id => `[data-artifact="${id}"]`;
const folderCard = id => `[data-folder-card="${id}"]`;

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  if (!fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'home', 'library', 'index.html'))) return 'the home page is not built (npm run build)';
  return false;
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

describe('library folders on the home page', { skip: skip() }, () => {
  const ctx = {};
  /** The ids of what the cases make, by name. */
  const ids = {};

  before(async () => {
    const root = tmpDir('library-folders');
    ctx.root = root;
    ctx.home = path.join(root, 'oa-home');
    ctx.workspace = path.join(root, 'work');
    const userHome = path.join(root, 'user-home');
    for (const dir of [ctx.workspace, userHome, ctx.home]) fs.mkdirSync(dir, { recursive: true });
    ctx.env = {
      ...process.env,
      HOME: userHome,
      USERPROFILE: userHome,
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_USER_TYPES: path.join(root, 'types'),
      OPEN_ARTIFACTS_INSTALLED_TYPES: path.join(root, 'installed-types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(root, 'servers'),
      OPEN_ARTIFACTS_BROWSER: 'none',
      OPEN_ARTIFACTS_IDLE_MS: '0',
    };
    for (const key of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_DAEMON_BIN']) delete ctx.env[key];
    const port = await freePort();
    assert.notEqual(port, 4800);
    ctx.daemonOut = '';
    ctx.daemon = spawn(process.execPath, [CLI, 'daemon', 'run', '--port', String(port)], { env: ctx.env, cwd: ctx.workspace, stdio: ['ignore', 'pipe', 'pipe'] });
    ctx.daemon.stdout.on('data', chunk => (ctx.daemonOut += chunk));
    ctx.daemon.stderr.on('data', chunk => (ctx.daemonOut += chunk));
    ctx.exited = new Promise(resolve => ctx.daemon.once('exit', resolve));
    ctx.kill = () => ctx.daemon.exitCode === null && ctx.daemon.kill('SIGKILL');
    process.on('exit', ctx.kill);
    assert.ok(await until(() => fs.existsSync(path.join(ctx.home, 'daemon.json')), 30000), `the daemon did not start:\n${ctx.daemonOut}`);
    ctx.state = JSON.parse(fs.readFileSync(path.join(ctx.home, 'daemon.json'), 'utf8'));

    // Three pages, made as an agent app makes them.
    ctx.host = await createHarness({ harness: 'library-folders-e2e', agentName: 'Maker', home: ctx.home, autoStart: false, caps: { tools: 'native', library: 'own' }, wake: () => 'queued' });
    await ctx.host.ready();
    const caller = { session: 'maker-1', workspace: ctx.workspace };
    await ctx.host.attach({ ...caller, title: 'Maker chat', status: 'idle' });
    for (const [key, title] of [['alpha', 'Alpha notes'], ['beta', 'Beta plan'], ['gamma', 'Gamma deck']]) {
      const made = await ctx.host.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title, open: 'never' }, caller);
      assert.equal(made.error, undefined, JSON.stringify(made.error));
      const html = `<!doctype html><title>${title}</title><h1>${title}</h1><p>What it says.</p>\n`;
      const wrote = await ctx.host.call('Artifact', { action: 'publish', url: made.url, files: { 'index.html': html } }, caller);
      assert.equal(wrote.error, undefined, JSON.stringify(wrote.error));
      ids[key] = idOf(made.url);
    }
    ctx.browser = await launch({ width: 1280, height: 860 });
  });

  after(async () => {
    await ctx.browser?.close();
    ctx.host?.close();
    if (ctx.daemon && ctx.daemon.exitCode === null) {
      ctx.daemon.kill('SIGTERM');
      await Promise.race([ctx.exited, sleep(10000)]);
    }
    ctx.kill?.();
    if (ctx.kill) process.off('exit', ctx.kill);
    removeTmp(ctx.root);
  });

  const api = async (route, body) => {
    const response = await fetch(`${ctx.state.url}/api/open-artifacts.${route}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${ctx.state.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const answer = await response.json();
    assert.ok(response.ok, `${route}: ${response.status} ${JSON.stringify(answer)}`);
    return answer;
  };
  /** Every folder the daemon keeps. */
  const folders = async () => (await api('folders')).folders;
  const folderNamed = async name => (await folders()).find(f => f.name === name);
  /** The folder an artifact is filed in, as the daemon says (null at the top level). */
  const filedIn = async id => (await api(`artifact?id=${encodeURIComponent(id)}`)).folderId ?? null;

  const loadHome = (hash = '') => ctx.browser.load(`${ctx.state.url}/${hash}`, { ready: HOME, ignore: IGNORE });
  const loadFolder = id => ctx.browser.load(`${ctx.state.url}/#folder/${id}`, { ready: `!!${q(TITLE)}`, ignore: IGNORE });

  /** The middle of the element `selector`, scrolled into view. */
  const middle = async (page, selector) => {
    assert.ok(await page.waitFor(`!!${q(selector)}`, 10000), `nothing matches ${selector}`);
    return page.evaluate(`(() => { const e = ${q(selector)}; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  };
  /** A real click in the middle of the element `selector`. */
  const clickOn = async (page, selector) => page.click(...(await middle(page, selector)));
  /** The mouse over a card, then a click on its More button (shown on hover). */
  const moreOf = async (page, item) => {
    await page.hover(...(await middle(page, item)));
    await clickOn(page, `${item} .oa-actions .oa-act[aria-haspopup=menu]`);
    assert.ok(await page.waitFor(`!!document.querySelector('.oa-menu')`, 5000), `the menu of ${item} opens`);
  };
  /** A folder's card and an artifact's in the grid's first row are as tall as each other. */
  const sameHeight = async page => {
    const heights = await page.evaluate(`({
      folder: document.querySelector('.oa-grid [data-folder-card]').getBoundingClientRect().height,
      artifact: document.querySelector('.oa-grid [data-artifact]').getBoundingClientRect().height,
    })`);
    assert.equal(heights.folder, heights.artifact, `the cards are as tall: ${JSON.stringify(heights)}`);
  };
  const selectAll = page => page.press('a', { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin', commands: ['selectAll'] });
  /** Names a folder in the open New folder or Rename dialog, with Enter. */
  const nameIt = async (page, name) => {
    assert.ok(await page.waitFor(`!!${q(NAME_DIALOG)} && document.activeElement === ${q(`${NAME_DIALOG} input`)}`, 5000), 'the name dialog is open, its input focused');
    await selectAll(page);
    await page.type(name);
    await page.press('Enter');
    assert.ok(await page.waitFor(`!${q(NAME_DIALOG)}`, 10000), 'the dialog closes');
  };

  it('(a) New folder in the New menu makes a folder on the home page', T, async () => {
    const page = await loadHome();
    try {
      assert.deepEqual(page.problems, []);
      await clickOn(page, NEW);
      assert.ok(await page.waitFor(`!!${q('.oa-menu [data-testid=new-folder]')}`, 5000), 'the New menu has New folder');
      assert.equal(await page.evaluate(`${q('.oa-menu [role=menuitem]')}.dataset.testid`), 'new-folder', 'first in the menu');
      await clickOn(page, '.oa-menu [data-testid=new-folder]');
      await nameIt(page, 'Research');
      const research = await folderNamed('Research');
      assert.ok(research, 'the daemon has the folder');
      assert.equal(research.parentId, null);
      ids.research = research.id;
      assert.ok(await page.waitFor(`!!${q(folderCard(research.id))}`, 10000), 'its card is on the home page');
      assert.equal(await page.evaluate(`${q(`${folderCard(research.id)} .oa-name`)}.textContent`), 'Research');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(b) the card opens the folder; New folder there makes one inside it', T, async () => {
    const page = await loadHome();
    try {
      await clickOn(page, `${folderCard(ids.research)} .oa-card`);
      assert.ok(await page.waitFor(`${q(TITLE)}?.textContent === 'Research'`, 10000), 'the folder page is open');
      assert.equal(await page.evaluate('location.hash'), `#folder/${ids.research}`);
      assert.ok(await page.waitFor(`!!${q('[data-testid=folder-empty]')}`, 5000), 'it says the folder is empty');
      await clickOn(page, NEW);
      assert.ok(await page.waitFor(`!!${q('.oa-menu [data-testid=new-folder]')}`, 5000));
      const items = await page.evaluate("[...document.querySelectorAll('.oa-menu [role=menuitem]')].map(b => b.dataset.testid ?? 'type')");
      assert.deepEqual(items.slice(-2), ['new-folder', 'import-link'], `after the types in a folder: ${JSON.stringify(items)}`);
      await clickOn(page, '.oa-menu [data-testid=new-folder]');
      await nameIt(page, 'Drafts');
      const drafts = await folderNamed('Drafts');
      assert.equal(drafts?.parentId, ids.research, 'made inside Research');
      ids.drafts = drafts.id;
      assert.ok(await page.waitFor(`!!${q(folderCard(drafts.id))}`, 10000), 'its card is on the folder page');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(c) Move to in an artifact\'s menu moves it into a folder', T, async () => {
    const page = await loadHome();
    try {
      await moreOf(page, card(ids.alpha));
      await clickOn(page, '.oa-menu [data-testid=move-to]');
      const item = `.oa-move-item[data-folder-id="${ids.research}"]`;
      assert.ok(await page.waitFor(`!!${q(item)}`, 5000), 'the submenu lists the folders');
      assert.equal(await page.evaluate(`${q('.oa-move-item[data-folder-id=""]')}.getAttribute('aria-checked')`), 'true', 'No folder is ticked');
      assert.equal(await page.evaluate(`!!${q(`.oa-move-item[data-folder-id="${ids.drafts}"]`)}`), true, 'folders inside folders too');
      await shots(page, 'folders-move-to.png');
      await clickOn(page, item);
      assert.ok(await page.waitFor(`!${q(card(ids.alpha))}`, 10000), 'gone from the home page');
      assert.ok(await until(async () => (await filedIn(ids.alpha)) === ids.research, 10000), 'the daemon files it in Research');
      assert.ok(await page.waitFor(`${q('[data-testid=folder-result-said]')}?.textContent.includes('Research')`, 5000), 'the move is said');
      await clickOn(page, `${folderCard(ids.research)} .oa-card`);
      assert.ok(await page.waitFor(`!!${q(card(ids.alpha))}`, 10000), 'on the folder page');
      await shots(page, 'folders-folder-page.png');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(d) Move to… moves a folder into another; itself and its folders are off', T, async () => {
    const made = await api('folders.create', { name: 'Archive', parentId: null });
    ids.archive = (made.folder ?? made).id;
    assert.ok(ids.archive);
    const page = await loadHome();
    try {
      await moreOf(page, folderCard(ids.research));
      await clickOn(page, '.oa-menu [data-act=move]');
      assert.ok(await page.waitFor(`!!${q(MOVE_DIALOG)}`, 5000), 'the dialog opens');
      const off = id => page.evaluate(`${q(`${MOVE_DIALOG} .oa-move-option[data-folder-id="${id}"]`)}?.getAttribute('aria-disabled')`);
      assert.equal(await off(ids.research), 'true', 'not into itself');
      assert.equal(await off(ids.drafts), 'true', 'not into a folder inside it');
      assert.equal(await off(ids.archive), 'false');
      assert.equal(await off(''), 'true', 'already at the top level');
      await clickOn(page, `${MOVE_DIALOG} .oa-move-option[data-folder-id="${ids.drafts}"]`);
      assert.ok(await page.waitFor(`!!${q(`${MOVE_DIALOG} [role=alert]`)}`, 5000), 'a place it cannot go says why');
      await clickOn(page, `${MOVE_DIALOG} .oa-move-option[data-folder-id="${ids.archive}"]`);
      await clickOn(page, `${MOVE_DIALOG} button[type=submit]`);
      assert.ok(await page.waitFor(`!${q(MOVE_DIALOG)} && !${q(folderCard(ids.research))}`, 10000), 'it leaves the home page');
      assert.ok(await until(async () => (await folderNamed('Research'))?.parentId === ids.archive, 10000), 'the daemon has it in Archive');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(e) an artifact dragged onto a folder\'s card moves into it; dropped elsewhere it stays, with no link import', T, async () => {
    const page = await loadHome();
    try {
      assert.ok(await page.waitFor(`!!${q(folderCard(ids.archive))}`, 10000));
      // Dropped on the heading: nothing is a place there, and the drag is the page's own, not a link.
      await page.dragDrop(await middle(page, `${card(ids.gamma)} .oa-card`), await middle(page, '.oa-heading h1'));
      await sleep(400);
      assert.equal(await page.evaluate(`!!${q(IMPORT_DIALOG)}`), false, 'no link import');
      assert.equal(await filedIn(ids.gamma), null, 'it stays');
      assert.equal(await page.evaluate(`!!${q(card(ids.gamma))}`), true);

      let seen = null;
      await page.dragDrop(await middle(page, `${card(ids.beta)} .oa-card`), await middle(page, folderCard(ids.archive)), {
        steps: 8,
        over: async () => {
          await page.waitFor(`${q(folderCard(ids.archive))}.dataset.drop === 'over'`, 2000);
          seen = await page.evaluate(`({
            drop: ${q(folderCard(ids.archive))}.dataset.drop,
            faded: ${q(card(ids.beta))}.dataset.faded ?? null,
            buttons: [...document.querySelectorAll('.oa-act')].filter(e => e.closest('[data-artifact], [data-folder-card]') && getComputedStyle(e).opacity !== '0').length,
          })`);
          await shots(page, 'folders-dragging.png');
        },
      });
      assert.deepEqual(seen, { drop: 'over', faded: 'true', buttons: 0 }, 'the folder shows it takes the drop, the card fades, no card shows its hover buttons');
      assert.ok(await until(async () => (await filedIn(ids.beta)) === ids.archive, 10000), 'the daemon files it in Archive');
      assert.ok(await page.waitFor(`!${q(card(ids.beta))}`, 10000), 'gone from the home page');
      assert.equal(await page.evaluate(`!!${q(IMPORT_DIALOG)}`), false, 'no link import');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(f) on a folder\'s page, an artifact dragged onto Artifacts in the path leaves the folder', T, async () => {
    const page = await loadFolder(ids.archive);
    try {
      assert.ok(await page.waitFor(`!!${q(card(ids.beta))}`, 10000));
      await page.dragDrop(await middle(page, `${card(ids.beta)} .oa-card`), await middle(page, '.oa-path .oa-crumb-link[data-move-to=""]'), { steps: 8 });
      assert.ok(await until(async () => (await filedIn(ids.beta)) === null, 10000), 'the daemon has it at the top level');
      assert.ok(await page.waitFor(`!${q(card(ids.beta))}`, 10000), 'gone from the folder page');
      assert.equal(await page.evaluate(`!!${q(IMPORT_DIALOG)}`), false);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(g) Rename from the path\'s menu, Pin from the card\'s', T, async () => {
    let page = await loadFolder(ids.archive);
    try {
      await clickOn(page, '[data-testid=folder-path-current]');
      await clickOn(page, '.oa-menu [data-act=rename]');
      await nameIt(page, 'Archive 2026');
      assert.ok(await page.waitFor(`${q(TITLE)}?.textContent === 'Archive 2026'`, 10000), 'the heading has the new name');
      assert.equal((await folders()).find(f => f.id === ids.archive)?.name, 'Archive 2026');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
    page = await loadHome();
    try {
      await moreOf(page, folderCard(ids.archive));
      await clickOn(page, '.oa-menu [data-act=pin]');
      assert.ok(await until(async () => (await folders()).find(f => f.id === ids.archive)?.pinned === true, 10000), 'the daemon has it pinned');
      assert.ok(await page.waitFor(`!!${q(`${folderCard(ids.archive)} .oa-act[data-static]`)}`, 5000), 'the card shows it is pinned');
      await sameHeight(page);
      await shots(page, 'folders-home.png');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(h) a search is flat: folders and artifacts from every folder, saying where they are', T, async () => {
    const page = await loadHome();
    try {
      await clickOn(page, '.oa-tools .oa-tool[aria-label="Search artifacts"]');
      assert.ok(await page.waitFor(`document.activeElement === ${q('.oa-search input')}`, 5000));
      await page.type('a');
      assert.ok(await page.waitFor(`!!${q('#oa-found-folders')}`, 5000), 'a Folders section');
      const found = await page.evaluate(`({
        folders: [...document.querySelectorAll('[data-folder-card] .oa-name')].map(e => e.textContent),
        artifacts: [...document.querySelectorAll('[data-artifact]')].map(e => e.dataset.artifact),
        alphaIn: document.querySelector(${JSON.stringify(`${card(ids.alpha)} .oa-place`)})?.textContent ?? null,
        draftsMeta: document.querySelector(${JSON.stringify(`${folderCard(ids.drafts)} .oa-meta`)})?.textContent ?? '',
      })`);
      assert.ok(found.folders.includes('Drafts') && found.folders.includes('Research'), `folders inside folders: ${JSON.stringify(found)}`);
      assert.ok(found.artifacts.includes(ids.alpha), 'an artifact inside a folder');
      assert.match(found.alphaIn ?? '', /Research/, 'it says the folder it is in');
      assert.match(found.draftsMeta, /Research/);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(i) #folder/<id> opens that folder; Back goes to the page before', T, async () => {
    const page = await loadFolder(ids.research);
    try {
      assert.equal(await page.evaluate(`${q(TITLE)}.textContent`), 'Research');
      const crumbs = await page.evaluate("[...document.querySelectorAll('.oa-path .oa-crumb-link')].map(e => e.textContent.trim())");
      assert.deepEqual(crumbs, ['Artifacts', 'Archive 2026', 'Research']);
      await clickOn(page, `${folderCard(ids.drafts)} .oa-card`);
      assert.ok(await page.waitFor(`${q(TITLE)}?.textContent === 'Drafts'`, 10000));
      assert.equal(await page.evaluate('location.hash'), `#folder/${ids.drafts}`);
      await page.evaluate('history.back()');
      assert.ok(await page.waitFor(`${q(TITLE)}?.textContent === 'Research'`, 10000), 'Back is Research again');
      await clickOn(page, '.oa-path .oa-crumb-link[data-move-to=""]');
      assert.ok(await page.waitFor(`!${q(TITLE)} && !!${q(NEW)}`, 10000), 'Artifacts is the home page');
      await page.evaluate('history.back()');
      assert.ok(await page.waitFor(`${q(TITLE)}?.textContent === 'Research'`, 10000), 'Back is the folder again');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(j) deleting a folder that holds things moves them up to the folder it was in', T, async () => {
    const page = await loadFolder(ids.research);
    try {
      await clickOn(page, '[data-testid=folder-path-current]');
      await clickOn(page, '.oa-menu [data-act=delete]');
      assert.ok(await page.waitFor(`!!${q(DELETE_DIALOG)}`, 5000));
      assert.match(await page.evaluate(`${q(DELETE_DIALOG)}.textContent`), /Archive 2026/, 'it says where they go');
      await clickOn(page, `${DELETE_DIALOG} button[data-danger]`);
      assert.ok(await page.waitFor(`${q(TITLE)}?.textContent === 'Archive 2026'`, 10000), 'the page goes to the folder it was in');
      const now = await folders();
      assert.equal(now.some(f => f.id === ids.research), false, 'gone');
      assert.equal(now.find(f => f.id === ids.drafts)?.parentId, ids.archive, 'its folder moved up');
      assert.equal(await filedIn(ids.alpha), ids.archive, 'its artifact moved up');
      assert.ok(await page.waitFor(`!!${q(card(ids.alpha))} && !!${q(folderCard(ids.drafts))}`, 10000), 'both on the page');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('the dark theme: a folder\'s card is as tall as an artifact\'s', T, async () => {
    const page = await loadHome();
    try {
      await page.colorScheme('dark');
      assert.ok(await page.waitFor(`${q('.oa-page')}?.dataset.theme === 'dark'`, 5000), 'the page is dark');
      await sleep(300);
      await sameHeight(page);
      await shots(page, 'folders-home-dark.png');
    } finally {
      await page.close();
    }
  });
});
