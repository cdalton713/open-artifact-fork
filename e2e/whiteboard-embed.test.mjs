// A page that shows a whiteboard twice: one that may be edited, one view-only.
//
// `pointOn` takes an embed's own two frames to fill its element from the top left corner (the footer is below them).
//
// Frames, from the top: the report's Shell, its inner shell, the report; inside it, each embed's Shell, its inner shell,
// the board.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const shot = screenshots();
const mac = process.platform === 'darwin';
const IN_REPORT = "(location.hostname.endsWith('.frame.localhost') && document.title === 'Plan report')";
const IN_BOARD = "document.querySelector('.wb-inline') !== null";
const sleep = ms => new Promise(r => setTimeout(r, ms));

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

async function until(fn, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await fn();
    if (value || Date.now() > end) return value;
    await sleep(150);
  }
}

const report = board => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Plan report</title>
<meta name="description" content="A report with the plan's whiteboard in it.">
<style>body { margin: 0; padding: 24px; font: 16px system-ui, sans-serif; } .slot { margin: 16px 0; } #end { height: 1600px; }</style></head>
<body>
<h1>Plan report</h1>
<div id="edit" class="slot"><p>The plan.</p></div>
<div id="read" class="slot"><p>The plan, view only.</p></div>
<div id="end">The end</div>
<script>
  (async () => {
    const embed = await window.openArtifacts.use('embed');
    await embed.render(document.getElementById('edit'), { slug: ${JSON.stringify(board)} });
    await embed.render(document.getElementById('read'), { slug: ${JSON.stringify(board)}, editable: false });
    document.body.dataset.ready = 'yes';
  })();
