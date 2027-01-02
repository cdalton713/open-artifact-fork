// End-to-end test of a page's `sample` on the Node site (`packages/host`) with the viewer's own key, in Chrome: the
// real host on a free port (its app on `localhost`, each artifact on its own `*.content.localhost` origins), page and
// Sheets artifacts imported into it (`open-artifacts-host import`), and the fake model server, which the browser calls
// straight from the outer Shell.
//
// - The owner opens the page and clicks Summarize: the Shell's consent dialog has no source; one added from it (the
//   form says the key stays in this browser and goes only to the endpoint) streams the answer. The request reached the
//   fake from the app origin (it carries an `Origin` header), with the key; neither the site's log nor its data folder
//   ever holds the key.
// - A reload keeps the permission and the key: another call opens no dialog. The AI models panel counts the calls.
// - Sheets on the same site: Suggest tools runs through the same key (one dialog for the sheet, then the tool named).
// - Another visitor (anonymous, on the page made public) has no key: their dialog lists no source, and offers "this
//   page" only (the owner's offered every Page artifact and every artifact too).
// - Sign-out forgets the owner's key in this browser (the permissions and usage stay).
// - `OA_SAMPLE_ENDPOINTS=https://api.example.com`: Settings → Models refuses the fake's endpoint, naming the allowed one.
// - `OA_SAMPLE=off`: no Models tab, no dialog, no AI mark; the page's call is refused.
// These two hosts also have `OA_MEDIA=off`: media has its own rows in Models and its own connect-src
// (`host-media.test.mjs`).
//
// The Cloudflare host runs the same Shell and the same `sample` hand-off (`sampleByShell` in its frames), with the
// same settings and CSP from the host core: its unit tests cover it (`packages/host-cloudflare/test/config.test.ts`,
// `page-room.test.ts`), as a Worker is not run here.
//
// OA_E2E_SHOTS=<folder> saves screenshots of the steps (en-*.png in English and the light theme, zh-*.png in Simplified
// Chinese and the dark theme).
//
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots, useBrowserPool } from './lib/browser.mjs';
useBrowserPool();
import { until } from './lib/http.mjs';
import { byText, clickOn } from './lib/host-page.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir, typePath } from './lib/target.mjs';

const T = { timeout: 240000 };
const MAIN = path.join(repoRoot, 'packages', 'host', 'src', 'node', 'main.ts');
const FIXTURE = path.join(repoRoot, 'e2e', 'fixtures', 'page-sample', 'index.html');
const SHEETS = path.join(repoRoot, 'test-artifacts', 'sheets', 'sales');
/** In the page's own frame (a page host: `<idlabel>--<24 base32>`). */
const IN_PAGE = "/^art-[0-9a-z]+--[a-z2-7]{24}\\.content\\.localhost$/.test(location.hostname) && !!window.runs";
const KEY = 'sk-e2e-site-viewer-key-7d3a9c1f';
const SUMMARY = 'Open Artifacts keeps each artifact as a folder, and a page can ask a model once allowed.';
const shots = screenshots();

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const built = ['dist/daemon/shell/index.html', 'dist/daemon/home/index.html', 'dist/daemon/frame-host/client/shell.html'];
  const missing = built.filter(f => !fs.existsSync(path.join(repoRoot, f)));
  if (missing.length) return `not built (npm run build): no ${missing.join(', ')}`;
  return fs.existsSync(path.join(typePath('sheets'), 'scripts', 'editors', 'sheets', 'index.html')) ? false : 'sheets is not built (npm run build)';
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
/** What `fn` answers once it answers something truthy (or its last answer after `ms`). */
async function poll(fn, ms = 5000, step = 100) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await fn();
    if (value || Date.now() >= end) return value;
    await sleep(step);
  }
}
const chunksOf = text => text.match(/.{1,18}(\s|$)/g);
const STILL = "!document.querySelector('[data-starting-style], [data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running')";
const IGNORE = [/favicon\.ico/, /not_granted|tools_unavailable|server_not_connected|forbidden|not available/i, /HTTP 40[134]/, /Failed to load resource/, /Content Security Policy|Refused to connect/];

