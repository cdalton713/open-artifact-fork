// End-to-end test of a page on the Node site (`packages/host`) that shows other artifacts of the site live inside its
// elements (`use('embed')`), in Chrome.
//
// The host runs from source on a free port (its app on `localhost`, each artifact's inner shell on
// `art-<id>.content.localhost`, each viewer's page on `art-<id>--<opaque>.content.localhost`), with three artifacts
// imported: the totals page (a tall page whose `#totals` view is short, a vote button, `embed.onInput` that emits what
// it got), the report page that embeds it, and a spreadsheet (`test-artifacts/sheets/sales`).
//
// A site's page cannot frame the app, so the report's Shell draws each embedded artifact's Shell over the report, where
// its element is. Frames, from the top: the report's Shell; in it, the report's inner shell (the report inside it), and
// beside it one overlay per embed: `/a/<id>?toolbar=0&ask=0&open_artifacts_embed=1`, with that artifact's own frames.
//
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { until } from './lib/http.mjs';
import { clickOn } from './lib/host-page.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 180000 };
const MAIN = path.join(repoRoot, 'packages', 'host', 'src', 'node', 'main.ts');
const SHEETS = path.join(repoRoot, 'test-artifacts', 'sheets', 'sales');
/** In a page's own frame (a page host: `<idlabel>--<24 base32>`). */
const IN_PAGE = "/^art-[0-9a-z]+--[a-z2-7]{24}\\.content\\.localhost$/.test(location.hostname)";
const IN_REPORT = `(${IN_PAGE} && document.title === 'Q3 report')`;
const IN_TOTALS = `(${IN_PAGE} && document.title === 'Q3 totals')`;
const IGNORE = [/favicon\.ico/, /not_granted|forbidden|not available in this view/i, /HTTP 40[134]/, /Failed to load resource/, /Content Security Policy|Refused to connect/];

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const built = ['dist/daemon/shell/index.html', 'dist/daemon/home/index.html', 'dist/daemon/frame-host/client/shell.html', 'dist/daemon/frame-host/client/runtime.js'];
  const missing = built.filter(f => !fs.existsSync(path.join(repoRoot, f)));
  return missing.length ? `not built (npm run build): no ${missing.join(', ')}` : false;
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

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** The page that is embedded: a tall page whose `#totals` view is short, with a vote button that writes to its db. */
const TOTALS = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Q3 totals</title>
<meta name="description" content="The quarter's totals, with a button that adds a vote.">
<style>
  body { margin: 0; font: 16px system-ui, sans-serif; background: #fff; color: #111; }
  section { padding: 16px; }
  #more { height: 900px; background: #eef; }
  body.part #more { display: none; }
</style></head>
<body>
<section id="totals">
  <h2>Totals</h2>
  <p id="sum">42</p>
  <button id="add" type="button">Add a vote</button> <span id="write"></span>
  <p id="input">none</p>
  <p id="state"></p>
</section>
<div id="more">More detail</div>
<script>
  window.addEventListener('unhandledrejection', (e) => { window.__err = String(e.reason?.code || e.reason?.message || e.reason); });
  (async () => {
    const show = () => document.body.classList.toggle('part', location.hash === '#totals');
    addEventListener('hashchange', show);
    show();
    const oa = window.openArtifacts;
    const [embed, db, user] = await Promise.all([oa.use('embed'), oa.use('db'), oa.use('user')]);
    const me = await user.me();
    document.documentElement.dataset.canEdit = String(me.canEdit);
    embed?.onInput((input) => {
      document.getElementById('input').textContent = JSON.stringify(input);
      embed.emit({ got: input });
    });
    const write = document.getElementById('write');
    document.getElementById('add').onclick = () => db.collection('votes').add({ at: Date.now() })
      .then(() => { write.textContent = 'saved'; }, (e) => { write.textContent = e.code || 'error'; });
    document.getElementById('state').textContent = 'ready';
  })();
</script>
</body></html>
`;

/**
 * The page that embeds: six elements, each with words of its own for when the embed does not show. Its own id comes
 * from its page host's name (`art-<id>--<opaque>`), since it is imported before anyone knows it.
 */
function report(totals, sheet) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Q3 report</title>
<meta name="description" content="The quarter's report, with the totals page shown live in it.">
<style>
  body { margin: 0; padding: 24px; font: 16px system-ui, sans-serif; background: #fff; color: #111; }
  .slot { margin: 16px 0; }
  #sheet { height: 420px; }
</style></head>
<body>
<h1>Q3 report</h1>
<div id="part" class="slot"><p>The totals.</p></div>
<div id="whole" class="slot" title="Q3 totals"><a id="whole-link" href="#">Open the Q3 totals</a></div>
<div id="ro" class="slot"><p>The totals, view only.</p></div>
<div id="sheet" class="slot"><p>The sales sheet.</p></div>
<div id="self" class="slot"><p id="self-words">This report.</p></div>
<div id="missing" class="slot"><p id="missing-words">A page that is gone.</p></div>
<script>
  (async () => {
    window.views = {};
    window.states = {};
    window.msgs = [];
    const self = 'art_' + location.hostname.split('--')[0].slice(4);
    const embed = await window.openArtifacts.use('embed');
    window.hasEmbed = !!embed;
    const show = async (name, call) => {
      const view = await embed.render(document.getElementById(name), call);
      window.views[name] = view;
      window.states[name] = view.reason ? { status: view.status, reason: view.reason } : { status: view.status };
      view.onStatus((s) => { window.states[name] = s; });
      view.onMessage((data) => window.msgs.push([name, data]));
    };
    if (embed) {
      // The tool-call form a page made elsewhere may use.
      await show('part', { tool: 'render_artifact', input: { slug: ${JSON.stringify(`${totals}#totals`)}, input: { region: 'EU' } } });
      await show('whole', { slug: ${JSON.stringify(totals)} });
      await show('ro', { slug: ${JSON.stringify(totals)}, editable: false });
      await show('sheet', { slug: ${JSON.stringify(sheet)}, editable: false });
      await show('self', { slug: self });
      await show('missing', { slug: 'art_gone0000000' });
    }
    document.body.dataset.ready = 'yes';
  })();
