// End-to-end test of the Shell's bar in a snapshot view, in Chrome: the real Shell from `packages/shell`, mounted by a
// test page (`fixtures/snapshot-shell/`, built here with Vite) the way a page that shows a read-only snapshot of an
// artifact to anyone with a link mounts it: its own boot with `snapshot`, its main action and "more" menu set with
// `setSnapshotActions`, and a static page framed as the artifact.
//
// The bar shows the brand link, the title as text, the read-only mark, when the snapshot was updated, the main action
// and the menu, and nothing a snapshot cannot do. The main action goes busy with its progress, back to idle, to failed
// and runs again. The menu's link opens in a new tab with `rel="noopener noreferrer nofollow"`; its action runs. At
// 360 px nothing overflows; in dark mode the bar is dark; a docs artifact keeps the shorter bar.
//
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { clickOn } from './lib/host-page.mjs';
import { browserOff, fixtures, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const shots = screenshots();

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  return false;
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json' };

/** Serves `dir` on a port of this computer; resolves to its origin and a stop. */
function serve(dir) {
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = path.join(dir, name.endsWith('/') ? `${name}index.html` : name);
    if (!file.startsWith(dir) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ origin: `http://127.0.0.1:${server.address().port}`, stop: () => new Promise(r => server.close(r)) })));
}

/** The bar's interactive controls, by accessible name (a link's or button's label, else its text). */
const CONTROLS = `[...document.querySelectorAll('header a, header button')].filter(e => e.getClientRects().length).map(e => e.getAttribute('aria-label') || e.textContent.trim())`;
const BAR = "document.querySelector('header[data-shell-snapshot]')";
const MAIN = "document.querySelector('[data-shell-snapshot-main]')";
const MORE = "document.querySelector('[data-shell-snapshot-more]')";