</script>
</body></html>
`;

describe('a whiteboard shown on another page', { skip: skip() }, () => {
  // 2820 by 900 units: far wider than the frame, so its words are too small to read in the fitted view.
  const items = {
    left: { type: 'note', x: 0, y: 0, w: 220, h: 160, color: 'yellow', tilt: 0, text: 'Plan the launch' },
    right: { type: 'note', x: 2600, y: 740, w: 220, h: 160, color: 'blue', tilt: 0, text: 'Tell the team' },
  };
  const ctx = {};
  const call = async (tool, args) => {
    const out = await ctx.daemon.tools.call(tool, args, ctx.caller);
    assert.equal(out.error, undefined, JSON.stringify(out.error));
    return out;
  };
  const all = async expression => (await ctx.page.evaluateAll(expression).catch(() => [])).filter(v => v !== undefined && v !== null);
  const inReport = async expression => (await all(`${IN_REPORT} ? (${expression}) : undefined`))[0];
  /** What the board in the slot `edit` or `read` answers. */
  const inBoard = async (slot, expression) => (await all(`${IN_BOARD} && location.search.includes('open_artifacts_card=read') === ${slot === 'read'} ? (${expression}) : undefined`))[0];
  const zoomOf = slot => inBoard(slot, "new DOMMatrix(getComputedStyle(document.querySelector('.wb-layer')).transform).a");
  const button = name => `[...document.querySelectorAll('.wb-corner-zoom button')].find(el => (el.getAttribute('aria-label') || el.textContent.trim()) === ${JSON.stringify(name)})`;
  const stored = id => JSON.parse(fs.readFileSync(path.join(ctx.root, 'db/elements', id + '.json'), 'utf8')).text;

  /** Where the middle of an element of the board in `slot` is in the tab, once it holds still. */
  async function pointOn(slot, element) {
    let previous;
    const point = await until(async () => {
      const inner = await inBoard(slot, `(el => { if (!el) return null; const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })(${element})`);
      const at = await inReport(`(r => [r.x, r.y])(document.getElementById(${JSON.stringify(slot)}).getBoundingClientRect())`);
      const frames = await all(`(() => {
        const shell = window === window.top || (location.pathname.startsWith('/f/') && new URLSearchParams(location.search).get('open_artifacts_id') === ${JSON.stringify(ctx.report)});
        const f = shell && document.querySelector('iframe');
        if (!f) return undefined;
        const r = f.getBoundingClientRect();
        return [r.x + f.clientLeft, r.y + f.clientTop];
      })()`);
      if (!inner || !at || frames.length !== 2) return null;
      const now = [inner, at, ...frames].reduce(([x, y], [dx, dy]) => [x + dx, y + dy]);
      const still = previous && now.every((value, i) => Math.abs(value - previous[i]) < 0.5);
      previous = now;
      return still ? now : null;
    });
    assert.ok(point, `no steady point on ${element} in ${slot}`);
    return point;
  }
  const wheel = ([x, y], deltaY, modifiers = 0) => ctx.page.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY, modifiers });
  const showSlot = slot => inReport(`(document.getElementById(${JSON.stringify(slot)}).scrollIntoView({ block: 'start', behavior: 'instant' }), true)`);
  const scrolled = () => inReport('document.scrollingElement.scrollTop');

  before(async () => {
    const tmp = tmpDir('whiteboard-embed');
    const workspace = path.join(tmp, 'workspace');
    fs.mkdirSync(workspace, { recursive: true });
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION']) delete process.env[name];
    Object.assign(process.env, {
      OPEN_ARTIFACTS_HOME: path.join(tmp, 'home'),
      OPEN_ARTIFACTS_USER_TYPES: path.join(tmp, 'types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'),
    });
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({ port: await freePort(), idleMs: 0, quiet: true, browse: null });
    ctx.caller = { harness: 'dsh', session: 'e2e-whiteboard-embed', workspace };
    const board = await call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title: 'Plan', open: 'never' });
    const record = ctx.daemon.store.require(board.url);
    ctx.board = record.id;
    ctx.root = record.root;
    const put = (key, value) => {
      const file = path.join(ctx.root, 'db', key + '.json');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(value));
    };
    put('board/meta', { v: 1, title: 'Plan', order: Object.keys(items) });
    for (const [id, item] of Object.entries(items)) put('elements/' + id, item);
    const made = await call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title: 'Plan report', capabilities: {}, open: 'never' });
    ctx.report = ctx.daemon.store.require(made.url).id;
    await call('Artifact', { action: 'publish', url: made.url, files: { 'index.html': report(ctx.board) } });
    ctx.browser = await launch({ width: 1100, height: 900 });
    ctx.page = await ctx.browser.load(`${ctx.daemon.origin}/a/${ctx.report}`, { ready: `${IN_REPORT} && document.body.dataset.ready === 'yes'`, ignore: [/favicon\.ico/] });
  });
  after(async () => {
    await ctx.browser?.close();
    await ctx.daemon?.close();
    removeTmp();
  });

  it('is the fitted board without the editor, in a frame as tall as its content', T, async () => {
    assert.ok(await until(() => inBoard('edit', "document.querySelector('#wb-left') && !document.querySelector('[data-wb-veil]')")), 'the board shows');
    assert.equal(await inBoard('edit', "document.querySelector('.wb-foot, .wb-pill, .wb-pages, .wb-selection-bar') === null"), true, 'no tools around it');
    assert.equal(await inBoard('edit', `${button('Reset view')} === undefined && ${button('Zoom in')} !== undefined && ${button('Zoom out')} !== undefined`), true);
    // 2820 by 900 is flatter than a frame gets: 45% of the width between the margins, and the margins.
    const frame = await until(async () => {
      const size = await inBoard('edit', '({ w: innerWidth, h: innerHeight })');
      return size && Math.abs(size.h - ((size.w - 96) * 0.45 + 96)) <= 2 ? size : null;
    });
    assert.ok(frame, `the frame follows the content: ${JSON.stringify(await inBoard('edit', '({ w: innerWidth, h: innerHeight })'))}`);
    assert.equal(await inBoard('edit', "['left', 'right'].every(id => { const r = document.getElementById('wb-' + id).getBoundingClientRect(); return r.left >= 40 && r.right <= innerWidth - 40 && r.top >= 40 && r.bottom <= innerHeight - 40; })"), true, 'all of it is in view');
    await shot(ctx.page, 'whiteboard-embed.png');
  });

  it('lets the page scroll through it, and zooms with Command or Ctrl held', T, async () => {
    await showSlot('edit');
    const fitted = await zoomOf('edit');
    const at = await pointOn('edit', "document.getElementById('wb-left')");
    const from = await scrolled();
    await wheel(at, 120);
    assert.ok(await until(async () => (await scrolled()) > from, 4000), 'the page scrolls');
    assert.equal(await zoomOf('edit'), fitted);
    await showSlot('edit');
    const held = await scrolled();
    await wheel(await pointOn('edit', "document.getElementById('wb-left')"), -120, mac ? 4 : 2);
    assert.ok(await until(async () => (await zoomOf('edit')) > fitted, 4000), 'the board zooms');
    assert.equal(await scrolled(), held, 'and the page stays');
    assert.ok(await until(() => inBoard('edit', `${button('Reset view')} !== undefined`), 4000), 'Reset view shows');
    await ctx.page.click(...await pointOn('edit', button('Reset view')));
    assert.ok(await until(async () => Math.abs((await zoomOf('edit')) - fitted) < 1e-4, 4000), 'and fits it again');
    assert.equal(await inBoard('edit', `${button('Reset view')} === undefined`), true);
  });

  it('zooms in to type words too small to read, and goes back after', T, async () => {
    await showSlot('edit');
    const fitted = await zoomOf('edit');
    const [x, y] = await pointOn('edit', "document.getElementById('wb-left')");
    await ctx.page.clickTimes(x, y, 2);
    const typing = "document.activeElement?.closest('.wb-edit') !== null && document.activeElement?.closest('.wb-edit') !== undefined";
    assert.ok(await until(() => inBoard('edit', typing), 6000), 'the words are typed in');
    assert.ok(await until(async () => (await zoomOf('edit')) > fitted * 1.5, 4000), 'larger');
    await ctx.page.press('a', mac ? { meta: true, commands: ['selectAll'] } : { ctrl: true });
    await ctx.page.type('Ship it');
    await ctx.page.press('Escape');
    assert.ok(await until(() => stored('left') === 'Ship it', 6000), `saved: ${stored('left')}`);
    assert.ok(await until(async () => Math.abs((await zoomOf('edit')) - fitted) < 1e-4, 4000), 'the whole board shows again');
  });

  it('is not typed in where it is view-only', T, async () => {
    await showSlot('read');
    assert.ok(await until(() => inBoard('read', "document.querySelector('#wb-right') && !document.querySelector('[data-wb-veil]')")));
    await ctx.page.clickTimes(...await pointOn('read', "document.getElementById('wb-right')"), 2);
    await sleep(500);
    assert.equal(await inBoard('read', "document.querySelector('.wb-edit') === null"), true);
  });

  it('is the whole editor when opened by itself', T, async () => {
    const page = await ctx.browser.load(`${ctx.daemon.origin}/a/${ctx.board}`, { ready: "document.querySelector('.wb-foot') !== null", ignore: [/favicon\.ico/] });
    try {
      assert.ok((await page.evaluateAll("document.querySelector('.wb-foot') !== null && document.querySelector('.wb-inline') === null")).includes(true));
    } finally {
      await page.close();
    }
  });
});
