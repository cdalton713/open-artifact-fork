// End-to-end test of how a person sees and steers a page's model use, in Chrome: a real daemon (in this process, from
// source, in a temporary home), the fake model server, and page artifacts made the way an agent makes one (Artifact
// publish declaring `sample`, then e2e/fixtures/page-sample-usage/).
//
// What the person does here: turns "Always allow" on and off in Settings → Access, sees the notice and the AI mark of
// a page that started unasked and refuses it there ("Not this page"), reads the AI models panel's numbers and changes
// the source there, edits a saved source, opens "More ways to allow" with one click. What the page does: asks
// `permissions.state/request/manage("sample")`, and sends a picture large enough that the page side of sample must
// make it smaller first.
//
// OA_E2E_SHOTS=<folder> saves screenshots of the steps (en-*.png in English and the light theme, zh-*.png in Simplified
// Chinese and the dark theme).
//
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { clickOn } from './lib/host-page.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const FIXTURE = path.join(repoRoot, 'e2e', 'fixtures', 'page-sample-usage', 'index.html');
/** In the page's own frame. */
const IN_PAGE = "location.hostname.endsWith('.frame.localhost') && !!window.runs";
const KEY = 'sk-e2e-usage-5c1e9a7d3b';
const OTHER_KEY = 'sk-ant-e2e-usage-81f2';
/** The cap on one image as sent (SAMPLE_IMAGE_MAX_BYTES). */
const IMAGE_MAX_BYTES = 2 * 1024 * 1024;
const shots = screenshots();

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  for (const ui of ['shell', 'home/library']) {
    if (!fs.existsSync(path.join(repoRoot, 'dist', 'daemon', ui, 'index.html'))) return `the ${ui} page is not built (npm run build)`;
  }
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

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 15000, what = 'a condition') {
  const end = Date.now() + ms;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

describe('a person sees and steers a page’s model use', { skip: skip() }, () => {
  const ctx = { grantAsks: [], asked: 0 };
  const call = async (tool, args) => {
    const out = await ctx.daemon.tools.call(tool, args, ctx.caller);
    assert.equal(out.error, undefined, JSON.stringify(out.error));
    return out;
  };
  const inPage = async (page, expression) => (await page.evaluateAll(`(${IN_PAGE}) ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined);
  const runCount = async page => (await inPage(page, 'window.runs.length')) ?? 0;
  const ended = (page, n, ms = 20000) => until(async () => {
    const run = await inPage(page, `JSON.parse(JSON.stringify(window.runs[${n - 1}] ?? null))`);
    return run?.ended ? run : null;
  }, ms, `run ${n} to end`);
  const permCount = async page => (await inPage(page, 'window.perms.length')) ?? 0;
  const STILL = "!document.querySelector('[data-starting-style], [data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running')";
  async function tap(page, selector, what) {
    await page.waitFor(`window === window.top && ${STILL}`, 5000);
    await clickOn(page, selector, what);
  }
  const q = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const dialogShown = page => page.evaluate("!!document.querySelector('[data-grant-ask]')").catch(() => false);
  const waitDialog = async page => {
    await page.cdp('Page.bringToFront', {});
    assert.ok(await page.waitFor(`window === window.top && document.querySelector('[data-grant-ask]') && ${STILL}`, 15000), 'the consent dialog opens');
  };
  const waitNoDialog = async page => assert.ok(await page.waitFor("window === window.top && !document.querySelector('[role=dialog]')", 10000), 'the dialog closes');
  const asksNow = () => ctx.grantAsks.length;

  async function makeArtifact(title, { images = false } = {}) {
    const made = await call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title, capabilities: { sample: images ? { images: true } : true }, open: 'never' });
    await call('Artifact', { action: 'publish', url: made.url, files: { 'index.html': fs.readFileSync(FIXTURE, 'utf8') } });
    const id = ctx.daemon.store.require(made.url).id;
    return { ...made, id, view: `${ctx.daemon.origin}/a/${id}` };
  }
  async function viewport(page, scheme) {
    await page.colorScheme(scheme);
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  }
  async function openShell(artifact, browser = ctx.browser, scheme = 'light') {
    const page = await browser.load(artifact.view, { ready: `(${IN_PAGE}) && document.getElementById('status')?.dataset.ready === '1'`, ignore: [/favicon\.ico/] });
    await viewport(page, scheme);
    return page;
  }
  /** The home page (the library page) on Settings → Models, as the AI models panel's link opens it. */
  async function openSettings(browser = ctx.browser, scheme = 'light') {
    const page = await browser.load(`${ctx.daemon.origin}/#models`, { ready: "!!document.querySelector('[data-testid=model-settings]')", ignore: [/favicon\.ico/] });
    // `#models` is Settings → Models, said the settings view's way.
    assert.equal(await page.evaluate('location.hash'), '#settings/models');
    await viewport(page, scheme);
    return page;
  }
  /** Settings → `section` ('models', 'access'), from the list of sections, unless it is on screen. */
  async function showSection(page, section) {
    assert.ok(await page.waitFor("!!document.querySelector('.oa-set-nav-item')", 10000), 'the settings view is drawn');
    if (await page.evaluate(`!!document.querySelector('[data-settings-section=${section}]')`)) return;
    await tap(page, q(`.oa-set-nav-item[data-section=${section}]`), `Settings → ${section}`);
    assert.ok(await page.waitFor(`!!document.querySelector('[data-settings-section=${section}]')`, 5000), `Settings → ${section} is on screen`);
    assert.equal(await page.evaluate('location.hash'), `#settings/${section}`);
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
  const clickPage = async (page, selector) => page.click(...(await pointOf(page, selector)));
  /** Clicks a call button of the page (each text call about a text of its own: the gateway caches a repeated one). */
  async function run(page, button = '#ask') {
    await page.cdp('Page.bringToFront', {});
    const n = (await runCount(page)) + 1;
    ctx.asked++;
    await inPage(page, `(document.getElementById('text').value = ${JSON.stringify(`A quiet harbour at dawn, take ${ctx.asked}.`)}, true)`);
    await clickPage(page, button);
    await until(async () => (await runCount(page)) >= n, 8000, 'the page to start a run');
    return n;
  }
  /** Clicks a permissions button of the page; resolves the answer once it came. */
  async function perm(page, button, answered = true) {
    await page.cdp('Page.bringToFront', {});
    const n = (await permCount(page)) + 1;
    await clickPage(page, button);
    if (!answered) return n;
    return until(async () => inPage(page, `JSON.parse(JSON.stringify(window.perms[${n - 1}] ?? null))`), 10000, `${button} to answer`);
  }
  const shellApi = (page, name, body) =>
    page.evaluate(`fetch('/api/open-artifacts.${name}', ${body === undefined ? '{}' : `{ method: 'POST', headers: { 'content-type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }`}).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
  const alwaysOn = page => page.evaluate(`${q('[data-always-allow]')}?.dataset.alwaysAllow`);
  /** "Always allow", in Settings → Access. */
  async function setAlways(page, on) {
    await showSection(page, 'access');
    assert.ok(await page.waitFor(q('[data-always-allow]'), 10000), 'Settings → Access shows Always allow');
    if ((await alwaysOn(page)) === (on ? 'on' : 'off')) return;
    await tap(page, `${q('[data-always-allow]')}.querySelector('[role=switch]')`, 'Always allow');
    assert.ok(await page.waitFor(`${q('[data-always-allow]')}?.dataset.alwaysAllow === ${JSON.stringify(on ? 'on' : 'off')}`, 8000), `Always allow is ${on ? 'on' : 'off'}`);
  }
  const panelOpen = page => page.waitFor(`window === window.top && document.querySelector('[data-shell-usage-panel]') && ${STILL}`, 10000);
  async function openPanel(page) {
    await tap(page, q('[data-shell-ai-badge]'), 'the AI mark');
    assert.ok(await panelOpen(page), 'the AI models panel opens');
    // Its numbers are read when it opens.
    await page.waitFor("window === window.top && !document.querySelector('[role=dialog] .animate-spin')", 8000);
  }
  async function closePanel(page) {
    await page.press('Escape');
    assert.ok(await page.waitFor(`window === window.top && !document.querySelector('[role=dialog]') && ${STILL}`, 8000), `the panel closes (focus on ${await page.evaluate('document.activeElement?.outerHTML.slice(0, 120)')})`);
  }
  const panelNumbers = page => page.evaluate(`(() => {
    const cells = p => [...document.querySelectorAll('[data-usage-period=' + p + '] td')].map(td => td.textContent.trim());
    const hour = /^(\\d+)\\s*\\/\\s*(\\d+)/.exec(document.querySelector('[data-usage-hour]')?.textContent.trim() ?? '');
    return { today: Number(cells('today')[0] ?? 0), month: Number(cells('month')[0] ?? 0), total: Number(cells('total')[0] ?? 0), hour: hour && { calls: Number(hour[1]), limit: Number(hour[2]) }, tier: document.querySelector('[data-usage-tier]')?.dataset.usageTier };
  })()`);

  before(async () => {
    const tmp = tmpDir('page-sample-usage');
    const workspace = path.join(tmp, 'workspace');
    fs.mkdirSync(workspace, { recursive: true });
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION']) delete process.env[name];
    Object.assign(process.env, {
      OPEN_ARTIFACTS_HOME: path.join(tmp, 'home'),
      OPEN_ARTIFACTS_USER_TYPES: path.join(tmp, 'types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'),
    });
    const { startFakeModel } = await import('../packages/model-gateway/testing/fake-model.ts');
    ctx.fake = await startFakeModel();
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    // No agent app's command line on this machine is a source here.
    ctx.daemon = await startDaemon({ port: await freePort(), idleMs: 0, quiet: true, browse: null, sampleConsentCooldownMs: 2500, harnessCli: async () => [] });
    const libraryEvent = ctx.daemon.libraryEvent.bind(ctx.daemon);
    ctx.daemon.libraryEvent = event => {
      if (event.type === 'grant/ask') ctx.grantAsks.push(event);
      return libraryEvent(event);
    };
    ctx.caller = { harness: 'dsh', session: 'e2e-page-sample-usage', workspace };
    ctx.browser = await launch({ width: 1280, height: 800 });
    // The person's source, saved as Settings saves one.
    ctx.settings = await openSettings();
    const set = await shellApi(ctx.settings, 'models.set', { name: 'fake-openai', provider: { kind: 'openai', label: 'Fake OpenAI', baseUrl: ctx.fake.baseUrls.openai, apiKey: KEY, models: { default: 'fake-default' } } });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    await ctx.settings.cdp('Page.reload', {});
    assert.ok(await ctx.settings.waitFor("!!document.querySelector('[data-model-source=fake-openai]')", 10000), 'Settings lists the source');
  });

  after(async () => {
    await ctx.zh?.close();
    await ctx.browser?.close();
    await ctx.daemon?.close();
    await ctx.fake?.close();
    removeTmp();
  });

  it('"Always allow" on in Settings: a new artifact’s first call opens no dialog, but the notice and the AI mark show', T, async () => {
    await setAlways(ctx.settings, true);
    await ctx.settings.evaluate("[document.scrollingElement, ...document.querySelectorAll('*')].forEach(e => { if (e && e.scrollTop) e.scrollTop = 0; })");
    await shots(ctx.settings, 'en-01-settings-always-on.png');
    ctx.a = await makeArtifact('Unasked caption');
    const page = (ctx.pageA = await openShell(ctx.a));
    assert.equal(await page.evaluate("!!document.querySelector('[data-shell-ai-badge]')"), false, 'no AI mark before a call');
    ctx.fake.script({ text: 'Boats asleep at the harbour wall.', usage: { input: 120, output: 9 } });
    const before = asksNow();
    const n = await run(page);
    const done = await ended(page, n);
    assert.equal(done.result?.text, 'Boats asleep at the harbour wall.', JSON.stringify(done.error));
    assert.equal(asksNow(), before, 'no question');
    assert.equal(await dialogShown(page), false);
    assert.ok(await page.waitFor("document.querySelector('[data-shell-usage-notice=shown]')", 8000), 'the notice shows');
    const notice = await page.evaluate("document.querySelector('[data-shell-usage-notice]').textContent");
    assert.match(notice, /This page started using an AI model \(Fake OpenAI\)/);
    assert.match(notice, /Always allow/);
    assert.ok(await page.waitFor("document.querySelector('[data-shell-ai-badge]')?.textContent.includes('Fake OpenAI')", 8000), 'the AI mark shows, naming the source');
    assert.equal(await page.evaluate("document.querySelector('[data-shell-ai-badge]').contains(document.activeElement) || !!document.querySelector('[data-shell-usage-notice]').contains(document.activeElement)"), false, 'the notice takes no focus');
    await shots(page, 'en-02-notice-unasked.png');
  });

  it('"Not this page" on the notice: the next call is not_granted, and the panel says it is not allowed', T, async () => {
    const page = ctx.pageA;
    await tap(page, q('[data-usage-notice-deny]'), 'Not this page');
    assert.ok(await page.waitFor("document.querySelector('[data-shell-usage-notice=denied]')", 8000), 'the notice confirms in place');
    assert.match(await page.evaluate("document.querySelector('[data-shell-usage-notice]').textContent"), /will not use an AI model any more/);
    await shots(page, 'en-03-notice-denied.png');
    const before = asksNow();
    // Two refusals in one minute: they are kept as one record with a count (not two lines).
    if (new Date().getSeconds() >= 50) await sleep((61 - new Date().getSeconds()) * 1000);
    const refused = await ended(page, await run(page));
    assert.equal(refused.error?.code, 'not_granted');
    assert.equal((await ended(page, await run(page))).error?.code, 'not_granted');
    assert.equal(asksNow(), before, 'without a question');
    const grants = await shellApi(page, `grants.list?id=${ctx.a.id}`);
    assert.equal(grants.body.effective?.state, 'denied', JSON.stringify(grants.body.effective));
    await openPanel(page);
    assert.equal((await panelNumbers(page)).tier, 'denied');
    assert.match(await page.evaluate(`${q('[data-usage-tier]')}.textContent`), /Not this page/);
    assert.ok(await page.evaluate("!!document.querySelector('[data-usage-allow-asking]')"), 'it offers to ask again');
    // The refused call is listed as not allowed, with no tokens, and counts in no total or hourly limit.
    assert.ok(await page.waitFor("[...document.querySelectorAll('[data-usage-record=not_granted]')].some(r => /not allowed/.test(r.textContent))", 5000), 'the refused call is listed as not allowed');
    assert.equal(await page.evaluate("document.querySelectorAll('[data-usage-record=not_granted]').length"), 1, 'the two refusals are one row');
    assert.equal(await page.evaluate("document.querySelector('[data-usage-record=not_granted] [data-usage-count]')?.textContent.trim()"), '×2', 'with their count');
    const numbers = await panelNumbers(page);
    const answered = await page.evaluate("document.querySelectorAll('[data-usage-record=ok]').length");
    assert.equal(numbers.today, answered, `only answered calls count today: ${JSON.stringify(numbers)}`);
    if (numbers.hour) assert.equal(numbers.hour.calls, answered, 'nor in the hour');
    await shots(page, 'en-04-panel-denied.png');
    await closePanel(page);
    await tap(page, q('[data-usage-notice-dismiss]'), 'Dismiss');
    assert.ok(await page.waitFor("window === window.top && !document.querySelector('[data-shell-usage-notice]')", 5000), 'the notice goes');
    await page.close();
  });

  it('"Always allow" off in Settings: the next new artifact asks again', T, async () => {
    await ctx.settings.cdp('Page.bringToFront', {});
    await setAlways(ctx.settings, false);
    assert.match(await ctx.settings.evaluate(`${q('[data-always-allow]')}.textContent`), /Always allow/);
    await ctx.settings.evaluate("[document.scrollingElement, ...document.querySelectorAll('*')].forEach(e => { if (e && e.scrollTop) e.scrollTop = 0; })");
    await shots(ctx.settings, 'en-05-settings-always-off.png');
    ctx.b = await makeArtifact('Asked caption');
    const page = (ctx.pageB = await openShell(ctx.b));
    const before = asksNow();
    ctx.fake.script({ text: 'Gulls keep watch on the posts.', usage: { input: 100, output: 8 } });
    const n = await run(page);
    await waitDialog(page);
    assert.equal(asksNow(), before + 1, 'a question');
    assert.equal(ctx.grantAsks.at(-1).artifactId, ctx.b.id);
    await shots(page, 'en-06-consent-again.png');
    await tap(page, q('[data-grant-allow]'), 'Allow this page');
    await waitNoDialog(page);
    assert.equal((await ended(page, n)).result?.text, 'Gulls keep watch on the posts.');
    assert.equal(await page.evaluate("!!document.querySelector('[data-shell-usage-notice]')"), false, 'asked, so no notice');
  });

  it('the panel’s numbers move after a call: today, this month, this hour of its limit', T, async () => {
    const page = ctx.pageB;
    await openPanel(page);
    const before = await panelNumbers(page);
    assert.equal(before.tier, 'artifact');
    assert.equal(before.today, 1);
    assert.ok(before.hour && before.hour.limit > 0, `the hour against its limit: ${JSON.stringify(before.hour)}`);
    await closePanel(page);
    ctx.fake.script({ text: 'Morning light on still water.', usage: { input: 90, output: 6 } });
    assert.equal((await ended(page, await run(page))).result?.text, 'Morning light on still water.');
    await openPanel(page);
    const afterCall = await until(async () => {
      const now = await panelNumbers(page);
      return now.today === before.today + 1 ? now : null;
    }, 8000, 'today to count the call');
    assert.equal(afterCall.month, before.month + 1);
    assert.equal(afterCall.total, before.total + 1);
    assert.deepEqual(afterCall.hour, { calls: before.hour.calls + 1, limit: before.hour.limit });
    assert.equal(await page.evaluate("document.querySelectorAll('[data-usage-record=ok]').length"), 2, 'the two calls are listed');
    await shots(page, 'en-07-panel-numbers.png');
    await closePanel(page);
  });

  it('the panel in a short window: its numbers scroll inside, the title and the buttons stay in view', T, async () => {
    const page = ctx.pageB;
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 520, deviceScaleFactor: 1, mobile: false });
    try {
      await openPanel(page);
      const box = `(() => {
        const popup = document.querySelector('[data-shell-usage-panel]').closest('[role=dialog]');
        const body = document.querySelector('[data-shell-usage-panel]');
        const inView = e => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; };
        return {
          popupScrolls: popup.scrollHeight > popup.clientHeight + 1,
          bodyScrolls: body.scrollHeight > body.clientHeight + 1,
          bodyTop: body.scrollTop,
          titleInView: inView(popup.querySelector('h2')),
          closeInView: inView(popup.querySelector('[aria-label=Close]')),
          footerInView: [...popup.querySelectorAll('button')].filter(b => b.textContent.trim() === 'Close').every(inView),
          center: (r => [r.x + r.width / 2, r.y + r.height / 2])(body.getBoundingClientRect()),
        };
      })()`;
      const at = await page.evaluate(box);
      assert.equal(at.popupScrolls, false, 'the dialog itself does not scroll');
      assert.equal(at.bodyScrolls, true, 'its numbers do');
      assert.ok(at.titleInView && at.closeInView && at.footerInView, `the title, the close button and the footer show: ${JSON.stringify(at)}`);
      // The wheel over the numbers scrolls them, and the title and the buttons stay where they are.
      await page.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.center[0], y: at.center[1], deltaX: 0, deltaY: 2000 });
      const scrolled = await until(async () => {
        const now = await page.evaluate(box);
        return now.bodyTop > 0 ? now : null;
      }, 5000, 'the numbers to scroll');
      assert.ok(scrolled.titleInView && scrolled.closeInView && scrolled.footerInView, `still in view once scrolled: ${JSON.stringify(scrolled)}`);
      await shots(page, 'en-07b-panel-short-window.png');
    } finally {
      if (await page.evaluate("!!document.querySelector('[data-shell-usage-panel]')")) await closePanel(page);
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    }
  });

  it('another source chosen in the panel answers the next call', T, async () => {
    const page = ctx.pageB;
    const set = await shellApi(page, 'models.set', { name: 'fake-anthropic', provider: { kind: 'anthropic', label: 'Fake Anthropic', baseUrl: ctx.fake.baseUrls.anthropic, apiKey: OTHER_KEY, models: { default: 'fake-default' } } });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    await openPanel(page);
    const field = "document.querySelector('[data-shell-usage-panel] [aria-label=\"Change source\"]')";
    assert.ok(await page.waitFor(field, 5000), 'the panel offers another source');
    await tap(page, field, 'Change source');
    await tap(page, "[...document.querySelectorAll('[role=option]')].find(o => o.textContent.trim().startsWith('Fake Anthropic') && o.getClientRects().length)", 'Fake Anthropic');
    assert.ok(await page.waitFor("[...document.querySelectorAll('[data-shell-usage-panel] [role=status]')].some(e => /now uses Fake Anthropic/.test(e.textContent))", 8000), 'it says the page now uses it');
    await shots(page, 'en-08-panel-source-changed.png');
    await closePanel(page);
    const from = ctx.fake.requests.length;
    ctx.fake.script({ text: 'Answered by the other source.' });
    const n = await run(page);
    // A page that does not declare images keeps its permission: no new question.
    assert.equal(await dialogShown(page), false);
    assert.equal((await ended(page, n)).result?.text, 'Answered by the other source.');
    const request = ctx.fake.requests.slice(from).find(r => r.protocol === 'anthropic');
    assert.ok(request, 'the request went over the Anthropic protocol');
    assert.equal(request.headers['x-api-key'], OTHER_KEY);
    assert.equal(ctx.fake.requests.slice(from).some(r => r.protocol === 'openai'), false, 'not to the first source');
    assert.ok(await page.waitFor("document.querySelector('[data-shell-ai-badge]')?.textContent.includes('Fake Anthropic')", 8000), 'the AI mark names it');
    const back = await shellApi(page, 'grants.revoke', { scope: 'artifact', artifactId: ctx.b.id, provider: 'fake-openai' });
    assert.equal(back.status, 200, JSON.stringify(back.body));
  });

  it('permissions: state and request("sample") ask the Shell (request with the consent dialog), manage opens the panel', T, async () => {
    // The allowed page: granted, without a dialog.
    assert.deepEqual(await perm(ctx.pageB, '#state'), { op: 'state', value: 'granted' });
    const known = await perm(ctx.pageB, '#request');
    assert.deepEqual(known, { op: 'request', value: { sample: 'granted' } });
    assert.equal(await dialogShown(ctx.pageB), false, 'an allowed page is not asked');

    ctx.c = await makeArtifact('Asks first');
    const page = (ctx.pageC = await openShell(ctx.c));
    assert.deepEqual(await perm(page, '#state'), { op: 'state', value: 'prompt' });
    assert.equal(await dialogShown(page), false, 'state never asks');
    const before = asksNow();
    const requests = ctx.fake.requests.length;
    const n = await perm(page, '#request', false);
    await waitDialog(page);
    assert.match(await page.evaluate("document.querySelector('[role=dialog]').textContent"), /Caption helper wants to use an AI model/);
    await shots(page, 'en-09-request-dialog.png');
    await tap(page, q('[data-grant-allow]'), 'Allow this page');
    await waitNoDialog(page);
    const answered = await until(async () => inPage(page, `JSON.parse(JSON.stringify(window.perms[${n - 1}] ?? null))`), 10000, 'request to answer');
    assert.deepEqual(answered, { op: 'request', value: { sample: 'granted' } });
    assert.equal(asksNow(), before, 'asked by the Shell itself, not by a call');
    assert.equal(ctx.fake.requests.length, requests, 'no model call');
    assert.deepEqual(await perm(page, '#state'), { op: 'state', value: 'granted' });
    const grants = await shellApi(page, `grants.list?id=${ctx.c.id}`);
    assert.equal(grants.body.effective?.state, 'granted', JSON.stringify(grants.body.effective));
    // Then a call goes without a question.
    ctx.fake.script({ text: 'Allowed ahead of time.' });
    const r = await run(page);
    assert.equal((await ended(page, r)).result?.text, 'Allowed ahead of time.');
    assert.equal(await dialogShown(page), false);

    await perm(page, '#manage');
    assert.ok(await panelOpen(page), 'manage opens the AI models panel');
    await shots(page, 'en-10-manage-panel.png');
    await closePanel(page);
    await page.close();
  });

  it('a picture larger than the cap is made smaller in the page before it is sent', T, async () => {
    ctx.img = await makeArtifact('Picture caption', { images: true });
    const page = await openShell(ctx.img);
    const from = ctx.fake.requests.length;
    ctx.fake.script({ text: 'A warm sky over a cold sea.' });
    const n = await run(page, '#image');
    await waitDialog(page);
    assert.match(await page.evaluate("document.querySelector('[role=dialog]').textContent"), /image/i, 'the question says pictures go too');
    await shots(page, 'en-11a-picture-consent.png');
    await tap(page, q('[data-grant-allow]'), 'Allow this page');
    await waitNoDialog(page);
    const done = await ended(page, n, 40000);
    assert.equal(done.result?.text, 'A warm sky over a cold sea.', JSON.stringify(done.error));
    const picked = await inPage(page, 'JSON.parse(JSON.stringify(window.picked))');
    assert.ok(picked.size > IMAGE_MAX_BYTES, `the picture as drawn is over the cap: ${picked.size} bytes`);
    const request = ctx.fake.requests.slice(from).find(r => r.protocol === 'openai');
    assert.ok(request, 'the call reached the model');
    const images = [...JSON.stringify(request.body).matchAll(/data:(image\/[a-z]+);base64,([A-Za-z0-9+/=]+)/g)].map(m => ({ type: m[1], bytes: Buffer.from(m[2], 'base64').length }));
    assert.equal(images.length, 1, 'one picture went');
    assert.ok(images[0].bytes <= IMAGE_MAX_BYTES, `sent within the cap: ${images[0].bytes} bytes`);
    assert.ok(images[0].bytes < picked.size / 2, `much smaller than drawn: ${images[0].bytes} of ${picked.size}`);
    assert.equal(images[0].type, 'image/jpeg', 'a picture without transparency goes as JPEG');
    await shots(page, 'en-11b-picture-answered.png');
    await page.close();
  });

  it('Settings → Models: a saved source is edited in place, its key kept', T, async () => {
    const page = ctx.settings;
    await page.cdp('Page.bringToFront', {});
    await page.cdp('Page.reload', {});
    await showSection(page, 'models');
    assert.ok(await page.waitFor("!!document.querySelector('[data-model-source=fake-openai] [data-model-source-edit]')", 10000), 'the source has Edit');
    await tap(page, q('[data-model-source=fake-openai] [data-model-source-edit]'), 'Edit');
    assert.ok(await page.waitFor("document.querySelector('[data-model-source-form][data-editing]')", 5000), 'the form opens in place');
    const nameField = "(() => { const l = [...document.querySelectorAll('[data-model-source-form] label')].find(l => l.textContent.trim() === 'Name'); return l && document.getElementById(l.htmlFor); })()";
    const keyField = "(() => { const l = [...document.querySelectorAll('[data-model-source-form] label')].find(l => l.textContent.trim() === 'API key'); return l && document.getElementById(l.htmlFor); })()";
    assert.equal(await page.evaluate(`${nameField}.value`), 'Fake OpenAI');
    assert.equal(await page.evaluate(`${keyField}.value`), '', 'the key is not shown');
    assert.equal(JSON.stringify(await page.evaluate("document.querySelector('[data-model-source-form]').outerHTML")).includes(KEY), false, 'nor anywhere in the form');
    await tap(page, nameField, 'Name');
    await page.press('a', { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin', commands: ['selectAll'] });
    await page.press('Delete');
    await page.type('Harbour OpenAI');
    await shots(page, 'en-12-settings-edit-source.png');
    await tap(page, q('[data-model-source-form] button[type=submit]'), 'Save');
    assert.ok(await page.waitFor("window === window.top && !document.querySelector('[data-model-source-form]')", 10000), 'saved: the form closes');
    assert.ok(await page.waitFor("document.querySelector('[data-model-source=fake-openai]')?.textContent.includes('Harbour OpenAI')", 5000), 'the row shows the new name');
    const list = await shellApi(page, 'models.list');
    const saved = list.body.providers.find(p => p.name === 'fake-openai');
    assert.equal(saved.label, 'Harbour OpenAI');
    assert.equal(list.body.providers.filter(p => p.label === 'Harbour OpenAI').length, 1, 'changed, not added');
    // The key it kept still answers.
    const from = ctx.fake.requests.length;
    ctx.fake.script({ text: 'Same key, new name.' });
    assert.equal((await ended(ctx.pageB, await run(ctx.pageB))).result?.text, 'Same key, new name.');
    assert.equal(ctx.fake.requests.slice(from).find(r => r.protocol === 'openai')?.headers.authorization, `Bearer ${KEY}`);
  });

  it('"More ways to allow" opens with one click; Escape shuts the menu, then the dialog', T, async () => {
    const asker = await makeArtifact('One click menu');
    const page = await openShell(asker);
    const n = await run(page);
    await waitDialog(page);
    assert.ok(await page.waitFor("window === window.top && document.querySelector('[role=dialog]')?.contains(document.activeElement)", 10000), 'the dialog has the focus');
    // The page behind the dialog takes no input.
    assert.equal(await page.evaluate("document.querySelector('iframe')?.closest('[inert]') !== null || document.querySelector('iframe')?.inert === true"), true, 'the page is inert');
    await tap(page, q('[data-grant-more]'), 'More ways to allow');
    assert.ok(await page.waitFor(`${q('[data-grant-more]')}?.getAttribute('aria-expanded') === 'true'`, 2000), 'one click opens the menu');
    assert.ok(await page.waitFor(`[...document.querySelectorAll('[role=menuitem]')].some(e => /Allow all Page artifacts/.test(e.textContent)) && ${STILL}`, 5000), 'it names the type by its short name');
    await shots(page, 'en-13-more-ways-menu.png');
    await page.press('Escape');
    assert.ok(await page.waitFor(`${q('[data-grant-more]')}?.getAttribute('aria-expanded') !== 'true'`, 3000), 'Escape shuts the menu');
    assert.equal(await dialogShown(page), true, 'and leaves the dialog');
    await page.press('Escape');
    await waitNoDialog(page);
    assert.equal((await ended(page, n)).error?.code, 'not_granted');
    await page.close();
  });

  it('in Simplified Chinese and the dark theme: the notice, the mark, the panel, Settings and the dialog', T, async () => {
    ctx.zh = await launch({ width: 1280, height: 800, args: ['--lang=zh-CN', '--accept-lang=zh-CN'] });
    const settings = await openSettings(ctx.zh, 'dark');
    assert.equal(await settings.evaluate('navigator.language'), 'zh-CN');
    await setAlways(settings, true);
    assert.match(await settings.evaluate(`${q('[data-always-allow]')}.textContent`), /以后都允许/);
    await settings.evaluate("[document.scrollingElement, ...document.querySelectorAll('*')].forEach(e => { if (e && e.scrollTop) e.scrollTop = 0; })");
    await shots(settings, 'zh-01-settings.png');

    const art = await makeArtifact('无需询问');
    const page = await openShell(art, ctx.zh, 'dark');
    ctx.fake.script({ text: '晨光里的港口。', usage: { input: 80, output: 7 } });
    assert.equal((await ended(page, await run(page))).result?.text, '晨光里的港口。');
    assert.ok(await page.waitFor("document.querySelector('[data-shell-usage-notice=shown]')", 8000), 'the notice shows');
    assert.match(await page.evaluate("document.querySelector('[data-shell-usage-notice]').textContent"), /这个页面开始使用 AI 模型（Harbour OpenAI）/);
    await shots(page, 'zh-02-notice.png');
    await openPanel(page);
    assert.match(await page.evaluate("document.querySelector('[role=dialog]').textContent"), /AI 模型/);
    await shots(page, 'zh-03-panel.png');
    await closePanel(page);
    await page.close();

    await settings.cdp('Page.bringToFront', {});
    await setAlways(settings, false);
    await showSection(settings, 'models');
    await tap(settings, q('[data-model-source=fake-openai] [data-model-source-edit]'), '编辑');
    assert.ok(await settings.waitFor("document.querySelector('[data-model-source-form][data-editing]')", 5000), 'the form opens');
    assert.match(await settings.evaluate("document.querySelector('[data-model-source-form]').textContent"), /修改 Harbour OpenAI/);
    await shots(settings, 'zh-04-settings-edit-source.png');

    const asker = await makeArtifact('问一下');
    const other = await openShell(asker, ctx.zh, 'dark');
    const n = await run(other);
    await waitDialog(other);
    await tap(other, q('[data-grant-more]'), '其他允许方式');
    assert.ok(await other.waitFor(`${q('[data-grant-more]')}?.getAttribute('aria-expanded') === 'true' && ${STILL}`, 3000), 'the menu opens');
    await shots(other, 'zh-05-consent-menu.png');
    await other.press('Escape');
    await other.press('Escape');
    await waitNoDialog(other);
    assert.equal((await ended(other, n)).error?.code, 'not_granted');
  });
});
