import type { ArtifactView } from '@openartifactsai/protocol';
import type { TestApp as DesktopTestApp } from './lib/app.ts';
import { replyValue } from './lib/assertions.ts';
import type { Page as TestPage } from './lib/cdp.ts';
import type { TestProfile } from './lib/env.ts';
/**
 * The window's language and look, and the home page's thumbnails, in the running app: with `--locale zh` the app's
 * own words and the page's are Chinese; with `--theme dark` the root says dark and the page's tokens are the dark ones;
 * with `--thumbnails` (test mode only: a window that is never shown is otherwise not on screen, and takes none) an
 * artifact with something in it gets its thumbnail taken from its type's page, saved to the daemon at the version it was
 * taken at, and the card shows it through the app's own `oa-thumbnail:` scheme. The picture's window is gone afterwards.
 * It keeps that thumbnail when it changes, and one with nothing in it gets none.
 *
 * Throwaway profile, free port that is not 4800; the daemon is stopped by the pid its own daemon.json names.
 */
import assert from 'node:assert/strict';
import { cpSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { launchApp, library } from './lib/app.ts';
import { daemonState, freePort, leftovers, makeProfile, stopDaemon, until } from './lib/env.ts';

const T = { timeout: 120_000 };
/** A design with something in it. */
const SAMPLES = join(dirname(fileURLToPath(import.meta.url)), '../../../test-artifacts');
const BOARD = join(SAMPLES, 'design/locks');
/** A doc with something in it: taken whole, not only the part that is the artifact. */
const DOC = join(SAMPLES, 'docs/review');

describe('language, look and thumbnails', () => {
  let profile: TestProfile;
  let port: number;
  let app: DesktopTestApp;
  let page: TestPage;
  let board: ArtifactView;

  before(async () => {
    profile = makeProfile('oa-desktop-look-');
    port = await freePort();
    app = await launchApp(profile, port, { args: ['--locale', 'zh', '--theme', 'dark', '--thumbnails'] });
    await app.line(/\[desktop\] ready /);
    await app.connect();
    page = app.chrome;
  });

  after(async () => {
    await app?.quit();
    await stopDaemon(profile);
    const left = leftovers(profile);
    if (!process.env.OA_DESKTOP_KEEP) rmSync(profile.root, { recursive: true, force: true });
    assert.deepEqual(left, [], 'processes of the test profile still run');
  });

  it('speaks Chinese and draws dark', T, async () => {
    assert.ok(await page.waitFor(`!!document.querySelector('[data-testid=sidebar]')`), 'no sidebar');
    const look = await page.evaluate<{
      theme: string | undefined;
      platform: string | undefined;
      lang: string;
      nav: string[];
      home: string;
      bg: string;
      pageTheme: string | undefined;
    }>(`({
      theme: document.documentElement.dataset.theme,
      platform: document.documentElement.dataset.platform,
      lang: document.documentElement.lang,
      nav: [...document.querySelectorAll('[data-testid=sidebar] > .nav-row')].map((b) => b.textContent),
      home: document.querySelector('[data-tab=home]').textContent,
      bg: getComputedStyle(document.body).backgroundColor,
      pageTheme: document.querySelector('.oa-page')?.dataset.theme,
    })`);
    assert.equal(look.theme, 'dark');
    assert.equal(look.platform, process.platform);
    assert.equal(look.lang, 'zh-CN');
    assert.deepEqual(look.nav, ['新建', '搜索', '作品库', '模板库']);
    assert.equal(look.home, '作品库');
    assert.equal(look.bg, 'rgb(28, 28, 30)');
    assert.equal(look.pageTheme, 'dark');
    // The page's own words are Chinese too (the groups in its New menu are the app's).
    await page.evaluate(`document.querySelector('.oa-tools [data-testid=new]').click()`);
    assert.ok(await page.waitFor(`[...document.querySelectorAll('.oa-menu .oa-menu-head')].map((h) => h.textContent).join('|') === '直接开始|和 agent 一起做'`));
    await page.evaluate(`document.querySelector('.oa-tools [data-testid=new]').click()`);
  });

  it('starts in the look of the setting before the first state arrives', T, async () => {
    // theme.js is a classic script at the head's top, so it runs before the style sheets and before the first paint;
    // run again with data-theme taken off, it gives the look of the setting (--theme dark here, whatever the system's).
    const first = await page.evaluate<{ head: string[]; theme: string | undefined; bg: string }>(`new Promise((done) => {
      const root = document.documentElement;
      const head = [...document.head.children]
        .filter((el) => el.matches('script, link[rel=stylesheet]'))
        .map((el) => el.localName === 'script' ? 'script ' + el.getAttribute('src') + (el.defer || el.async || el.type === 'module' ? ' deferred' : '') : 'css');
      delete root.dataset.theme;
      const script = document.createElement('script');
      script.src = 'theme.js';
      script.onload = () => done({ head, theme: root.dataset.theme, bg: getComputedStyle(document.body).backgroundColor });
      script.onerror = () => done({ head, theme: 'theme.js did not load', bg: '' });
      document.head.append(script);
    })`);
    assert.equal(first.head[0], 'script theme.js', first.head.join(', '));
    assert.equal(first.theme, 'dark');
    assert.equal(first.bg, 'rgb(28, 28, 30)');
  });

  type Listed = import('../../../packages/library-page/src/index').ArtifactList;
  const listed = async (id: string) =>
    replyValue(await page.evaluate<import('../src/types').Reply<Listed>>('desktop.library.list()'))?.artifacts.find((a) => a.id === id);
  const said = () => app.lines.filter((l) => /thumbnail|capture/i.test(l)).join('\n');
  /** The picture the card named `title` shows, once it has loaded. */
  const cardImage = (title: string) =>
    `(() => { const img = [...document.querySelectorAll('.oa-item')].find((i) => i.querySelector('.oa-name')?.textContent === '${title}')?.querySelector('img'); return img && img.complete && img.naturalWidth > 0 ? img.getAttribute('src') : null; })()`;
  /** Sets every file's time back past the minute the library waits for an artifact that is still being made. */
  const settle = (folder: string, minutes = 5) => {
    const past = new Date(Date.now() - minutes * 60_000);
    for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) if (entry.isFile()) utimesSync(join(entry.parentPath, entry.name), past, past);
  };
  /** The windows a picture is being taken in. */
  const pictureWindows = async () => (await app.cdp.targets()).filter((t) => t.type === 'page' && /^https?:/.test(t.url));

  it('takes the thumbnail of an artifact that has none, saves it at its version, and shows it', T, async () => {
    const folder = join(profile.artifacts, 'board');
    cpSync(BOARD, folder, { recursive: true });
    const index = join(folder, 'project', 'canvas.json');
    writeFileSync(index, JSON.stringify({ ...JSON.parse(readFileSync(index, 'utf8')), title: '渡轮画板' }));
    settle(folder);
    const pages = join(profile.artifacts, 'review');
    cpSync(DOC, pages, { recursive: true });
    settle(pages);
    board = await library(daemonState(profile), 'artifacts.add', { folder });
    assert.ok(board.id, JSON.stringify(board));
    const doc = await library(daemonState(profile), 'artifacts.add', { folder: pages });
    assert.ok(doc.id, JSON.stringify(doc));
    const taken = await until(
      async () => {
        const artifact = await listed(board.id);
        return artifact?.thumbnail ? artifact : null;
      },
      90_000,
      500,
    );
    assert.ok(taken, `no thumbnail was saved:\n${said()}`);
    assert.equal(taken.thumbnail, taken.updatedAt);
    const shown = await page.waitFor(cardImage('渡轮画板'), 30_000);
    assert.ok(typeof shown === 'string' && shown.startsWith('oa-thumbnail://artifact/'), String(shown));
    assert.ok(await until(async () => (await listed(doc.id))?.thumbnail, 40_000, 500), `no thumbnail of the doc:\n${said()}`);
    // The picture's window is gone: only the app's own page is left.
    assert.ok(
      await until(async () => (await app.cdp.targets()).filter((t) => t.type === 'page').length === 1, 10_000),
      JSON.stringify((await app.cdp.targets()).map((t) => t.url)),
    );
  });

  it('keeps the thumbnail of an artifact that changes, and gives one with nothing in it none', T, async () => {
    const before = await listed(board.id);
    const index = join(board.root, 'project', 'canvas.json');
    writeFileSync(index, JSON.stringify({ ...JSON.parse(readFileSync(index, 'utf8')), title: '渡轮画板 2' }));
    settle(board.root, 4);
    // A blank doc after it: once its own turn is over, the changed one had its chance too.
    const folder = join(profile.artifacts, 'ferry');
    const doc = await library(daemonState(profile), 'artifacts.create', { type: 'docs', title: '渡轮笔记', blank: true, folder });
    assert.ok(doc.id, JSON.stringify(doc));
    settle(folder);
    // Its new time is seen once the daemon walks the folder again; pinning it has the page read the list.
    assert.ok(
      await until(async () => {
        const [changed, blank] = [await listed(board.id), await listed(doc.id)];
        return changed && changed.updatedAt !== before?.updatedAt && blank && Date.now() - Date.parse(blank.updatedAt) > 60_000;
      }, 20_000),
      'the new times were not seen',
    );
    await library(daemonState(profile), 'artifacts.update', { id: doc.id, pinned: true });
    assert.ok(await until(async () => (await pictureWindows()).length > 0, 20_000, 100), `its page was never looked at:\n${said()}`);
    assert.ok(await until(async () => (await pictureWindows()).length === 0, 40_000), 'its page is still being looked at');
    assert.equal((await listed(doc.id))?.thumbnail, null);
    assert.equal((await listed(board.id))?.thumbnail, before?.thumbnail);
  });

  it('the thumbnail scheme answers only artifact ids', T, async () => {
    const status = await page.evaluate(
      `new Promise((done) => { const img = new Image(); img.onload = () => done('loaded'); img.onerror = () => done('refused'); img.src = 'oa-thumbnail://artifact/..%2F..%2Fdaemon.json'; })`,
    );
    assert.equal(status, 'refused');
  });
});