describe('the Shell’s bar in a snapshot view', { skip: skip() }, () => {
  let browser;
  let site;
  let out;

  before(async () => {
    out = tmpDir('snapshot-shell');
    const { build } = await import('vite');
    const { default: tailwindcss } = await import('@tailwindcss/vite');
    await build({
      configFile: false,
      root: path.join(fixtures, 'snapshot-shell'),
      base: './',
      logLevel: 'warn',
      plugins: [tailwindcss()],
      build: {
        outDir: out,
        emptyOutDir: true,
        target: 'es2022',
        chunkSizeWarningLimit: 4000,
        rollupOptions: { onwarn(warning, warn) { if (warning.code !== 'MODULE_LEVEL_DIRECTIVE') warn(warning); } },
      },
    });
    site = await serve(out);
    browser = await launch({ width: 1280, height: 800 });
  }, { timeout: 180000 });

  after(async () => {
    await browser?.close();
    await site?.stop();
    removeTmp();
  });

  /** Opens the test page with `query`, once the bar and the framed page are there. */
  async function open(query = '') {
    const page = await browser.load(`${site.origin}/${query}`, { ready: BAR, settle: 300 });
    assert.ok(await page.waitFor("document.querySelector('iframe') && !document.querySelector('[data-shell-loading]')", 15000), 'the framed page shows');
    assert.ok((await page.evaluateAll("!!document.getElementById('snapshot-page')")).includes(true), 'the snapshot’s page is framed');
    return page;
  }

  it('shows the brand link, the title, the read-only mark, when it was updated, the main action and the menu; nothing else', T, async () => {
    const page = await open();
    const bar = await page.evaluate(`(() => {
      const brand = document.querySelector('[data-shell-snapshot-brand]');
      const time = document.querySelector('[data-shell-snapshot-updated]');
      return {
        brand: brand && { href: brand.getAttribute('href'), label: brand.getAttribute('aria-label'), target: brand.getAttribute('target'), mark: !!brand.querySelector('svg') },
        title: document.querySelector('[data-shell-title]')?.textContent,
        readOnly: document.querySelector('[data-shell-snapshot-readonly]')?.textContent,
        updated: time && { text: time.textContent, title: time.title, dateTime: time.getAttribute('datetime') },
        controls: ${CONTROLS},
        height: ${BAR}.getBoundingClientRect().height,
        ask: !!document.querySelector('aside'),
      };
    })()`);
    assert.deepEqual(bar.brand, { href: '/', label: 'Open Artifact', target: null, mark: true });
    assert.match(bar.title, /^Quarterly review for the whole team/);
    assert.equal(bar.readOnly, 'Read-only');
    assert.equal(bar.updated.text, 'Updated 27 minutes ago');
    assert.ok(bar.updated.title.length > 10 && /\d{4}/.test(bar.updated.title), `full date and time on hover: ${bar.updated.title}`);
    assert.ok(Number.isFinite(Date.parse(bar.updated.dateTime)));
    // Only what a snapshot can do: no title menu, Share, History, comments, Ask, account or Close.
    assert.deepEqual(bar.controls, ['Open Artifact', 'Make a copy', 'More']);
    assert.equal(bar.height, 48);
    assert.equal(bar.ask, false);
    await shots(page, 'snapshot-wide.png');
    await page.close();
  });

  it('?ask=1 and ?panel=share open nothing in a snapshot view', T, async () => {
    const page = await open('?ask=1&panel=share');
    assert.equal(await page.evaluate("!!document.querySelector('aside')"), false, 'no Ask pane');
    assert.deepEqual(await page.evaluate(CONTROLS), ['Open Artifact', 'Make a copy', 'More']);
    await page.close();
  });

  it('the main action: busy with its progress, then idle; failed, and a press runs it again', T, async () => {
    const page = await open();
    const state = () => page.evaluate(`(() => { const b = ${MAIN}; return { phase: b.dataset.shellSnapshotMain, text: b.textContent.trim(), busy: b.getAttribute('aria-busy'), presses: window.__SNAPSHOT_E2E__.presses, status: document.querySelector('header [role=status]')?.textContent ?? '' }; })()`);
    assert.deepEqual(await state(), { phase: 'idle', text: 'Make a copy', busy: null, presses: 0, status: '' });
    await clickOn(page, MAIN, 'Make a copy');
    assert.ok(await page.waitFor(`${MAIN}.dataset.shellSnapshotMain === 'busy'`, 5000));
    assert.deepEqual(await state(), { phase: 'busy', text: 'Working…', busy: 'true', presses: 1, status: 'Working…' });
    await clickOn(page, MAIN, 'the busy button');
    assert.equal((await state()).presses, 1, 'a press while busy runs nothing');
    await page.evaluate("window.__SNAPSHOT_E2E__.progress('Copying 3 of 12…')");
    assert.ok(await page.waitFor(`${MAIN}.textContent.includes('Copying 3 of 12')`, 5000));
    await new Promise(r => setTimeout(r, 300));
    await shots(page, 'snapshot-busy.png');
    await page.evaluate('window.__SNAPSHOT_E2E__.finish()');
    assert.ok(await page.waitFor(`${MAIN}.dataset.shellSnapshotMain === 'idle'`, 5000));
    assert.equal((await state()).text, 'Make a copy');

    await clickOn(page, MAIN, 'Make a copy');
    assert.ok(await page.waitFor(`${MAIN}.dataset.shellSnapshotMain === 'busy'`, 5000));
    await page.evaluate("window.__SNAPSHOT_E2E__.fail('Could not copy: no room left')");
    assert.ok(await page.waitFor(`${MAIN}.dataset.shellSnapshotMain === 'failed'`, 5000));
    assert.deepEqual(await state(), { phase: 'failed', text: 'Could not copy: no room left', busy: null, presses: 2, status: 'Could not copy: no room left' });
    await new Promise(r => setTimeout(r, 300)); // the button's colours ease over
    await shots(page, 'snapshot-failed.png');
    // From the keyboard: Enter on the focused button runs it again.
    await page.evaluate(`${MAIN}.focus()`);
    await page.press('Enter');
    assert.ok(await page.waitFor(`${MAIN}.dataset.shellSnapshotMain === 'busy'`, 5000));
    assert.equal((await state()).presses, 3);
    await page.evaluate('window.__SNAPSHOT_E2E__.finish()');
    assert.ok(await page.waitFor(`${MAIN}.dataset.shellSnapshotMain === 'idle'`, 5000));
    await page.close();
  });

  it('the “more” menu: a link that opens in a new tab and an action', T, async () => {
    const page = await open();
    await clickOn(page, MORE, 'More');
    assert.ok(await page.waitFor("document.querySelectorAll('[role=menuitem]').length === 2", 5000));
    const rows = await page.evaluate("[...document.querySelectorAll('[role=menuitem]')].map(e => ({ tag: e.tagName, text: e.textContent.trim(), href: e.getAttribute('href'), target: e.getAttribute('target'), rel: e.getAttribute('rel') }))");
    assert.deepEqual(rows, [
      { tag: 'A', text: 'Report this page', href: 'https://example.com/report', target: '_blank', rel: 'noopener noreferrer nofollow' },
      { tag: 'DIV', text: 'Print', href: null, target: null, rel: null },
    ]);
    await shots(page, 'snapshot-menu.png');
    await clickOn(page, "[...document.querySelectorAll('[role=menuitem]')].find(e => e.textContent.trim() === 'Print')", 'Print');
    assert.ok(await page.waitFor("window.__SNAPSHOT_E2E__.selected.join() === 'Print'", 5000));
    assert.ok(await page.waitFor("document.querySelectorAll('[role=menuitem]').length === 0", 5000), 'the menu closes');
    // From the keyboard: Enter opens it, Escape closes it and gives the focus back.
    await page.evaluate(`${MORE}.focus()`);
    await page.press('Enter');
    assert.ok(await page.waitFor("document.querySelectorAll('[role=menuitem]').length === 2", 5000));
    await page.press('Escape');
    assert.ok(await page.waitFor(`document.querySelectorAll('[role=menuitem]').length === 0 && document.activeElement === ${MORE}`, 5000));
    await page.close();
  });

  it('at 360 px: icons only, no updated time, nothing overflows sideways', T, async () => {
    const page = await open();
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 720, deviceScaleFactor: 1, mobile: false });
    assert.ok(await page.waitFor('innerWidth === 360', 5000));
    const narrow = await page.evaluate(`(() => {
      const shown = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
      const header = ${BAR};
      const main = ${MAIN};
      const readOnly = document.querySelector('[data-shell-snapshot-readonly]');
      return {
        pageWidth: document.documentElement.scrollWidth,
        headerOverflow: header.scrollWidth - header.clientWidth,
        rightmost: Math.max(...[...header.querySelectorAll('*')].filter(shown).map(e => e.getBoundingClientRect().right)),
        updated: shown(document.querySelector('[data-shell-snapshot-updated]')),
        mainWidth: main.getBoundingClientRect().width,
        mainName: main.textContent.trim(),
        readOnlyWidth: readOnly.getBoundingClientRect().width,
        readOnlyName: readOnly.textContent.trim(),
        brandWidth: document.querySelector('[data-shell-snapshot-brand]').getBoundingClientRect().width,
        controls: ${CONTROLS},
      };
    })()`);
    assert.equal(narrow.pageWidth, 360);
    assert.ok(narrow.headerOverflow <= 0, `the bar overflows by ${narrow.headerOverflow}px`);
    assert.ok(narrow.rightmost <= 360, `something ends at ${narrow.rightmost}px`);
    assert.equal(narrow.updated, false, 'the updated time hides');
    assert.ok(narrow.mainWidth <= 34, `the main action is an icon (${narrow.mainWidth}px)`);
    assert.equal(narrow.mainName, 'Make a copy', 'and keeps its name');
    assert.ok(narrow.readOnlyWidth <= 28, `the read-only mark is an icon (${narrow.readOnlyWidth}px)`);
    assert.equal(narrow.readOnlyName, 'Read-only');
    assert.ok(narrow.brandWidth <= 32, `the brand is its mark (${narrow.brandWidth}px)`);
    assert.deepEqual(narrow.controls, ['Open Artifact', 'Make a copy', 'More']);
    await shots(page, 'snapshot-360.png');
    await page.colorScheme('dark');
    await new Promise(r => setTimeout(r, 300));
    await shots(page, 'snapshot-360-dark.png');
    await page.colorScheme('');
    await page.close();
  });

  it('in dark mode the bar is dark', T, async () => {
    const page = await open();
    await page.colorScheme('dark');
    const lightness = "(() => { const [r, g, b] = getComputedStyle(document.querySelector('header')).backgroundColor.match(/\\d+(\\.\\d+)?/g).map(Number); return (r + g + b) / 3; })()";
    assert.ok(await page.waitFor(`${lightness} < 80`, 5000), 'a dark bar');
    const text = await page.evaluate("(() => { const [r, g, b] = getComputedStyle(document.querySelector('[data-shell-title]')).color.match(/\\d+/g).map(Number); return (r + g + b) / 3; })()");
    assert.ok(text > 180, `light text on it (${text})`);
    await shots(page, 'snapshot-dark.png');
    await page.colorScheme('');
    await page.close();
  });

  it('with nothing but the flag: the title and the read-only mark', T, async () => {
    const page = await open('?bare=1');
    const bare = await page.evaluate(`({
      title: !!document.querySelector('[data-shell-title]'),
      readOnly: !!document.querySelector('[data-shell-snapshot-readonly]'),
      brand: !!document.querySelector('[data-shell-snapshot-brand]'),
      updated: !!document.querySelector('[data-shell-snapshot-updated]'),
      main: !!${MAIN},
      more: !!${MORE},
      controls: ${CONTROLS},
    })`);
    assert.deepEqual(bare, { title: true, readOnly: true, brand: false, updated: false, main: false, more: false, controls: [] });
    await shots(page, 'snapshot-bare.png');
    await page.close();
  });

  it('a docs artifact keeps the shorter bar', T, async () => {
    const page = await open('?type=docs');
    assert.equal(await page.evaluate(`${BAR}.getBoundingClientRect().height`), 40);
    await page.close();
  });
});

// The build reads the Shell's sources from this checkout.
assert.ok(fs.existsSync(path.join(repoRoot, 'packages', 'shell', 'src', 'shell', 'App.tsx')));