</script>
</body></html>
`;
}

/** A page folder as the host's `import` takes it. */
function pageFolder(name, html, capabilities = {}) {
  const dir = tmpDir(`host-page-embed-${name}`);
  fs.writeFileSync(path.join(dir, '.artifact.json'), JSON.stringify({ type: 'page', capabilities }));
  fs.writeFileSync(path.join(dir, 'index.html'), html);
  return dir;
}

describe('a page on the site that embeds other artifacts of the site', { skip: skip() }, () => {
  const ctx = {};
  const inReport = async (page, expression) => (await page.evaluateAll(`${IN_REPORT} ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined);
  const inTotals = async (page, expression) => (await page.evaluateAll(`${IN_TOTALS} ? (${expression}) : undefined`).catch(() => [])).filter(v => v !== undefined);
  /** The overlays the report's Shell draws: their frames' addresses and boxes, in the top document. */
  const overlays = page =>
    page.evaluate(`window === window.top ? [...document.querySelectorAll('iframe')].filter(f => f.src.includes('open_artifacts_embed=1')).map(f => { const r = f.getBoundingClientRect(); return { src: f.src, x: r.x, y: r.y, width: r.width, height: r.height }; }) : []`);
  async function poll(fn, ms = 20000) {
    const end = Date.now() + ms;
    for (;;) {
      const value = await fn();
      if (value || Date.now() > end) return value;
      await sleep(150);
    }
  }

  before(async () => {
    const data = path.join(tmpDir('host-page-embed'), 'data');
    const port = await freePort();
    ctx.port = port;
    ctx.app = `http://localhost:${port}`;
    ctx.env = { ...process.env, OA_DATA_DIR: data, OA_PORT: String(port), OA_BIND: '127.0.0.1', OA_APP_ORIGIN: ctx.app, OA_CONTENT_ORIGIN: `http://{id}.content.localhost:${port}` };
    for (const name of ['OA_OWNER_KEY', 'OA_SIGNING_KEYS', 'OA_CONTENT_SAME_SITE', 'OA_PAGE_NETWORK', 'OA_FRAME_ANCESTORS']) delete ctx.env[name];
    const importFolder = folder => {
      const out = spawnSync(process.execPath, [MAIN, 'import', folder], { env: ctx.env, encoding: 'utf8', timeout: 60000 });
      assert.equal(out.status, 0, `import failed: ${out.stderr}`);
      const id = /as (art_[0-9a-z]+)/.exec(out.stdout)?.[1];
      assert.ok(id, out.stdout);
      return id;
    };
    ctx.totals = importFolder(pageFolder('totals', TOTALS, { db: true, user: true }));
    ctx.sheet = importFolder(SHEETS);
    ctx.report = importFolder(pageFolder('report', report(ctx.totals, ctx.sheet)));
    ctx.log = '';
    ctx.host = spawn(process.execPath, [MAIN, 'serve'], { env: ctx.env, stdio: ['ignore', 'pipe', 'pipe'] });
    ctx.host.stdout.on('data', chunk => (ctx.log += chunk));
    ctx.host.stderr.on('data', chunk => (ctx.log += chunk));
    ctx.stopHost = () => ctx.host.exitCode === null && ctx.host.kill('SIGKILL');
    process.on('exit', ctx.stopHost);
    const signIn = () => /(http:\/\/\S+\/auth\/sign-in#key=\S+)/.exec(ctx.log)?.[1];
    await until(signIn, 30000);
    assert.ok(signIn(), `the host printed no sign-in address:\n${ctx.log}`);
    ctx.owner = await launch({ width: 1100, height: 900 });
    ctx.guest = await launch({ width: 1100, height: 900 });
    const home = await ctx.owner.load(signIn(), { ready: "document.getElementById('key')?.value.length > 0", ignore: IGNORE });
    await clickOn(home, "document.querySelector('form[action=\"/auth/owner-key\"] button[type=submit]')", 'Sign in');
    assert.ok(await home.waitFor(`location.href === ${JSON.stringify(`${ctx.app}/`)}`, 20000), 'signed in');
    ctx.page = await ctx.owner.load(`${ctx.app}/a/${ctx.report}`, { ready: `${IN_REPORT} && document.body.dataset.ready === 'yes'`, ignore: IGNORE });
  });

  after(async () => {
    await ctx.owner?.close();
    await ctx.guest?.close();
    if (ctx.host) {
      const exited = new Promise(resolve => (ctx.host.exitCode !== null ? resolve() : ctx.host.once('exit', resolve)));
      ctx.host.kill('SIGTERM');
      await Promise.race([exited, sleep(5000)]);
      ctx.stopHost();
      process.off('exit', ctx.stopHost);
    }
    removeTmp();
  });

  it('frames an artifact\'s Shell from its own app only when it is asked for as an embed', T, async () => {
    const headers = await ctx.page.evaluate(`Promise.all(['', '?open_artifacts_embed=1'].map(q => fetch('/a/${ctx.totals}' + q).then(r => ({ csp: r.headers.get('content-security-policy'), xfo: r.headers.get('x-frame-options'), status: r.status }))))`);
    const ancestors = csp => /frame-ancestors ([^;]+)/.exec(csp)?.[1];
    assert.equal(headers[0].status, 200);
    assert.equal(ancestors(headers[0].csp), "'none'", 'a plain visit may not be framed');
    assert.equal(ancestors(headers[1].csp), "'self'", 'an embed may be framed by the app itself');
    assert.equal(headers[1].xfo, 'DENY', 'older browsers still refuse');
    assert.match(/frame-src ([^;]+)/.exec(headers[1].csp)?.[1] ?? '', /'self'/, 'the Shell may frame the app');
    const refused = await ctx.page.evaluate(`fetch('/a/art_gone0000000?open_artifacts_embed=1').then(r => ({ status: r.status, csp: r.headers.get('content-security-policy') }))`);
    assert.notEqual(refused.status, 200);
    assert.equal(ancestors(refused.csp), "'none'", 'an answer that is not the Shell is never framed');
  });

  it('draws the other artifacts over the report, live, following their height', T, async () => {
    assert.equal(await inReport(ctx.page, 'window.hasEmbed'), true, 'a site gives the page embed');
    // The view-only embeds are below the fold once the whole one has grown: their overlays load when they show.
    await poll(() => inReport(ctx.page, "document.getElementById('whole').getBoundingClientRect().height > 1000"));
    for (const id of ['ro', 'sheet']) {
      await inReport(ctx.page, `(document.getElementById('${id}').scrollIntoView(), true)`);
      await sleep(400);
    }
    const states = await poll(async () => {
      const s = await inReport(ctx.page, 'window.states');
      return s && ['whole', 'part', 'ro', 'sheet'].every(n => s[n]?.status === 'live') ? s : null;
    }, 40000);
    if (!states) {
      const layer = await ctx.page.evaluate("window === window.top ? (document.querySelector('[data-embed-layer]')?.outerHTML ?? 'no layer').slice(0, 3000) : ''");
      const frames = await ctx.page.evaluateAll('location.href');
      assert.fail(`the four embeds go live: ${JSON.stringify(await inReport(ctx.page, 'window.states'))}\nlayer: ${layer}\nframes: ${JSON.stringify(frames)}\nproblems: ${ctx.page.problems.join('\n')}\n${ctx.log.slice(-1500)}`);
    }
    const shown = await poll(async () => {
      const pages = await inTotals(ctx.page, "document.getElementById('state').textContent === 'ready' && { hash: location.hash, canEdit: document.documentElement.dataset.canEdit }");
      return pages.filter(Boolean).length === 3 ? pages : null;
    });
    assert.ok(shown, `three totals pages are running: ${JSON.stringify(await inTotals(ctx.page, "({ hash: location.hash, state: document.getElementById('state').textContent, err: window.__err })"))}`);
    assert.deepEqual(shown.map(p => p.hash).sort(), ['', '', '#totals']);
    // Every embed is an overlay of the Shell, at the app's own /a/<id>, view-only where asked.
    const drawn = await overlays(ctx.page);
    const of = id => drawn.filter(o => new URL(o.src).pathname === `/a/${id}`);
    assert.equal(of(ctx.totals).length, 3, JSON.stringify(drawn));
    assert.equal(of(ctx.sheet).length, 1, JSON.stringify(drawn));
    for (const o of drawn) {
      const url = new URL(o.src);
      assert.equal(url.origin, ctx.app);
      assert.equal(url.searchParams.get('toolbar'), '0');
      assert.equal(url.searchParams.get('ask'), '0');
    }
    assert.equal(drawn.filter(o => new URL(o.src).searchParams.get('open_artifacts_card') === 'read').length, 2, 'the view-only totals and the sheet');
    assert.ok(of(ctx.totals).some(o => new URL(o.src).hash === '#totals'), 'the part');
    // The spreadsheet's editor runs in its overlay.
    assert.ok(await poll(async () => (await ctx.page.evaluateAll("location.hostname.endsWith('.content.localhost') && !!document.querySelector('[role=grid], .sheet, canvas, table')")).includes(true)), 'the sheet shows');
    // The whole page's element follows its height; the part, which got input and does not call fit(), keeps 480 + 44.
    const heights = await inReport(ctx.page, "({ whole: document.getElementById('whole').getBoundingClientRect().height, part: document.getElementById('part').getBoundingClientRect().height, link: document.getElementById('whole-link').getBoundingClientRect().height })");
    assert.ok(heights.whole > 1000, JSON.stringify(heights));
    assert.equal(heights.link, 0, 'the element\'s own link is not shown while the embed is');
    assert.ok(heights.part >= 520 && heights.part <= 532, `the part keeps 480 px plus the 44 px footer: ${heights.part}`);
  });

  it('puts each overlay where its element is, and keeps it there as the report scrolls', T, async () => {
    const where = async () => {
      await sleep(300);
      // The report's element, moved into the top document by its two frames (the Shell's and the inner shell's).
      const rects = await ctx.page.evaluateAll(`(() => {
        if (${IN_REPORT}) { const r = document.getElementById('part').getBoundingClientRect(); return { el: [r.x, r.y, r.width] }; }
        const outer = window === window.top || (location.hostname.endsWith('.content.localhost') && location.pathname.startsWith('/page/'));
        const f = outer && [...document.querySelectorAll('iframe')].find(f => !f.src.includes('open_artifacts_embed'));
        if (!f) return undefined;
        const r = f.getBoundingClientRect();
        return { frame: [r.x + f.clientLeft, r.y + f.clientTop] };
      })()`);
      const el = rects.find(r => r?.el)?.el;
      const frames = rects.filter(r => r?.frame);
      const [x, y] = frames.reduce(([a, b], f) => [a + f.frame[0], b + f.frame[1]], [el[0], el[1]]);
      const part = (await overlays(ctx.page)).find(o => new URL(o.src).hash === '#totals');
      return { el: [x, y, el[2]], overlay: part && [part.x, part.y, part.width] };
    };
    await inReport(ctx.page, '(window.scrollTo(0, 0), true)');
    const first = await where();
    assert.ok(first.overlay, 'the part has an overlay');
    assert.ok(Math.abs(first.overlay[0] - first.el[0]) <= 3 && Math.abs(first.overlay[1] - first.el[1]) <= 3, `the overlay sits on its element: ${JSON.stringify(first)}`);
    // A wheel over the part (whose page cannot scroll) scrolls the report.
    const at = [first.el[0] + first.el[2] / 2, first.el[1] + 200];
    await ctx.page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at[0], y: at[1] });
    await ctx.page.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at[0], y: at[1], deltaX: 0, deltaY: 240 });
    const scrolled = await poll(() => inReport(ctx.page, 'window.scrollY > 100 && window.scrollY'), 5000);
    assert.ok(scrolled, `a wheel over the embed scrolls the report: ${await inReport(ctx.page, 'window.scrollY')}`);
    const moved = await where();
    assert.ok(moved.el[1] < first.el[1] - 100, JSON.stringify(moved));
    assert.ok(Math.abs(moved.overlay[1] - moved.el[1]) <= 3, `the overlay follows its element: ${JSON.stringify(moved)}`);
    await inReport(ctx.page, '(window.scrollTo(0, 0), true)');
  });

  it('passes input in, and hears what the embedded page emits', T, async () => {
    assert.ok(await poll(async () => (await inTotals(ctx.page, "location.hash === '#totals' && document.getElementById('input').textContent")).includes('{"region":"EU"}')), 'the part got its input');
    assert.ok(await poll(() => inReport(ctx.page, "window.msgs.some(([n, d]) => n === 'part' && d?.got?.region === 'EU')")), 'the report heard the emit');
    await inReport(ctx.page, "window.views.part.update({ tool: 'render_artifact', input: { slug: " + JSON.stringify(`${ctx.totals}#totals`) + ", input: { region: 'US' } } }).then(() => true)");
    assert.ok(await poll(async () => (await inTotals(ctx.page, "location.hash === '#totals' && document.getElementById('input').textContent")).includes('{"region":"US"}')), 'the new input arrived');
    assert.ok(await poll(() => inReport(ctx.page, "window.msgs.some(([n, d]) => n === 'part' && d?.got?.region === 'US')")), 'and its emit came back');
    const inputs = await inTotals(ctx.page, "location.hash === '' ? document.getElementById('input').textContent : undefined");
    assert.deepEqual(inputs, ['none', 'none'], 'the whole pages got no input');
  });

  it('keeps a view-only embed from saving', T, async () => {
    await inTotals(ctx.page, "location.hash === '' ? (document.getElementById('add').click(), true) : undefined");
    const writes = await poll(async () => {
      const w = await inTotals(ctx.page, "location.hash === '' ? { canEdit: document.documentElement.dataset.canEdit, write: document.getElementById('write').textContent } : undefined");
      return w.length === 2 && w.every(x => x.write) ? w : null;
    });
    assert.ok(writes, 'both whole embeds answered the click');
    const byEdit = Object.fromEntries(writes.map(w => [w.canEdit, w.write]));
    assert.equal(byEdit.true, 'saved', 'the editable embed saves');
    assert.ok(byEdit.false && byEdit.false !== 'saved', `the view-only embed does not, and says why: ${byEdit.false}`);
  });

  it('opens the artifact in a new tab from the overlay\'s footer', T, async () => {
    await inReport(ctx.page, "(document.getElementById('whole').scrollIntoView({ block: 'end' }), true)");
    // The footer is the Shell's: its Open button, beside the whole embed's frame. The overlay takes the pointer once it
    // has stayed in place a moment.
    await sleep(900);
    const at = await ctx.page.evaluate(`(() => {
      const f = [...document.querySelectorAll('iframe')].find(f => f.src.includes('open_artifacts_embed=1') && new URL(f.src).pathname === '/a/${ctx.totals}' && !new URL(f.src).hash && !f.src.includes('open_artifacts_card'));
      let box = f;
      while (box && !box.querySelector('button')) box = box.parentElement;
      const b = box && [...box.querySelectorAll('button')].find(b => /open/i.test(b.textContent));
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return [r.x + r.width / 2, r.y + r.height / 2];
    })()`);
    assert.ok(at, 'the overlay has an Open button');
    await ctx.page.click(...at);
    const opened = await poll(async () => {
      const { targetInfos } = await ctx.page.cdp('Target.getTargets').catch(() => ({ targetInfos: [] }));
      return targetInfos.find(t => t.type === 'page' && t.url.startsWith(`${ctx.app}/a/${ctx.totals}`) && !t.url.includes('open_artifacts_embed'));
    }, 10000);
    assert.ok(opened, 'a tab with the totals page opened');
  });

  it('refuses itself and a missing artifact, and an embedded page embeds nothing', T, async () => {
    const states = await inReport(ctx.page, 'window.states');
    assert.deepEqual(states.self, { status: 'blocked', reason: 'self' });
    assert.deepEqual(states.missing, { status: 'blocked', reason: 'not_found' });
    const words = await inReport(ctx.page, "['self-words', 'missing-words'].map(id => document.getElementById(id).getBoundingClientRect().height)");
    assert.ok(words.every(h => h > 0), `the words show: ${JSON.stringify(words)}`);
    const nested = await inTotals(ctx.page, "location.hash === '' ? window.openArtifacts.use('embed').then(async e => { const v = await e.render(document.getElementById('totals'), { slug: " + JSON.stringify(ctx.report) + " }); const s = v.status; v.remove(); return { embedded: e.embedded, s }; }) : undefined");
    assert.deepEqual(nested, [{ embedded: true, s: 'blocked' }, { embedded: true, s: 'blocked' }]);
  });

  it('takes an embed away with its overlay', T, async () => {
    await inReport(ctx.page, '(window.views.ro.remove(), true)');
    assert.ok(await poll(async () => (await inTotals(ctx.page, 'true')).length === 2), 'removing an embed takes its page away');
    assert.equal((await overlays(ctx.page)).filter(o => new URL(o.src).pathname === `/a/${ctx.totals}`).length, 2);
    assert.ok(await inReport(ctx.page, "document.querySelector('#ro p').getBoundingClientRect().height > 0"), 'and its words show again');
    assert.deepEqual(ctx.page.problems, []);
  });

  it('keeps an embed the person used running a moment after it is taken away, out of reach', T, async () => {
    // An earlier test opened a tab over this one.
    await ctx.page.cdp('Page.bringToFront');
    await inReport(ctx.page, "(document.getElementById('whole').scrollIntoView({ block: 'start' }), true)");
    // The overlay takes the pointer once it has stayed in place a moment.
    await sleep(900);
    const whole = (await overlays(ctx.page)).find(o => new URL(o.src).pathname === `/a/${ctx.totals}` && !new URL(o.src).hash);
    await ctx.page.click(whole.x + 200, whole.y + 60);
    assert.ok(await poll(async () => (await inTotals(ctx.page, 'document.hasFocus()')).includes(true)), 'the press went into the embed');
    await sleep(400);
    await inReport(ctx.page, '(window.views.whole.remove(), true)');
    await sleep(300);
    assert.equal((await inTotals(ctx.page, 'true')).length, 2, 'it was cut off at once');
    assert.deepEqual(await inTotals(ctx.page, 'document.hasFocus()'), [false, false], 'it gave the keyboard back');
    assert.ok(await inReport(ctx.page, "document.getElementById('whole-link').getBoundingClientRect().height > 0"), 'the element shows its own words meanwhile');
    assert.ok(await poll(async () => (await inTotals(ctx.page, 'true')).length === 1, 9000), 'it was never taken away');
  });

  it('shows a viewer only what they may open themselves', T, async () => {
    // The report shared by link as viewer: the guest opens it, but the totals page and the sheet are not shared with
    // them, so their embeds are refused (as an artifact that is not there), and the elements' own words show.
    const share = await ctx.page.evaluate(`fetch('/api/open-artifacts.artifact.share', { method: 'POST', headers: { 'content-type': 'application/json' }, body: ${JSON.stringify(JSON.stringify({ id: ctx.report, access: 'link', links: { viewer: true } }))} }).then(r => r.json())`);
    assert.ok(share.links?.viewer?.url, JSON.stringify(share));
    const join = await ctx.guest.load(share.links.viewer.url, { ready: "document.querySelector('input[name=name]')", ignore: IGNORE });
    await clickOn(join, "document.querySelector('input[name=name]')", 'the name field');
    await join.type('Vic');
    await clickOn(join, "document.querySelector('form button[type=submit]')", 'Open it');
    assert.ok(await join.waitFor(`location.pathname === '/a/${ctx.report}'`, 20000));
    const states = await poll(async () => {
      const s = await inReport(join, "document.body.dataset.ready === 'yes' && window.states");
      return s && ['whole', 'part', 'ro', 'sheet'].every(n => s[n]?.status === 'blocked') ? s : null;
    });
    assert.ok(states, `the guest's embeds are refused: ${JSON.stringify(await inReport(join, 'window.states'))}`);
    for (const name of ['whole', 'part', 'ro', 'sheet']) assert.deepEqual(states[name], { status: 'blocked', reason: 'not_found' }, name);
    assert.deepEqual(await overlays(join), [], 'nothing is drawn over the guest\'s report');
    assert.ok(await inReport(join, "document.getElementById('whole-link').getBoundingClientRect().height > 0"), 'the element\'s own link shows');
    assert.equal((await inTotals(join, 'true')).length, 0, 'no totals page runs for the guest');
  });
});