/** The host on a free port with its own data folder, the folders imported into it; resolves once it printed its sign-in. */
async function startHost(name, env = {}, imports = []) {
  const data = path.join(tmpDir(`host-sample-${name}`), 'data');
  const port = await freePort();
  const app = `http://localhost:${port}`;
  const hostEnv = { ...process.env, OA_DATA_DIR: data, OA_PORT: String(port), OA_BIND: '127.0.0.1', OA_APP_ORIGIN: app, OA_CONTENT_ORIGIN: `http://{id}.content.localhost:${port}`, ...env };
  for (const variable of ['OA_OWNER_KEY', 'OA_SIGNING_KEYS', 'OA_CONTENT_SAME_SITE', 'OA_PAGE_NETWORK', ...(env.OA_SAMPLE ? [] : ['OA_SAMPLE']), ...(env.OA_SAMPLE_ENDPOINTS ? [] : ['OA_SAMPLE_ENDPOINTS']), 'OA_MEDIA', 'OA_MEDIA_ENDPOINTS']) {
    if (!(variable in env)) delete hostEnv[variable];
  }
  const ids = {};
  for (const [key, folder] of imports) {
    const out = spawnSync(process.execPath, [MAIN, 'import', folder], { env: hostEnv, encoding: 'utf8', timeout: 60000 });
    assert.equal(out.status, 0, `import failed: ${out.stderr}`);
    ids[key] = /as (art_[0-9a-z]+)/.exec(out.stdout)?.[1];
    assert.ok(ids[key], out.stdout);
  }
  const host = { name, data, port, app, ids, log: '' };
  host.child = spawn(process.execPath, [MAIN, 'serve'], { env: hostEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  host.child.stdout.on('data', chunk => (host.log += chunk));
  host.child.stderr.on('data', chunk => (host.log += chunk));
  host.kill = () => host.child.exitCode === null && host.child.kill('SIGKILL');
  process.on('exit', host.kill);
  const signIn = () => /(http:\/\/\S+\/auth\/sign-in#key=\S+)/.exec(host.log)?.[1];
  await until(signIn, 30000);
  host.signIn = signIn();
  assert.ok(host.signIn, `the host printed no sign-in address:\n${host.log}`);
  return host;
}

async function stopHost(host) {
  if (!host) return;
  const exited = new Promise(resolve => (host.child.exitCode !== null ? resolve() : host.child.once('exit', resolve)));
  host.child.kill('SIGTERM');
  await Promise.race([exited, sleep(5000)]);
  host.kill();
  process.off('exit', host.kill);
}

/** A page folder declaring `sample` (and `more` capabilities), with the page-sample fixture. */
function pageFolder(title, more = {}) {
  const dir = tmpDir(`host-sample-page-${title.replace(/\W+/g, '-').toLowerCase()}`);
  fs.writeFileSync(path.join(dir, '.artifact.json'), JSON.stringify({ type: 'page', capabilities: { sample: {}, ...more } }));
  fs.writeFileSync(path.join(dir, 'index.html'), fs.readFileSync(FIXTURE, 'utf8').replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`));
  return dir;
}

/** Every file under a folder holding `text`. */
function filesHolding(dir, text) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath ?? entry.path, entry.name);
    try {
      if (fs.readFileSync(file).includes(text)) out.push(file);
    } catch {
      /* gone */
    }
  }
  return out;
}

describe('sample on the site with the viewer’s own key', { skip: skip() }, () => {
  const ctx = {};

  const inPage = async (page, expression) => (await page.evaluateAll(`(${IN_PAGE}) ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined);
  const runCount = async page => (await inPage(page, 'window.runs.length')) ?? 0;
  const lastRun = page => inPage(page, 'JSON.parse(JSON.stringify(window.runs.at(-1) ?? null))');
  const ended = (page, n, ms = 20000) =>
    poll(async () => {
      const run = await inPage(page, `JSON.parse(JSON.stringify(window.runs[${n - 1}] ?? null))`);
      return run?.ended ? run : null;
    }, ms);
  async function tap(page, selector, what) {
    await page.waitFor(`window === window.top && ${STILL}`, 5000);
    await clickOn(page, selector, what);
  }
  const q = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const fieldOf = label =>
    `(() => { const l = [...document.querySelectorAll('[data-model-source-form] label')].find(l => l.textContent.trim() === ${JSON.stringify(label)}); return l && document.getElementById(l.htmlFor); })()`;
  async function fill(page, label, text) {
    await tap(page, fieldOf(label), label);
    await page.press('a', { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin', commands: ['selectAll'] });
    await page.press('Delete');
    await page.type(text);
    assert.equal(await page.evaluate(`${fieldOf(label)}.value`), text, `${label} holds what was typed`);
  }
  const rowOf = text => `[...document.querySelectorAll('[data-grant-ask] label')].find(l => l.textContent.trim().startsWith(${JSON.stringify(text)}))`;
  const formText = page => page.evaluate("[...document.querySelectorAll('[data-model-source-form] [role=status], [data-model-source-form] [role=alert]')].map(e => e.textContent.trim()).join(' | ')");
  const dialogShown = page => page.evaluate("!!document.querySelector('[data-grant-ask]')").catch(() => false);
  async function waitDialog(page) {
    await page.cdp('Page.bringToFront', {});
    const open = await page.waitFor(`window === window.top && document.querySelector('[data-grant-ask]') && ${STILL}`, 15000);
    assert.ok(open, `the consent dialog opens (the page's last call: ${JSON.stringify(await lastRun(page).catch(() => null))}; ${page.problems.slice(-5).join(' / ')})`);
  }
  const waitNoDialog = async page => assert.ok(await page.waitFor("window === window.top && !document.querySelector('[role=dialog]')", 10000), 'the dialog closes');
  async function viewport(page, scheme = 'light') {
    await page.colorScheme(scheme);
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  }
  async function pointOf(page, selector) {
    const rects = await page.evaluateAll(`(() => {
      if (${IN_PAGE}) { const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); return r && { page: [r.x + r.width / 2, r.y + r.height / 2] }; }
      const f = document.querySelector('iframe'); if (!f) return undefined;
      const r = f.getBoundingClientRect(); return { frame: [r.x + f.clientLeft, r.y + f.clientTop] };
    })()`);
    const inner = rects.find(r => r?.page)?.page;
    assert.ok(inner, `no ${selector} in the page`);
    const outer = rects.filter(r => r?.frame);
    assert.equal(outer.length, 2, `the page sits in 2 frames: ${JSON.stringify(rects)}`);
    return outer.reduce(([x, y], f) => [x + f.frame[0], y + f.frame[1]], inner);
  }
  async function run(page, button = '#summarize') {
    await page.cdp('Page.bringToFront', {});
    const n = (await runCount(page)) + 1;
    ctx.asked = (ctx.asked ?? 0) + 1;
    await inPage(page, `(document.getElementById('text').value = ${JSON.stringify(`A page on the site, take ${ctx.asked}.`)}, true)`);
    await page.click(...(await pointOf(page, button)));
    await until(async () => (await runCount(page)) >= n, 8000);
    return n;
  }
  async function signIn(browser, host) {
    const home = await browser.load(host.signIn, { ready: "document.getElementById('key')?.value.length > 0", ignore: IGNORE });
    await clickOn(home, "document.querySelector('form[action=\"/auth/owner-key\"] button[type=submit]')", 'Sign in');
    assert.ok(await home.waitFor(`location.href === ${JSON.stringify(`${host.app}/`)}`, 20000), 'signed in');
    return home;
  }
  async function openPage(browser, host, id, scheme = 'light') {
    const page = await browser.load(`${host.app}/a/${id}`, { ready: `(${IN_PAGE}) && document.getElementById('status')?.dataset.ready === '1'`, ignore: IGNORE });
    await viewport(page, scheme);
    return page;
  }
  const stored = (page, prefix) => page.evaluate(`Object.keys(localStorage).filter(k => k.startsWith(${JSON.stringify(prefix)}))`);
  const panelOpen = page => page.waitFor(`window === window.top && document.querySelector('[data-shell-usage-panel]') && ${STILL}`, 10000);
  const todayInPanel = page => page.evaluate("Number([...document.querySelectorAll('[data-usage-period=today] td')][0]?.textContent.trim() ?? 0)");

  before(async () => {
    const { startFakeModel } = await import('../packages/model-gateway/testing/fake-model.ts');
    ctx.fake = await startFakeModel();
    ctx.site = await startHost('on', {}, [['page', pageFolder('Summarize')], ['sheet', SHEETS], ['mcp', pageFolder('Notes page', { mcp: { servers: [{ server: 'notes', tools: ['list_notes', 'add_note'] }] } })]]);
    assert.match(ctx.site.log, /models: viewer key \(any https endpoint\)/, 'the start says how sample is answered');
    ctx.owner = await launch({ width: 1280, height: 800 });
    ctx.visitor = await launch({ width: 1280, height: 800 });
  });

  after(async () => {
    await ctx.owner?.close();
    await ctx.visitor?.close();
    await ctx.zh?.close();
    await ctx.other?.close();
    for (const host of [ctx.site, ctx.listed, ctx.off]) await stopHost(host);
    await ctx.fake?.close();
    removeTmp();
  });

  it('consent, a key added in this browser, a streamed answer: the browser called the model, the site never saw the key', T, async () => {
    const { owner, site, fake } = ctx;
    await signIn(owner, site);
    const page = (ctx.page = await openPage(owner, site, site.ids.page));
    const n = await run(page);
    await waitDialog(page);
    assert.match(await page.evaluate("document.querySelector('[role=dialog]').textContent"), /Summarize wants to use an AI model/);
    assert.equal(await page.evaluate(`${byText('Allow this page')}.disabled`), true, 'no source yet');
    await shots(page, 'en-01-consent-empty.png');

    await tap(page, rowOf('Add a model source'), 'Add a model source…');
    assert.ok(await page.waitFor("document.querySelector('[data-model-source-form]')", 5000), 'the form opens in the dialog');
    const formWords = await page.evaluate("document.querySelector('[data-model-source-form]').textContent");
    assert.match(formWords, /Kept in this browser, for this account only/, 'the key is said to stay in this browser');
    assert.doesNotMatch(formWords, /\$\{/, 'no ${ENV} hint on a site');
    assert.ok(await page.evaluate("!!document.querySelector('[data-testid=source-tab-only]')"), '"this tab only" is offered');
    await fill(page, 'Name', 'Fake OpenAI');
    await fill(page, 'Endpoint', fake.baseUrls.openai);
    await fill(page, 'API key', KEY);
    await fill(page, 'Default model', 'fake-default');
    await tap(page, byText('Test connection'), 'Test connection');
    assert.ok(await page.waitFor("[...document.querySelectorAll('[data-model-source-form] [role=status]')].some(e => !/models:/.test(e.textContent))", 15000), `the test answers: ${await formText(page)}`);
    assert.doesNotMatch(await formText(page), /could not|error|HTTP/i);
    await shots(page, 'en-02-add-source.png');
    await tap(page, q('[data-model-source-form] button[type=submit]'), 'Save');
    assert.ok(await page.waitFor("!document.querySelector('[data-model-source-form]')", 10000), `saved: the form closes (${await formText(page)})`);
    assert.ok(await page.waitFor(`${rowOf('Fake OpenAI')}?.querySelector('input:checked')`, 5000), 'the new source is selected');
    // The owner's own artifact: the wider tiers are offered beside "Allow this page".
    assert.equal(await page.evaluate("!!document.querySelector('[data-grant-more]')"), true, 'the owner is offered every Page artifact and every artifact');

    fake.script({ text: chunksOf(SUMMARY), chunkDelayMs: 200, usage: { input: 40, output: 12 } });
    const from = fake.requests.length;
    await tap(page, byText('Allow this page'), 'Allow this page');
    await waitNoDialog(page);
    await until(async () => (await lastRun(page))?.updates.length >= 2, 10000);
    assert.equal((await lastRun(page)).ended, false, 'still streaming');
    await shots(page, 'en-03-streaming.png');
    const done = await ended(page, n);
    assert.equal(done.error, undefined, JSON.stringify(done.error));
    assert.equal(done.result.text, SUMMARY);
    assert.ok(done.updates.length >= 3, `several onText calls: ${done.updates.length}`);

    // From the browser: the request carries the app origin, and the key.
    const request = fake.requests.slice(from).find(r => r.protocol === 'openai');
    assert.ok(request, 'the fake got the call');
    assert.equal(request.headers.origin, site.app, 'sent by the page’s Shell in the browser');
    assert.equal(request.headers.authorization, `Bearer ${KEY}`);
    assert.ok(fake.preflights.some(p => p.headers.origin === site.app), 'the browser asked first (CORS)');
    // The key is in this browser, under the owner's account; never on the site.
    assert.deepEqual((await stored(page, 'oa.models.v1:')).length, 1);
    assert.equal(site.log.includes(KEY), false, 'not in the site’s log');
    assert.deepEqual(filesHolding(site.data, KEY), [], 'not in the site’s data');
    assert.ok(await page.waitFor("document.querySelector('[data-shell-ai-badge]')?.textContent.includes('Fake OpenAI')", 8000), 'the AI mark names the source');
    await shots(page, 'en-04-done.png');
  });

  it('a reload keeps the permission and the key; the panel’s numbers move', T, async () => {
    const page = ctx.page;
    await page.cdp('Page.reload', {});
    assert.ok(await page.waitFor(`(${IN_PAGE}) && document.getElementById('status')?.dataset.ready === '1' && window.runs.length === 0`, 20000), 'the page loads again');
    await tap(page, q('[data-shell-ai-badge]'), 'the AI mark');
    assert.ok(await panelOpen(page), 'the AI models panel opens');
    await page.waitFor("window === window.top && !document.querySelector('[role=dialog] .animate-spin')", 8000);
    const before = await todayInPanel(page);
    assert.equal(before, 1, 'one call today');
    await page.press('Escape');
    await page.waitFor(`window === window.top && !document.querySelector('[role=dialog]') && ${STILL}`, 8000);
    ctx.fake.script({ text: 'Allowed already.' });
    const done = await ended(page, await run(page));
    assert.equal(done.result?.text, 'Allowed already.', JSON.stringify(done.error));
    assert.equal(await dialogShown(page), false, 'no question');
    await tap(page, q('[data-shell-ai-badge]'), 'the AI mark');
    assert.ok(await panelOpen(page));
    assert.ok(await until(async () => (await todayInPanel(page)) === before + 1, 8000), 'today counts the call');
    await sleep(400);
    await page.waitFor(`window === window.top && ${STILL}`, 5000);
    await shots(page, 'en-05-panel.png');
    await page.press('Escape');
  });

  it('Sheets suggests a tool through the viewer’s key', T, async () => {
    const IN_SHEET = "!!document.querySelector('[role=grid]')";
    const inSheet = async (page, expression) => (await page.evaluateAll(`(${IN_SHEET}) ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined && v !== null);
    const cellWith = text => `[...document.querySelectorAll('[role=gridcell]')].find(cell => cell.textContent === ${JSON.stringify(text)})`;
    const menuItem = label => `[...document.querySelectorAll('[role^=menuitem]')].find(item => item.textContent.trim() === ${JSON.stringify(label)})`;
    const menuItemStarting = label => `[...document.querySelectorAll('[role^=menuitem]')].find(item => item.getBoundingClientRect().width > 0 && item.textContent.trim().startsWith(${JSON.stringify(label)}))`;
    async function sheetPoint(page, selector) {
      const rects = await page.evaluateAll(`(() => {
        if (${IN_SHEET}) {
          const el = ${selector}; const r = el?.getBoundingClientRect();
          if (!r?.width) return { sheet: null };
          const x = r.x + r.width / 2, y = r.y + r.height / 2, hit = document.elementFromPoint(x, y);
          return { sheet: hit && (hit === el || el.contains(hit)) ? [x, y] : null };
        }
        const f = document.querySelector('iframe'); if (!f) return undefined;
        const r = f.getBoundingClientRect(); return { frame: [r.x + f.clientLeft, r.y + f.clientTop] };
      })()`);
      const inner = rects.find(r => r && 'sheet' in r)?.sheet;
      return inner ? rects.filter(r => r?.frame).reduce(([x, y], f) => [x + f.frame[0], y + f.frame[1]], inner) : null;
    }
    async function clickSheet(page, selector, { right = false } = {}) {
      let was = null;
      const at = await poll(async () => {
        const now = await sheetPoint(page, selector);
        const steady = now && was && now[0] === was[0] && now[1] === was[1];
        was = now;
        return steady ? now : null;
      }, 10000);
      assert.ok(at, `${selector} to hold still`);
      if (right) await page.rightClick(...at);
      else await page.click(...at);
    }

    const page = await ctx.owner.load(`${ctx.site.app}/a/${ctx.site.ids.sheet}`, { ready: `(${IN_SHEET}) && !!(${cellWith('Notebook')})`, settle: 500, ignore: IGNORE });
    await viewport(page);
    ctx.fake.handle(request => {
      const prompt = (request.body?.messages ?? []).map(m => (typeof m.content === 'string' ? m.content : (m.content ?? []).map(p => p.text ?? '').join(''))).join('\n');
      const commands = JSON.parse([...prompt.matchAll(/<commands>\n(\[[\s\S]*?\])\n<\/commands>/g)].at(-1)?.[1] ?? '[]');
      const bold = commands.find(c => c.label === 'Bold') ?? commands[0];
      return { text: JSON.stringify(bold ? [bold.id] : []) };
    });
    try {
      const from = ctx.fake.requests.length;
      await clickSheet(page, cellWith('Notebook'));
      await clickSheet(page, cellWith('Notebook'), { right: true });
      assert.ok(await until(() => inSheet(page, "!!document.querySelector('[role=menu]')"), 5000), 'the cell menu opens');
      await until(() => inSheet(page, "document.activeElement?.matches('input, textarea')"), 5000);
      await page.type('make it stand out in heavy type');
      assert.ok(await until(() => inSheet(page, `!!(${menuItem('Suggest tools')})`), 10000), 'Suggest tools is offered (sample is there on the site)');
      await clickSheet(page, menuItem('Suggest tools'));
      await waitDialog(page);
      assert.ok(await page.waitFor(`${rowOf('Fake OpenAI')}?.querySelector('input:checked')`, 5000), 'the saved source is picked');
      await tap(page, byText('Allow this page'), 'Allow this page');
      await waitNoDialog(page);
      assert.ok(await until(() => inSheet(page, `!!(${menuItemStarting('Bold')})`), 15000), 'the tool the model named is offered');
      const request = ctx.fake.requests.slice(from).find(r => r.protocol === 'openai');
      assert.equal(request?.headers.origin, ctx.site.app, 'from the browser');
      assert.equal(request?.headers.authorization, `Bearer ${KEY}`);
      await shots(page, 'en-06-sheets-suggested.png');
      await page.press('Escape');
    } finally {
      ctx.fake.handle(null);
      await page.close();
    }
  });

  it('a page declaring connectors: use("mcp") answers server_not_connected on a site, with no connector dialog or request', T, async () => {
    const page = await openPage(ctx.owner, ctx.site, ctx.site.ids.mcp);
    const got = await inPage(
      page,
      `(async () => {
        const code = p => p.then(() => 'answered', e => (e && e.code) || String(e));
        const m = await window.openArtifacts.use('mcp');
        const watched = await new Promise(resolve => {
          const stop = m.watchTool('notes', 'list_notes', {}, event => { stop(); resolve(event.type + ':' + (event.error && event.error.code)); });
          setTimeout(() => resolve('no event'), 8000);
        });
        return {
          shape: [typeof m.callTool, typeof m.listTools, typeof m.describeTool, typeof m.watchTool, typeof m.invalidate, typeof m.server('notes').list_notes].join(),
          invalidate: String(m.invalidate('notes')),
          callTool: await code(m.callTool('notes', 'list_notes', {})),
          viaServer: await code(m.server('notes').list_notes({})),
          listTools: await code(m.listTools()),
          describeTool: await code(m.describeTool('notes', 'list_notes')),
          global: await code(window.openArtifacts.mcp.callTool('notes', 'add_note', { text: 'x' })),
          watched,
          state: await window.openArtifacts.permissions.state('mcp:notes'),
        };
      })()`,
    );
    assert.deepEqual(got, {
      shape: 'function,function,function,function,function,function',
      invalidate: 'undefined',
      callTool: 'server_not_connected',
      viaServer: 'server_not_connected',
      listTools: 'server_not_connected',
      describeTool: 'server_not_connected',
      global: 'server_not_connected',
      watched: 'error:server_not_connected',
      state: 'unavailable',
    });
    assert.equal(await page.evaluate("!!document.querySelector('[data-mcp-ask]')"), false, 'no connector dialog');
    const asked = await page.evaluate("performance.getEntriesByType('resource').map(e => e.name).filter(n => /grants|mcp|usage/i.test(n))");
    assert.deepEqual(asked, [], 'the Shell asked the site nothing about connectors');
    assert.equal(page.problems.filter(p => /\b404\b|open-artifacts-mcp|mcp-shell/.test(p)).length, 0, page.problems.join('\n'));
    await page.close();
  });

  it('another visitor has no key: their dialog lists no source', T, async () => {
    const made = await ctx.page.evaluate(`fetch('/api/open-artifacts.artifact.share', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: ${JSON.stringify(ctx.site.ids.page)}, access: 'public' }) }).then(r => r.status)`);
    assert.equal(made, 200, 'made public');
    const page = await openPage(ctx.visitor, ctx.site, ctx.site.ids.page);
    assert.deepEqual(await stored(page, 'oa.models.v1:'), []);
    await run(page);
    await waitDialog(page);
    assert.equal(await page.evaluate(`!!${rowOf('Fake OpenAI')}`), false, 'not the owner’s source');
    assert.equal(await page.evaluate(`${byText('Allow this page')}.disabled`), true);
    // Not their artifact: "this page" is the only tier, so a page someone else wrote cannot win every artifact.
    assert.equal(await page.evaluate("!!document.querySelector('[data-grant-more]')"), false, 'no wider tier for an artifact the visitor does not own');
    await shots(page, 'en-07-visitor-no-key.png');
    await tap(page, byText('Don’t allow'), 'Don’t allow');
    await waitNoDialog(page);
    await page.close();
  });

  it('signing out forgets the key in this browser; the permission and usage stay', T, async () => {
    await ctx.page.close();
    const page = await ctx.owner.load(`${ctx.site.app}/`, { ready: "!!document.querySelector('button[aria-label^=\"Account: \"]')", ignore: IGNORE });
    await viewport(page);
    const before = await page.evaluate("Object.keys(localStorage).filter(k => k.startsWith('oa.'))");
    const account = before.find(k => k.startsWith('oa.models.v1:'))?.slice('oa.models.v1:'.length);
    assert.ok(account && account !== 'anon', JSON.stringify(before));
    await tap(page, "document.querySelector('button[aria-label^=\"Account: \"]')", 'the account menu');
    await tap(page, "[...document.querySelectorAll('[role=menuitem]')].find(e => e.textContent.trim() === 'Sign out')", 'Sign out');
    assert.ok(await page.waitFor("!document.querySelector('button[aria-label^=\"Account: \"]')", 15000).catch(() => false), 'signed out');
    const keys = await poll(async () => {
      const now = await page.evaluate("Object.keys(localStorage).filter(k => k.startsWith('oa.'))").catch(() => null);
      return now && !now.includes(`oa.models.v1:${account}`) ? now : null;
    }, 10000) ?? (await page.evaluate("Object.keys(localStorage).filter(k => k.startsWith('oa.'))"));
    assert.equal(keys.includes(`oa.models.v1:${account}`), false, `the key is forgotten: ${JSON.stringify(keys)}`);
    assert.ok(keys.includes(`oa.grants.v1:${account}`), 'the permissions stay');
    assert.ok(keys.includes(`oa.usage.v1:${account}`), 'the usage stays');
  });

  it('OA_SAMPLE_ENDPOINTS: Settings → Models refuses an endpoint the site does not list', T, async () => {
    ctx.listed = await startHost('listed', { OA_SAMPLE_ENDPOINTS: 'https://api.example.com', OA_MEDIA: 'off' });
    assert.match(ctx.listed.log, /models: viewer key \(https:\/\/api\.example\.com\)/);
    ctx.other = await launch({ width: 1280, height: 800 });
    await signIn(ctx.other, ctx.listed);
    const settings = await ctx.other.load(`${ctx.listed.app}/#models`, { ready: "!!document.querySelector('[data-testid=model-settings] [data-testid=models-add-source]')", ignore: IGNORE });
    await viewport(settings);
    assert.equal(await settings.evaluate('location.hash'), '#settings/models', 'the old address names the section');
    assert.equal(await settings.evaluate("!!document.querySelector('.oa-set-nav-item[data-section=models]')"), true, 'Settings has a Models section');
    assert.match(await settings.evaluate("document.querySelector('.oa-set-section-head').textContent"), /in this browser/, 'Models says the keys stay in this browser');
    assert.equal(await settings.evaluate("!!document.querySelector('[data-model-source^=\"harness:\"]')"), false, 'no agent app is listed on a site');
    await tap(settings, q('[data-testid=models-add-source]'), 'Add a source');
    assert.ok(await settings.waitFor("document.querySelector('[data-model-source-form]')", 5000));
    assert.match(await settings.evaluate("document.querySelector('[data-model-source-form]').textContent"), /api\.example\.com/, 'the form names the allowed endpoint');
    assert.ok(await settings.evaluate("!!document.querySelector('[data-model-source-form] [data-testid=source-tab-only]')"), '"this tab only" is offered in Settings too');
    await fill(settings, 'Name', 'Fake');
    await fill(settings, 'Endpoint', ctx.fake.baseUrls.openai);
    await fill(settings, 'API key', KEY);
    await fill(settings, 'Default model', 'fake-default');
    await tap(settings, q('[data-model-source-form] button[type=submit]'), 'Save');
    assert.ok(await settings.waitFor("[...document.querySelectorAll('[data-model-source-form] [role=alert]')].some(e => /not one of the endpoints this site allows/.test(e.textContent))", 8000), `refused: ${await formText(settings)}`);
    assert.match(await formText(settings), /https:\/\/api\.example\.com/);
    const csp = await settings.evaluate("fetch(location.href).then(r => r.headers.get('content-security-policy'))");
    assert.match(csp, /connect-src 'self' https:\/\/api\.example\.com(;|$)/, csp);
    await shots(settings, 'en-08-endpoint-refused.png');
    assert.deepEqual(await stored(settings, 'oa.models.v1:'), []);
  });

  it('OA_SAMPLE=off: no Models tab, no dialog, no AI mark; the call is refused', T, async () => {
    ctx.off = await startHost('off', { OA_SAMPLE: 'off', OA_MEDIA: 'off' }, [['page', pageFolder('Quiet page')]]);
    assert.match(ctx.off.log, /models: off/);
    const home = await signIn(ctx.other, ctx.off);
    await viewport(home);
    assert.ok(await home.waitFor("!!document.querySelector('[data-testid=tab-settings]')", 10000), 'Settings is there (Trash)');
    assert.equal(await home.evaluate("!!document.querySelector('.oa-set-nav-item[data-section=models]')"), false, 'no Models section');
    await home.evaluate("location.hash = '#models'");
    assert.ok(await home.waitFor("!!document.querySelector('[data-testid=settings-view]')", 10000), 'the settings view opens');
    const sections = await home.evaluate("[...document.querySelectorAll('.oa-set-nav-item')].map(b => b.dataset.section)");
    assert.deepEqual(sections.filter(id => ['models', 'access', 'usage'].includes(id)), [], `no model sections: ${sections}`);
    assert.ok(sections.includes('trash'), `Trash is there: ${sections}`);
    const page = await openPage(ctx.other, ctx.off, ctx.off.ids.page);
    const done = await ended(page, await run(page));
    assert.equal(done?.error?.code, 'tools_unavailable', JSON.stringify(done));
    assert.equal(await inPage(page, "window.openArtifacts.use('sample').then(s => s.limits()).then(() => 'answered', e => e && e.code)"), 'tools_unavailable', 'limits too');
    assert.equal(await dialogShown(page), false, 'no dialog');
    assert.equal(ctx.fake.requests.filter(r => r.headers.origin === ctx.off.app).length, 0, 'no call left the browser');
    assert.equal(await page.evaluate("!!document.querySelector('[data-shell-ai-badge]')"), false, 'no AI mark');
    const csp = await page.evaluate("fetch(location.href).then(r => r.headers.get('content-security-policy'))");
    assert.doesNotMatch(/connect-src ([^;]*)/.exec(csp)?.[1] ?? '', /https:/, csp);
    await shots(page, 'en-09-off.png');
  });

  it('zh-CN, dark: the dialog’s form and Settings → Models on a site', T, async () => {
    if (!shots.dir) return;
    ctx.zh = await launch({ width: 1280, height: 800, args: ['--lang=zh-CN', '--accept-lang=zh-CN'] });
    await signIn(ctx.zh, ctx.site);
    const page = await openPage(ctx.zh, ctx.site, ctx.site.ids.page, 'dark');
    assert.equal(await page.evaluate('navigator.language'), 'zh-CN');
    await run(page);
    await waitDialog(page);
    await tap(page, "[...document.querySelectorAll('[data-grant-ask] label')].find(l => l.querySelector('input[value]') && !l.querySelector('input').value.includes(':') && /添加/.test(l.textContent))", '添加模型来源');
    assert.ok(await page.waitFor("document.querySelector('[data-model-source-form]')", 5000));
    assert.match(await page.evaluate("document.querySelector('[data-model-source-form]').textContent"), /只存在这个浏览器里/);
    await shots(page, 'zh-01-add-source.png');
    await page.press('Escape');
    const settings = await ctx.zh.load(`${ctx.site.app}/#models`, { ready: "!!document.querySelector('[data-testid=model-settings]')", ignore: IGNORE });
    await viewport(settings, 'dark');
    await settings.evaluate("[document.scrollingElement, ...document.querySelectorAll('*')].forEach(e => { if (e && e.scrollTop) e.scrollTop = 0; })");
    assert.match(await settings.evaluate("document.querySelector('[data-settings-section=models] .oa-set-section-head').textContent"), /存在这个浏览器里/);
    await shots(settings, 'zh-02-settings.png');
  });
});
