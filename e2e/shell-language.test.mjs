// End-to-end test of the language the editors come up in, in Chrome: a real daemon (in this process, from source, in a
// temporary home) with a design, a whiteboard, a doc and a Sheet. The Shell speaks the browser's language; the editors
// in its frame have words of their own, and the Shell says which to use. A language chosen in Settings → Language goes
// over the browser's, on the home page too. An app that shows the pages (harness-kit's embed module: in a frame of a page
// on another origin, and in a top-level view) says its own language, and switches it.
//
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createHarness } from '@openartifactsai/harness-kit';
import { embedArtifact, withLanguage } from '@openartifactsai/harness-kit/embed';
import { buildSync } from 'esbuild';
import { findChrome, launch } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { until } from './lib/http.mjs';
import { browserOff, fixtures, removeTmp, repoRoot, tmpDir, typePath } from './lib/target.mjs';

const T = { timeout: 90000 };
const IGNORE = [/favicon\.ico/];

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  return fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'shell', 'index.html')) ? false : 'the Shell is not built (npm run build)';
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

/** An editor's own translation for some English words, so the checks follow the pack's wording. */
const translated = (editor, pack, key) => JSON.parse(fs.readFileSync(path.join(repoRoot, 'packages', `${editor}-editor`, 'public', 'locales', `${pack}.json`), 'utf8'))[key];
const chinese = (editor, key) => translated(editor, 'zh-Hans', key);
const korean = (editor, key) => translated(editor, 'ko-KR', key);
const portuguese = (editor, key) => translated(editor, 'pt-BR', key);

/** True in the editor's frame once it has its words: its path, the language it took, and one of its buttons. */
const EDITOR = (type, lang, label) => `location.pathname.startsWith('/${type}/') && document.documentElement.lang === '${lang}'
  && !!document.querySelector('[aria-label="${label}"]')`;

