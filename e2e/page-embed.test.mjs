// End-to-end test of a page that shows other artifacts live inside its elements (`use('embed')`), in Chrome: a real
// daemon (in this process, from source, in a temporary home), two pages made the way an agent makes them, the report
// opened in the Shell. The report embeds the totals page whole, one part of it (`#totals`, with input), and view-only,
// and asks for itself and for an artifact that does not exist.
//
// Frames, from the top: the report's Shell, its inner shell, the report; inside the report, each embed's Shell, its
// inner shell, the totals page.
//
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
/** In a page's own frame. */
const IN_PAGE = "location.hostname.endsWith('.frame.localhost')";
const IN_REPORT = `(${IN_PAGE} && document.title === 'Q3 report')`;
const IN_TOTALS = `(${IN_PAGE} && document.title === 'Q3 totals')`;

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

/** The page that embeds: five elements, each with words of its own for when the embed does not show. */
function report(totals, self) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Q3 report</title>
<meta name="description" content="The quarter's report, with the totals page shown live in it.">
<style>
  body { margin: 0; padding: 24px; font: 16px system-ui, sans-serif; background: #fff; color: #111; }
  .slot { margin: 16px 0; }
</style></head>
<body>
<h1>Q3 report</h1>
<div id="whole" class="slot" title="Q3 totals"><a id="whole-link" href="#">Open the Q3 totals</a></div>
<div id="part" class="slot"><p>The totals.</p></div>
<div id="ro" class="slot"><p>The totals, view only.</p></div>
<div id="self" class="slot"><p id="self-words">This report.</p></div>
<div id="missing" class="slot"><p id="missing-words">A page that is gone.</p></div>
<script>
  (async () => {
    window.views = {};
    window.states = {};
    window.msgs = [];
    const embed = await window.openArtifacts.use('embed');
    const show = async (name, call) => {
      const view = await embed.render(document.getElementById(name), call);
      window.views[name] = view;
      window.states[name] = view.reason ? { status: view.status, reason: view.reason } : { status: view.status };
      view.onStatus((s) => { window.states[name] = s; });
      view.onMessage((data) => window.msgs.push([name, data]));
    };
    await show('whole', { slug: ${JSON.stringify(totals)} });
    // The tool-call form a page made elsewhere may use.
    await show('part', { tool: 'render_artifact', input: { slug: ${JSON.stringify(`${totals}#totals`)}, input: { region: 'EU' } } });
    await show('ro', { slug: ${JSON.stringify(totals)}, editable: false });
    await show('self', { slug: ${JSON.stringify(self)} });
    await show('missing', { slug: 'art_gone0000000' });
    document.body.dataset.ready = 'yes';
  })();
</script>
</body></html>
`;
}

describe('a page that embeds other artifacts', { skip: skip() }, () => {
  const ctx = {};
  const call = async (tool, args) => {
    const out = await ctx.daemon.tools.call(tool, args, ctx.caller);
    assert.equal(out.error, undefined, JSON.stringify(out.error));
    return out;
  };
  /** What the report answers for `expression`, or undefined. */
  const inReport = async (expression) => (await ctx.page.evaluateAll(`${IN_REPORT} ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined);
  /** What each embedded totals page answers for `expression`. */
  const inTotals = async (expression) => (await ctx.page.evaluateAll(`${IN_TOTALS} ? (${expression}) : undefined`).catch(() => [])).filter(v => v !== undefined);
  /** What each totals page embedded whole (no `#totals`: the editable one and the view-only one) answers. */
  const inWhole = (expression) => inTotals(`location.hash === '' ? (${expression}) : undefined`);
  async function until(fn, ms = 20000) {
    const end = Date.now() + ms;
    for (;;) {
      const value = await fn();
      if (value || Date.now() > end) return value;
      await sleep(150);
    }
  }

  before(async () => {
    const tmp = tmpDir('page-embed');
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
    ctx.caller = { harness: 'dsh', session: 'e2e-page-embed', workspace };
    const totals = await call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title: 'Q3 totals', capabilities: { db: true, user: true }, open: 'never' });
    await call('Artifact', { action: 'publish', url: totals.url, files: { 'index.html': TOTALS } });
    ctx.totals = { url: totals.url, id: ctx.daemon.store.require(totals.url).id };
    const made = await call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title: 'Q3 report', capabilities: {}, open: 'never' });
    ctx.report = { url: made.url, id: ctx.daemon.store.require(made.url).id };
    await call('Artifact', { action: 'publish', url: made.url, files: { 'index.html': report(ctx.totals.id, ctx.report.id) } });
    ctx.browser = await launch({ width: 1100, height: 900 });
    ctx.page = await ctx.browser.load(`${ctx.daemon.origin}/a/${ctx.report.id}`, {
      ready: `${IN_REPORT} && document.body.dataset.ready === 'yes'`,
      ignore: [/favicon\.ico/],
    });
  });

  after(async () => {
    await ctx.browser?.close();
    await ctx.daemon?.close();
    removeTmp();
  });

  it('shows the other page live, whole and one part of it, following its height', T, async () => {
    // The view-only embed is below the fold once the whole one has grown: its frame loads lazily, when it comes near.
    await until(() => inReport("document.getElementById('whole').getBoundingClientRect().height > 1000"));
    await inReport("(document.getElementById('ro').scrollIntoView(), true)");
    const states = await until(async () => {
      const s = await inReport('window.states');
      return s && ['whole', 'part', 'ro'].every(n => s[n]?.status === 'live') ? s : null;
    });
    assert.ok(states, `the three embeds go live: ${JSON.stringify(await inReport('window.states'))}`);
    // Each embed is the totals page itself, running: three of them, one at its #totals part.
    const shown = await until(async () => {
      const pages = await inTotals("document.getElementById('state').textContent === 'ready' && { hash: location.hash, canEdit: document.documentElement.dataset.canEdit }");
      return pages.filter(Boolean).length === 3 ? pages : null;
    });
    assert.ok(shown, `three totals pages are running inside the report: ${JSON.stringify(await inTotals("({ hash: location.hash, state: document.getElementById('state').textContent, err: window.__err })"))}`);
    assert.deepEqual(shown.map(p => p.hash).sort(), ['', '', '#totals']);
    // The element follows the whole page's height (more than 900 px of it) and its words are not shown; the part, which
    // got input and does not call fit(), keeps the default height.
    const heights = await until(async () => {
      const h = await inReport("({ whole: document.getElementById('whole').getBoundingClientRect().height, part: document.getElementById('part').getBoundingClientRect().height, link: document.getElementById('whole-link').getBoundingClientRect().height })");
      return h && h.whole > 1000 ? h : null;
    });
    assert.ok(heights, `the whole page's element grows to its content: ${JSON.stringify(await inReport("document.getElementById('whole').getBoundingClientRect().height"))}`);
    assert.equal(heights.link, 0, 'the element\'s own link is not shown while the embed is');
    assert.ok(heights.part >= 520 && heights.part <= 532, `the part keeps 480 px plus the 44 px footer: ${heights.part}`);
  });

  it('passes input in, and hears what the embedded page emits', T, async () => {
    assert.ok(await until(async () => (await inTotals("location.hash === '#totals' && document.getElementById('input').textContent")).includes('{"region":"EU"}')), 'the part got its input');
    assert.ok(await until(() => inReport("window.msgs.some(([n, d]) => n === 'part' && d?.got?.region === 'EU')")), 'the report heard the emit');
    await inReport("window.views.part.update({ tool: 'render_artifact', input: { slug: " + JSON.stringify(`${ctx.totals.id}#totals`) + ", input: { region: 'US' } } }).then(() => true)");
    assert.ok(await until(async () => (await inTotals("location.hash === '#totals' && document.getElementById('input').textContent")).includes('{"region":"US"}')), 'the new input arrived');
    assert.ok(await until(() => inReport("window.msgs.some(([n, d]) => n === 'part' && d?.got?.region === 'US')")), 'and its emit came back');
    // The whole page got no input.
    const inputs = await inWhole("document.getElementById('input').textContent");
    assert.deepEqual(inputs, ['none', 'none']);
  });

  it('keeps a view-only embed from saving', T, async () => {
    const before = fs.existsSync(path.join(ctx.daemon.store.require(ctx.totals.url).root, 'db', 'votes')) ? fs.readdirSync(path.join(ctx.daemon.store.require(ctx.totals.url).root, 'db', 'votes')).length : 0;
    await inWhole("(document.getElementById('add').click(), true)");
    const writes = await until(async () => {
      const w = await inWhole("({ canEdit: document.documentElement.dataset.canEdit, write: document.getElementById('write').textContent })");
      return w.length === 2 && w.every(x => x.write) ? w : null;
    });
    assert.ok(writes, 'both whole embeds answered the click');
    const byEdit = Object.fromEntries(writes.map(w => [w.canEdit, w.write]));
    assert.equal(byEdit.true, 'saved', 'the editable embed saves');
    assert.notEqual(byEdit.false, 'saved', 'the view-only embed does not');
    assert.ok(byEdit.false, 'and says why');
    const root = ctx.daemon.store.require(ctx.totals.url).root;
    assert.equal(fs.readdirSync(path.join(root, 'db', 'votes')).length, before + 1, 'one vote was stored');
  });

  it('opens the artifact in a new tab from the embed\'s footer', T, async () => {
    // The Open button is in the element's closed shadow root: the real mouse clicks it, at the right of the footer
    // (the element's bottom 44 px), through the Shell's frame and the inner shell's.
    // Scrolling and a late height change can move the footer while the mouse crosses the two frames.
    let previous;
    const target = await until(async () => {
      const rects = await ctx.page.evaluateAll(`(() => {
        if (${IN_REPORT}) {
          const whole = document.getElementById('whole');
          whole.scrollIntoView({ block: 'end', behavior: 'instant' });
          const r = whole.getBoundingClientRect();
          const at = [r.right - 38, r.bottom - 22];
          return document.elementFromPoint(...at) === whole ? { at } : undefined;
        }
        const shell = window === window.top || (location.pathname.startsWith('/f/') && new URLSearchParams(location.search).get('open_artifacts_id') === ${JSON.stringify(ctx.report.id)});
        const f = shell && document.querySelector('iframe');
        if (!f) return undefined;
        const r = f.getBoundingClientRect();
        return { frame: [r.x + f.clientLeft, r.y + f.clientTop] };
      })()`);
      const at = rects.find(r => r?.at)?.at;
      const frames = rects.filter(r => r?.frame);
      const point = at && frames.length === 2 ? frames.reduce(([x, y], f) => [x + f.frame[0], y + f.frame[1]], at) : null;
      const stable = point && previous && point.every((value, i) => value === previous[i]);
      previous = point;
      return stable ? point : null;
    }, 10000);
    assert.ok(target, 'the Open button is visible and stable inside the report’s two frames');
    await ctx.page.click(...target);
    const opened = await until(async () => {
      const { targetInfos } = await ctx.page.cdp('Target.getTargets').catch(() => ({ targetInfos: [] }));
      return targetInfos.find(t => t.type === 'page' && t.url.startsWith(`${ctx.daemon.origin}/a/${ctx.totals.id}`) && !t.url.includes('open_artifacts_embed'));
    }, 10000);
    assert.ok(opened, 'a tab with the totals page opened');
  });

  it('refuses itself and a missing artifact, showing the element\'s own words', T, async () => {
    const states = await inReport('window.states');
    assert.deepEqual(states.self, { status: 'blocked', reason: 'self' });
    assert.deepEqual(states.missing, { status: 'blocked', reason: 'not_found' });
    const words = await inReport("['self-words', 'missing-words'].map(id => document.getElementById(id).getBoundingClientRect().height)");
    assert.ok(words.every(h => h > 0), `the words show: ${JSON.stringify(words)}`);
  });

  it('refuses to embed again from inside an embed, and takes an embed away', T, async () => {
    // Inside an embed, embedding again is refused.
    const nested = await inWhole("window.openArtifacts.use('embed').then(async e => { const v = await e.render(document.getElementById('totals'), { slug: " + JSON.stringify(ctx.report.id) + " }); const s = v.status; v.remove(); return { embedded: e.embedded, s }; })");
    assert.deepEqual(nested, [{ embedded: true, s: 'blocked' }, { embedded: true, s: 'blocked' }]);
    await inReport("(window.views.ro.remove(), true)");
    const after = await until(async () => (await inTotals('true')).length === 2);
    assert.ok(after, 'removing an embed takes its page away');
    assert.ok(await inReport("document.querySelector('#ro p').getBoundingClientRect().height > 0"), 'and its words show again');
    assert.deepEqual(ctx.page.problems, []);
  });
});