describe('the editors’ language', { skip: skip() }, () => {
  const ctx = {};

  before(async () => {
    const tmp = tmpDir('shell-language');
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION']) delete process.env[name];
    Object.assign(process.env, {
      OPEN_ARTIFACTS_HOME: path.join(tmp, 'home'),
      OPEN_ARTIFACTS_USER_TYPES: path.join(tmp, 'types'),
      OPEN_ARTIFACTS_INSTALLED_TYPES: path.join(tmp, 'installed-types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'),
    });
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({ port: await freePort(), idleMs: 0, quiet: true, browse: null, harnessCli: async () => [] });

    const design = path.join(tmp, 'design');
    fs.cpSync(path.join(fixtures, 'design'), design, { recursive: true });
    ctx.design = ctx.daemon.store.create({ root: design, type: 'design', title: 'Canvas' }).id;

    const board = path.join(tmp, 'whiteboard');
    fs.mkdirSync(path.join(board, 'db', 'board'), { recursive: true });
    fs.writeFileSync(path.join(board, 'db', 'board', 'meta.json'), JSON.stringify({ title: 'Board' }));
    ctx.board = ctx.daemon.store.create({ root: board, type: 'whiteboard', title: 'Board' }).id;

    // A doc and a Sheet as an agent makes them.
    const env = { OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'commands'), HOME: tmp, OPEN_ARTIFACTS_USER: 'E2E' };
    const source = path.join(tmp, 'plan.md');
    fs.writeFileSync(source, '# Plan\n\nA short plan.\n');
    const doc = path.join(tmp, 'doc');
    await cli(typePath('docs'), env).json(['create', doc, '--markdown', source, '--name', 'Plan']);
    const notes = path.join(tmp, 'notes');
    fs.writeFileSync(source, '# Notes\n\nWhat to write next.\n');
    const { lids } = await cli(typePath('docs'), env).json(['create', notes, '--markdown', source, '--name', 'Notes']);
    const sheet = path.join(tmp, 'sheet');
    fs.mkdirSync(sheet);
    await cli(typePath('sheets'), env).json(['update', sheet, JSON.stringify({ kind: 'applyEdits', base: 1, edits: [{ kind: 'writeCells', sheet: 'Sheet1', topLeft: 'A1', rows: [['Item']] }] })]);
    Object.assign(ctx, { env, notesRoot: notes, notesTab: lids.f });
    ctx.docs = ctx.daemon.store.create({ root: doc, type: 'docs', title: 'Plan' }).id;
    ctx.notes = ctx.daemon.store.create({ root: notes, type: 'docs', title: 'Notes' }).id;
    ctx.sheets = ctx.daemon.store.create({ root: sheet, type: 'sheets', title: 'Plan' }).id;
  });

  after(async () => {
    ctx.host?.close();
    ctx.app?.close();
    await ctx.daemon?.close();
    removeTmp();
  });

  /** Opens `id`'s Shell (or, with `home`, the home page) in a Chrome set to `lang`, and runs `check` on the tab. */
  async function inBrowser(lang, check) {
    const browser = await launch({ width: 1200, height: 800, args: [`--lang=${lang}`, `--accept-lang=${lang}`] });
    try {
      const open = (id, query = '') => browser.load(`${ctx.daemon.origin}/a/${id}${query}`, { ready: "!!document.querySelector('iframe[name]')", ignore: IGNORE });
      const home = () => browser.load(`${ctx.daemon.origin}/#settings/language`, { ready: "!!document.querySelector('#oa-set-language')", ignore: IGNORE });
      await check(open, home, browser);
    } finally {
      await browser.close();
    }
  }

  const address = page => page.evaluate("new URL(document.querySelector('iframe[name]').src).searchParams.get('lang')");

  it('opens in the browser’s language, as the Shell around it does', T, () => inBrowser('zh-CN', async open => {
    const design = await open(ctx.design);
    assert.equal(await design.evaluate('document.documentElement.lang'), 'zh-CN');
    assert.ok(await design.waitFor(EDITOR('design', 'zh-Hans', '画布工具'), 20000), 'the design editor is in Chinese');
    assert.deepEqual(design.problems, []);

    const board = await open(ctx.board);
    assert.ok(await board.waitFor(EDITOR('whiteboard', 'zh-Hans', '白板工具'), 20000), 'the whiteboard editor is in Chinese');
    assert.deepEqual(board.problems, []);
  }));

  it('opens a doc and a Sheet in Chinese in a Chinese browser', T, () => inBrowser('zh-CN', async open => {
    const doc = await open(ctx.docs);
    assert.ok(await doc.waitFor(EDITOR('docs', 'zh-Hans', chinese('docs', 'Insert')), 20000), 'the doc editor is in Chinese');
    assert.deepEqual(doc.problems, []);

    const sheet = await open(ctx.sheets);
    assert.ok(await sheet.waitFor(EDITOR('sheets', 'zh-Hans', chinese('sheets', 'U+IiKziORG')), 20000), 'the sheet editor is in Chinese');
    assert.deepEqual(sheet.problems, []);
  }));

  it('opens a doc and a Sheet in Korean in a Korean browser', T, () => inBrowser('ko-KR', async open => {
    const doc = await open(ctx.docs);
    assert.equal(await doc.evaluate('document.documentElement.lang'), 'ko');
    assert.ok(await doc.waitFor(EDITOR('docs', 'ko-KR', korean('docs', 'Insert')), 20000), 'the doc editor is in Korean');
    assert.deepEqual(doc.problems, []);

    const sheet = await open(ctx.sheets);
    assert.equal(await sheet.evaluate('document.documentElement.lang'), 'ko');
    assert.ok(await sheet.waitFor(EDITOR('sheets', 'ko-KR', korean('sheets', 'U+IiKziORG')), 20000), 'the sheet editor is in Korean');
    assert.deepEqual(sheet.problems, []);
  }));

  it('opens a doc in Portuguese in a Brazilian browser, and a Sheet, which has no Portuguese, in English', T, () => inBrowser('pt-BR', async open => {
    const doc = await open(ctx.docs);
    assert.equal(await doc.evaluate('document.documentElement.lang'), 'pt-BR');
    assert.ok(await doc.waitFor(EDITOR('docs', 'pt-BR', portuguese('docs', 'Insert')), 20000), 'the doc editor is in Portuguese');
    assert.deepEqual(doc.problems, []);

    const sheet = await open(ctx.sheets);
    assert.ok(await sheet.waitFor(EDITOR('sheets', 'en', 'Formula bar'), 20000), 'the sheet editor is in English');
    assert.deepEqual(sheet.problems, []);
  }));

  it('finds the Portuguese rows of a doc’s / and @ menus typed without their accents', T, () => inBrowser('pt-BR', async open => {
    const doc = await open(ctx.notes);
    assert.ok(await doc.waitFor(EDITOR('docs', 'pt-BR', portuguese('docs', 'Insert')), 20000), 'the doc editor is in Portuguese');
    // The last paragraph's middle, in the tab: where the frame is, and where the paragraph is in it. Clicked once it holds still.
    const middle = async () => {
      const inFrame = (await doc.evaluateAll(`(() => { const b = [...document.querySelectorAll('.doc-text p')].at(-1)?.getBoundingClientRect(); return b?.width ? [b.x + b.width / 2, b.y + b.height / 2] : null; })()`)).find(Boolean);
      const frame = await doc.evaluate(`(() => { const b = document.querySelector('iframe[name]').getBoundingClientRect(); return [b.x, b.y]; })()`);
      return inFrame && [frame[0] + inFrame[0], frame[1] + inFrame[1]];
    };
    let point = null;
    assert.ok(await until(async () => {
      const last = point;
      point = await middle();
      return !!point && !!last && point[0] === last[0] && point[1] === last[1];
    }, 10000, 200), 'the doc shows its text');
    await doc.click(...point);

    /** Types `query` on a line of its own, and picks the row it should have found first. */
    const pick = async (query, label) => {
      await doc.press('End');
      await doc.press('Enter');
      await doc.type(query);
      assert.ok(await doc.waitFor(`document.querySelector('[role="option"][aria-selected="true"]')?.textContent.trim() === ${JSON.stringify(label)}`, 10000), `${query} finds ${label}`);
      await doc.press('Enter');
    };
    await pick('/titulo', portuguese('docs', 'Heading 1'));
    await doc.type('Ideias');
    assert.ok(await doc.waitFor(`[...document.querySelectorAll('.doc-text h1')].some(h => h.textContent === 'Ideias')`, 10000), 'the line is a heading');
    await pick('@amanha', portuguese('docs', 'Tomorrow\'s date'));
    const tomorrow = await doc.evaluate(`(() => { const d = new Date(); d.setDate(d.getDate() + 1); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-'); })()`);
    const read = async () => (await cli(typePath('docs'), ctx.env).run(['read', ctx.notesRoot, ctx.notesTab, '--view'])).stdout;
    assert.ok(await until(async () => (await read()).includes(`ts='${tomorrow}'`), 15000), `the doc keeps tomorrow's date: ${await read()}`);
    assert.deepEqual(doc.problems, []);
  }));

  it('leaves a doc and a Sheet in English where they have no words for the browser’s language', T, () => inBrowser('ja-JP', async open => {
    const doc = await open(ctx.docs);
    assert.ok(await doc.waitFor(EDITOR('docs', 'en', 'Insert'), 20000), 'the doc editor is in English');
    const sheet = await open(ctx.sheets);
    assert.ok(await sheet.waitFor(EDITOR('sheets', 'en', 'Formula bar'), 20000), 'the sheet editor is in English');
    assert.deepEqual([...doc.problems, ...sheet.problems], []);
  }));

  it('takes the language the Shell’s address names over the browser’s', T, () => inBrowser('zh-CN', async open => {
    const board = await open(ctx.board, '?lang=ja-JP');
    assert.ok(await board.waitFor("location.pathname.startsWith('/whiteboard/') && document.documentElement.lang === 'ja-JP'", 20000), 'the whiteboard editor is in Japanese');
    assert.equal(await address(board), 'ja-JP');
    // The toolbar follows the address too, and has no words in Japanese.
    assert.equal(await board.evaluate('document.documentElement.lang'), 'en');
  }));

  it('stays in English, with no language in its address, in an English browser', T, () => inBrowser('en-US', async open => {
    const board = await open(ctx.board);
    assert.ok(await board.waitFor(EDITOR('whiteboard', 'en', 'Board tools'), 20000), 'the whiteboard editor is in English');
    assert.equal(await address(board), null);
  }));

  /** Chooses a language in Settings (`''`: the browser's) and waits for the page to come back in it. */
  async function choose(page, language, shown) {
    await page.evaluate(`(() => { const select = document.querySelector('#oa-set-language'); select.value = '${language}'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    assert.ok(await page.waitFor(`document.querySelector('#oa-set-language')?.value === '${language}' && document.documentElement.lang === '${shown}'`, 20000), `the home page is in ${shown}`);
  }

  it('speaks the language chosen in Settings, over the browser’s, until it is left to the browser again', T, () => inBrowser('en-US', async (open, home) => {
    const settings = await home();
    assert.equal(await settings.evaluate('document.documentElement.lang'), 'en');
    await choose(settings, 'zh-CN', 'zh-CN');
    assert.ok(await settings.evaluate("document.body.innerText.includes('界面语言')"));
    assert.deepEqual(settings.problems, []);

    const board = await open(ctx.board);
    assert.equal(await board.evaluate('document.documentElement.lang'), 'zh-CN');
    assert.ok(await board.waitFor(EDITOR('whiteboard', 'zh-Hans', '白板工具'), 20000), 'the whiteboard editor is in Chinese');
    assert.equal(await address(board), 'zh-CN');

    await choose(settings, '', 'en');
    const again = await open(ctx.board);
    assert.ok(await again.waitFor(EDITOR('whiteboard', 'en', 'Board tools'), 20000), 'the whiteboard editor is in English again');
    assert.equal(await address(again), null);
  }));

  it('gives a doc and a Sheet the language chosen in Settings, whichever the browser’s is', T, async () => {
    // Chinese chosen in an English browser.
    await inBrowser('en-US', async (open, home) => {
      await choose(await home(), 'zh-CN', 'zh-CN');
      const doc = await open(ctx.docs);
      assert.ok(await doc.waitFor(EDITOR('docs', 'zh-Hans', chinese('docs', 'Insert')), 20000), 'the doc editor is in Chinese');
      assert.equal(await address(doc), 'zh-CN');
      const sheet = await open(ctx.sheets);
      assert.ok(await sheet.waitFor(EDITOR('sheets', 'zh-Hans', chinese('sheets', 'U+IiKziORG')), 20000), 'the sheet editor is in Chinese');
      assert.equal(await address(sheet), 'zh-CN');
      assert.deepEqual([...doc.problems, ...sheet.problems], []);
    });
    // Korean chosen in an English browser.
    await inBrowser('en-US', async (open, home) => {
      await choose(await home(), 'ko', 'ko');
      const doc = await open(ctx.docs);
      assert.ok(await doc.waitFor(EDITOR('docs', 'ko-KR', korean('docs', 'Insert')), 20000), 'the doc editor is in Korean');
      assert.equal(await address(doc), 'ko');
      const sheet = await open(ctx.sheets);
      assert.ok(await sheet.waitFor(EDITOR('sheets', 'ko-KR', korean('sheets', 'U+IiKziORG')), 20000), 'the sheet editor is in Korean');
      assert.equal(await address(sheet), 'ko');
      assert.deepEqual([...doc.problems, ...sheet.problems], []);
    });
    // English chosen in a Chinese browser, then left to the browser again.
    await inBrowser('zh-CN', async (open, home) => {
      const settings = await home();
      await choose(settings, 'en', 'en');
      const doc = await open(ctx.docs);
      assert.ok(await doc.waitFor(EDITOR('docs', 'en', 'Insert'), 20000), 'the doc editor is in English');
      const sheet = await open(ctx.sheets);
      assert.ok(await sheet.waitFor(EDITOR('sheets', 'en', 'Formula bar'), 20000), 'the sheet editor is in English');
      assert.deepEqual([...doc.problems, ...sheet.problems], []);
      await choose(settings, '', 'zh-CN');
    });
  });

  /** Opens a page of an app, on an origin of its own, that runs `script` with the embed module as `kit` over its frame `f`. */
  async function inApp(browser, script) {
    const kit = buildSync({ stdin: { contents: "export * from '@openartifactsai/harness-kit/embed';", resolveDir: repoRoot, loader: 'js' }, bundle: true, format: 'iife', globalName: 'kit', write: false }).outputFiles[0].text;
    ctx.app?.close();
    ctx.app = http.createServer((_req, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html><title>app</title><body style="margin:0"><iframe id="f" style="display:block;width:100vw;height:100vh;border:0"></iframe><script>${kit}</script><script>window.f = document.getElementById('f'); ${script}</script>`));
    await new Promise(done => ctx.app.listen(0, '127.0.0.1', done));
    return browser.load(`http://127.0.0.1:${ctx.app.address().port}/`, { ready: 'window.ready === true', ignore: IGNORE });
  }
  /** True in the app's Shell once it speaks `lang`. */
  const SHELL = lang => `location.pathname.startsWith('/a/') && document.documentElement.lang === '${lang}'`;
  const board = () => `${ctx.daemon.origin}/a/${ctx.board}`;

  it('speaks the language of the app that shows it, and follows when the app switches', T, () => inBrowser('en-US', async (open, home, browser) => {
    const app = await inApp(browser, `window.view = kit.embedArtifact(f, { url: ${JSON.stringify(board())}, toolbar: true, language: 'zh-Hans' }); view.ready.then(() => (window.ready = true));`);
    assert.ok(await app.waitFor(SHELL('zh-CN'), 20000), 'the toolbar is in Chinese');
    assert.ok(await app.waitFor(EDITOR('whiteboard', 'zh-Hans', '白板工具'), 20000), 'the whiteboard editor is in Chinese');
    assert.equal(await app.evaluate('view.url()'), board(), 'the address to pass on names no language');

    // The same language under another name loads nothing again.
    await app.evaluateAll("location.pathname.startsWith('/a/') ? (window.__same = true) : undefined");
    await app.evaluate("view.setLanguage('zh-CN')");
    await new Promise(done => setTimeout(done, 500));
    assert.ok((await app.evaluateAll("location.pathname.startsWith('/a/') ? window.__same === true : undefined")).includes(true), 'the page was loaded again for zh-CN');

    await app.evaluate("view.setLanguage('ko')");
    assert.ok(await app.waitFor(SHELL('ko'), 20000), 'the toolbar is in Korean');
    assert.ok(await app.waitFor(`location.pathname.startsWith('/whiteboard/') && document.documentElement.lang.startsWith('ko')`, 20000), 'the whiteboard editor is in Korean');
    await app.evaluate("view.setLanguage('en')");
    assert.ok(await app.waitFor(SHELL('en'), 20000), 'the toolbar is in English');
    assert.ok(await app.waitFor(EDITOR('whiteboard', 'en', 'Board tools'), 20000), 'the whiteboard editor is in English');
    assert.deepEqual(app.problems, []);

    // The person's own tab keeps their own language.
    const own = await open(ctx.board);
    assert.equal(await own.evaluate('document.documentElement.lang'), 'en');
    assert.equal(await address(own), null);
  }));

  it('switches only once what was typed is saved', T, () => inBrowser('en-US', async (_open, _home, browser) => {
    const app = await inApp(browser, `window.view = kit.embedArtifact(f, { url: ${JSON.stringify(board())}, toolbar: true, language: 'en' }); view.ready.then(() => (window.ready = true));`);
    assert.ok(await app.waitFor(EDITOR('whiteboard', 'en', 'Board tools'), 20000), 'the whiteboard editor is in English');
    // The board's writes fail for now; then a note is put on it.
    const inBoard = async expression => (await app.evaluateAll(`location.pathname.startsWith('/whiteboard/') ? (${expression}) : undefined`)).find(v => v !== undefined && v !== null);
    const blocked = urls => app.cdpFrames('Network.setBlockedURLs', { urls });
    await blocked(['*/_api/db/write*']);
    await inBoard('(window.__same = true)');
    const top = await app.evaluateAll("location.pathname.startsWith('/a/') ? (() => { const r = document.querySelector('iframe[name]').getBoundingClientRect(); return [r.x, r.y]; })() : undefined");
    const [fx, fy] = top.find(Array.isArray);
    const [x, y] = await inBoard(`(() => { const r = document.querySelector('[data-wb-drags="note"]').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    await app.click(fx + x, fy + y);
    await app.click(640, 260);
    await app.type('Not saved yet');
    await app.press('Escape');
    assert.ok(await app.waitFor('["saving", "waiting", "unsaved"].includes(window.view?.saved?.state)', 15000), `the app is told of the unsaved note: ${JSON.stringify(await app.evaluate('window.view.saved ?? null'))}`);

    await app.evaluate("view.setLanguage('zh-Hans')");
    await new Promise(done => setTimeout(done, 1500));
    assert.equal(await inBoard('window.__same === true'), true, 'the board was loaded again over an unsaved note');
    assert.equal((await app.evaluateAll("location.pathname.startsWith('/a/') ? document.documentElement.lang : undefined")).find(Boolean), 'en');
    await blocked([]);
    assert.ok(await app.waitFor(SHELL('zh-CN'), 30000), 'the toolbar is in Chinese once the note is saved');
    assert.ok(await app.waitFor(`location.pathname.startsWith('/whiteboard/') && document.body.innerText.includes('Not saved yet')`, 20000), 'the note is on the board');
  }));

  it('follows an app’s switch in a top-level view, which stays the app’s', T, () => inBrowser('en-US', async (_open, _home, browser) => {
    const host = (ctx.host = await createHarness({
      harness: 'language-e2e', agentName: 'Linguist', home: process.env.OPEN_ARTIFACTS_HOME, autoStart: false,
      caps: { tools: 'native', library: 'own', open: { embed: 'view', origins: ['http://127.0.0.1:1'] } }, open: () => true,
    }));
    await host.ready();
    const opened = await host.view(`open-artifacts://artifact/${ctx.board}`);
    const embedded = embedArtifact(
      { send: command => host.shellCommand(opened.view, command), onEvent: listener => host.on('shell', e => e.view === opened.view && listener(e.event)) },
      { url: opened.embedUrl, toolbar: true, language: 'zh-Hans' },
    );
    const page = await browser.load(withLanguage(opened.embedUrl, 'zh-Hans'), { ready: "document.querySelector('iframe[name]')", ignore: IGNORE });
    await embedded.ready;
    assert.equal(await page.evaluate('document.documentElement.lang'), 'zh-CN');
    assert.ok(await page.waitFor(EDITOR('whiteboard', 'zh-Hans', '白板工具'), 20000), 'the whiteboard editor is in Chinese');

    embedded.setLanguage('ko');
    assert.ok(await page.waitFor(SHELL('ko'), 20000), 'the toolbar is in Korean');
    // The view is the app's still: what it says arrives.
    await page.waitFor("document.querySelector('iframe[name]')", 20000);
    embedded.setTheme({ scheme: 'dark' });
    assert.ok(await page.waitFor(`${SHELL('ko')} && document.documentElement.dataset.theme === 'dark'`, 20000), 'the page still hears its app');
    assert.deepEqual(page.problems, []);
    embedded.destroy();
    // An app that declared an origin is the only one the pages listen to while it is connected.
    host.close();
  }));

  it('shows an app’s library in its language, with no choice of another in Settings', T, () => inBrowser('en-US', async (_open, home, browser) => {
    const app = await inApp(browser, `window.lib = kit.embedLibrary(f, { url: ${JSON.stringify(`${ctx.daemon.origin}/#settings/about`)}, language: 'zh-Hans', onReady: () => (window.ready = true) });`);
    const HOME = (lang, words) => `parent !== window && document.documentElement.lang === '${lang}' && document.body.innerText.includes('${words}')`;
    assert.ok(await app.waitFor(HOME('zh-CN', '关于'), 20000), 'the page is in Chinese');
    const sections = async () => (await app.evaluateAll("parent !== window ? document.body.innerText : undefined")).find(Boolean);
    assert.doesNotMatch(await sections(), /语言/, 'Settings offers a language of its own');
    await app.evaluate("lib.setLanguage('en')");
    assert.ok(await app.waitFor(HOME('en', 'About'), 20000), 'the page is in English');
    assert.doesNotMatch(await sections(), /Language/);
    assert.deepEqual(app.problems, []);
    // The person's own tab still has it.
    assert.ok(await home());
  }));
});
