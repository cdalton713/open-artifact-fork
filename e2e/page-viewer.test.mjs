// End-to-end test of what the frame does for the person viewing a page, in Chrome: a real daemon (in this process,
// from source, in a temporary home) with one `page` artifact the agent rewrites between the cases.
//
// - Translate: a page in French offers Translate in the bar. With a translator in the Shell, the page sends its text up
//   to it; without one, the page uses its own. Show original puts the page's words back. The browser's translator is a
//   stand-in here (Chrome downloads its language packs on demand). Translate is hidden for now: the bar offers nothing.
// - Print: Export > PDF lays the page out as on paper (its print rules on, its scroll boxes open) and the frame's
//   shell prints it at the page's full height; once printing ends the page is as it was.
// - A file change reloads the page where the person was: the window's scroll and a scrolled box's, and what they typed
//   and pressed while it reloaded, with any fragment in the address.
//
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { clickOn } from './lib/host-page.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 90000 };
/** As `OFFER_TRANSLATE` in packages/shell/src/shell/translate.ts: Translate is hidden for now. */
const OFFER_TRANSLATE = false;
const TRANSLATE = { ...T, skip: !OFFER_TRANSLATE && 'Translate is hidden for now' };
/** The page's own frame (its shell's document holds `#stage`). */
const IN_PAGE = "location.hostname.endsWith('.frame.localhost') && !document.getElementById('stage')";
/** The frame's shell, which holds the page's frame in `#stage`. */
const IN_SHELL = "!!document.getElementById('stage') && !!document.querySelector('#stage iframe')";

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

const FRENCH =
  '<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Recettes</title></head><body>' +
  '<h1 id="title">Les recettes de la semaine</h1>' +
  '<p id="first">Une soupe de légumes avec du pain frais et un peu de fromage.</p>' +
  '<p id="second">Un gâteau au chocolat pour le dessert du dimanche soir.</p>' +
  '<p id="kept" translate="no">Bonjour tout le monde</p>' +
  '</body></html>';

const PRINTED =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Report</title><style>' +
  'body{margin:0;font:16px/20px sans-serif}#box{height:100px;overflow:auto}#box div{height:900px}' +
  '@media print{#only-screen{display:none}}#next{break-before:page}</style></head><body>' +
  '<p id="only-screen">Shown on screen</p><div id="box"><div>A long list</div></div><section id="next"><h2>Next part</h2></section>' +
  '<script>window.__events=[];addEventListener("beforeprint",()=>__events.push("before"));' +
  'addEventListener("afterprint",(e)=>__events.push("after:"+e.detail))</script></body></html>';

const TALL = (word) =>
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Long</title><style>' +
  'body{margin:0;font:16px/20px sans-serif}.row{height:200px}#list{height:150px;overflow:auto}#list p{height:100px;margin:0}</style></head><body>' +
  `<h1>${word}</h1><div id="list">${Array.from({ length: 20 }, (_, i) => `<p>Item ${i}</p>`).join('')}</div>` +
  Array.from({ length: 30 }, (_, i) => `<div class="row" id="row-${i}">Row ${i}</div>`).join('') +
  '</body></html>';

const FORM =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Form</title><style>' +
  'body{margin:0;font:16px/20px sans-serif}input{display:block;margin:12px;width:240px;height:28px}</style></head><body>' +
  '<input id="name" placeholder="Name"><input id="agree" type="checkbox">' +
  '<input id="level" type="range" min="0" max="10" value="3"><input id="tint" type="color" value="#FF0000">' +
  '</body></html>';

/** The stand-in for the browser's translator: `mark` before each text it translates. */
const translator = (mark) =>
  `({ availability: async () => 'available', create: async () => ({ translate: async (text) => ${JSON.stringify(mark)} + text, destroy() {} }) })`;

describe("the frame, for the person viewing a page", { skip: skip() }, () => {
  const ctx = {};
  const tool = async args => {
    const out = await ctx.daemon.tools.call('Artifact', args, ctx.caller);
    assert.equal(out.error, undefined, JSON.stringify(out.error));
    return out;
  };
  /** The page's own frame answers `expression`, or undefined. */
  const inPage = async expression => (await ctx.page.evaluateAll(`(${IN_PAGE}) ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined);
  /** The frame's shell answers `expression`, or undefined. */
  const inShell = async expression => (await ctx.page.evaluateAll(`(${IN_SHELL}) ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined);
  const write = html => tool({ action: 'publish', url: ctx.url, files: { 'index.html': html } });
  const until = async (expression, ms, where = inPage) => {
    const end = Date.now() + ms;
    let last;
    while (Date.now() < end) {
      last = await where(expression);
      if (last) return last;
      await new Promise(r => setTimeout(r, 100));
    }
    return last;
  };

  /** Clicks with the real mouse the middle of what `selector` finds in the page, through the Shell's and the frame's frames. */
  const clickInPage = async selector => {
    const at = await inPage(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    const stage = await inShell("(() => { const r = document.querySelector('#stage iframe').getBoundingClientRect(); return [r.x, r.y]; })()");
    const outer = await ctx.page.evaluate("(() => { const r = [...document.querySelectorAll('iframe')].find(f => f.offsetWidth > 200).getBoundingClientRect(); return [r.x, r.y]; })()");
    await ctx.page.click(at[0] + stage[0] + outer[0], at[1] + stage[1] + outer[1]);
  };

  before(async () => {
    const tmp = tmpDir('page-viewer');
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
    ctx.caller = { harness: 'dsh', session: 'e2e-page-viewer', workspace };
    const made = await tool({ action: 'publish', type_url: 'open-artifacts://type/page', title: 'Untitled page', open: 'never' });
    ctx.url = made.url;
    ctx.id = ctx.daemon.store.require(made.url).id;
    await write(FRENCH);
    ctx.browser = await launch({ width: 1100, height: 760, args: ['--lang=en-US'] });
    // The Share panel asks about sharing on the web, which this daemon has no service for.
    ctx.page = await ctx.browser.load(`${ctx.daemon.origin}/a/${ctx.id}`, { ready: `(${IN_PAGE}) && !!document.getElementById('first')`, ignore: [/favicon\.ico/, /open-artifacts\.artifact\.share/] });
    assert.deepEqual(ctx.page.problems, []);
  });

  after(async () => {
    await ctx.browser?.close();
    await ctx.daemon?.close();
    removeTmp();
  });

  const button = "document.querySelector('[data-translate-button]')";
  const label = `${button}?.textContent.trim()`;

  it('while Translate is hidden, offers nothing for a page in another language', { ...T, skip: OFFER_TRANSLATE && 'Translate is offered' }, async () => {
    await inPage(`(window.Translator = ${translator('[page] ')}, true)`);
    await ctx.page.evaluate(`(window.Translator = ${translator('[shell] ')}, true)`);
    // The Shell would have asked the page a few times by now.
    await new Promise(r => setTimeout(r, 4000));
    assert.equal(await ctx.page.evaluate(`${button} === null`), true, `the bar offers: ${await ctx.page.evaluate(label)}`);
  });

  it('offers Translate for a page in another language, translates it with the Shell\'s translator, and shows the original again', TRANSLATE, async () => {
    // The Shell asks the page what language it is in a few times after it loads: the stand-ins are there by then.
    await inPage(`(window.Translator = ${translator('[page] ')}, true)`);
    await ctx.page.evaluate(`(window.Translator = ${translator('[shell] ')}, true)`);
    assert.ok(await ctx.page.waitFor(`${label} === 'Translate'`, 20000), `no Translate in the bar: ${await ctx.page.evaluate(label)}`);
    assert.match(String(await ctx.page.evaluate(`${button}.getAttribute('aria-label')`)), /^Translate to /);
    const order = "[...document.querySelectorAll('header button')].map((b) => b.hasAttribute('data-translate-button') ? 'translate' : [b.textContent.trim(), b.getAttribute('aria-label')].includes('Share') ? 'share' : '').filter(Boolean).join(' ')";
    assert.equal(await ctx.page.evaluate(order), 'translate share', 'Translate comes before Share in the bar');
    await clickOn(ctx.page, button, 'Translate');
    assert.ok(await ctx.page.waitFor(`${label} === 'Show original'`, 20000), `not translated: ${await ctx.page.evaluate(label)}`);
    assert.equal(await inPage("document.getElementById('first').textContent"), '[shell] Une soupe de légumes avec du pain frais et un peu de fromage.');
    assert.equal(await inPage("document.getElementById('title').textContent"), '[shell] Les recettes de la semaine');
    assert.equal(await inPage("document.getElementById('kept').textContent"), 'Bonjour tout le monde', 'translate="no" is kept as written');
    assert.equal(await inPage('document.documentElement.lang'), 'en-US');
    await clickOn(ctx.page, button, 'Show original');
    assert.ok(await ctx.page.waitFor(`${label} === 'Translate'`, 10000), `still translated: ${await ctx.page.evaluate(label)}`);
    assert.equal(await inPage("document.getElementById('first').textContent"), 'Une soupe de légumes avec du pain frais et un peu de fromage.');
    assert.equal(await inPage('document.documentElement.lang'), 'fr');
  });

  it("translates with the page's own translator when the Shell has none", TRANSLATE, async () => {
    await ctx.page.evaluate('(delete window.Translator, true)');
    await clickOn(ctx.page, button, 'Translate');
    assert.ok(await ctx.page.waitFor(`${label} === 'Show original'`, 20000), `not translated: ${await ctx.page.evaluate(label)}`);
    assert.equal(await inPage("document.getElementById('second').textContent"), '[page] Un gâteau au chocolat pour le dessert du dimanche soir.');
    await clickOn(ctx.page, button, 'Show original');
    assert.ok(await ctx.page.waitFor(`${label} === 'Translate'`, 10000));
    assert.equal(await inPage("document.getElementById('second').textContent"), 'Un gâteau au chocolat pour le dessert du dimanche soir.');
  });

  it('offers nothing for a page in the viewer\'s language', T, async () => {
    await write(PRINTED);
    assert.ok(await until("document.getElementById('box') ? true : undefined", 20000), 'the new page did not load');
    await inPage(`(window.Translator = ${translator('[page] ')}, true)`);
    await new Promise(r => setTimeout(r, 3000));
    assert.equal(await ctx.page.evaluate(`${button} === null`), true, `the bar offers: ${await ctx.page.evaluate(label)}`);
  });

  it('Export > PDF lays the page out as on paper, prints the frame at its full height, then puts the page back', T, async () => {
    await inShell('(window.print = () => { window.__printed = `printed, marked: ${!!document.querySelector("#stage iframe[data-printing]")}`; }, true)');
    await ctx.page.evaluate(`document.querySelector('header button[aria-label="Share"]').click()`);
    const exportTab = `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Export')`;
    assert.ok(await ctx.page.waitFor(exportTab, 4000), await ctx.page.evaluate('document.body.innerText'));
    await ctx.page.evaluate(exportTab + '.click()');
    const row = `[...document.querySelectorAll('[data-export-row]')].find(el => el.dataset.exportRow === 'PDF')`;
    assert.ok(await ctx.page.waitFor(row, 8000), await ctx.page.evaluate('document.body.innerText'));
    await ctx.page.evaluate(row + '.click()');
    assert.equal(await until('window.__printed', 15000, inShell), 'printed, marked: true', 'the frame\'s shell printed the page\'s frame');
    assert.match(String(await inShell('[...document.querySelectorAll("style")].map(s => s.textContent).join("")')), /@media print\{[^]*iframe\[data-printing\]\{[^}]*height:\d+px!important/);
    // Laid out as on paper: its print rule holds, its scroll box shows everything, and its break starts a sheet.
    assert.deepEqual(await inPage(`({
      events: window.__events.join(),
      screenOnly: getComputedStyle(document.getElementById('only-screen')).display,
      box: document.getElementById('box').clientHeight,
      inert: document.body.inert,
    })`), { events: 'before', screenOnly: 'none', box: 900, inert: false });
    await inShell("(dispatchEvent(new Event('afterprint')), true)");
    assert.ok(await until("window.__events.join() === 'before,after:true' ? true : undefined", 10000), `afterprint: ${await inPage('window.__events.join()')}`);
    assert.deepEqual(await inPage(`({ screenOnly: getComputedStyle(document.getElementById('only-screen')).display, box: document.getElementById('box').clientHeight })`), { screenOnly: 'block', box: 100 });
    assert.equal(await inShell('!!document.querySelector("#stage iframe[data-printing]")'), false);
  });

  it('a file change reloads the page where the person was: the window and a scrolled box', T, async () => {
    await write(TALL('First'));
    assert.ok(await until("document.querySelector('h1')?.textContent === 'First' ? true : undefined", 20000), 'the long page did not load');
    await inPage("(document.getElementById('list').scrollTop = 420, window.scrollTo(0, 2000), true)");
    // The window's position is kept a moment after the scroll stops.
    await new Promise(r => setTimeout(r, 600));
    await write(TALL('Second'));
    assert.ok(await until("document.querySelector('h1')?.textContent === 'Second' ? true : undefined", 20000), 'the change did not show');
    assert.ok(await until('Math.round(scrollY) === 2000 ? true : undefined', 5000), `the window is at ${await inPage('scrollY')}`);
    assert.ok(await until("document.getElementById('list').scrollTop === 420 ? true : undefined", 5000), `the box is at ${await inPage("document.getElementById('list').scrollTop")}`);
    assert.deepEqual(ctx.page.problems, []);
  });

  it('what the person types and presses while a file change reloads the page is played into the new page', T, async () => {
    await write(FORM);
    assert.ok(await until("document.getElementById('name') ? true : undefined", 20000), 'the form did not load');
    await clickInPage('#name');
    assert.equal(await inPage('document.activeElement?.id'), 'name');
    // What the frame's shell asks just before it loads the page again for a file change.
    await inShell("(document.querySelector('#stage iframe').contentWindow.postMessage({ __frame_hot_capture: true, gen: 1 }, '*'), true)");
    assert.ok(await until("sessionStorage.getItem('open-artifacts:reload') ? true : undefined", 5000), 'the page kept nothing for the reload');
    await ctx.page.type('Ada');
    await clickInPage('#agree');
    assert.deepEqual(await inPage("({ name: document.getElementById('name').value, agree: document.getElementById('agree').checked })"), { name: 'Ada', agree: true });
    await inPage('(window.__before = true, location.replace(location.href), true)');
    assert.ok(await until("!window.__before && document.readyState === 'complete' && document.getElementById('agree')?.checked ? true : undefined", 10000), 'the press was not played');
    assert.deepEqual(await inPage("({ name: document.getElementById('name').value, level: document.getElementById('level').value, tint: document.getElementById('tint').value })"), { name: 'Ada', level: '3', tint: '#ff0000' });
    // A reload the shell did not ask for puts nothing back.
    await inPage('(window.__before = true, location.replace(location.href), true)');
    assert.ok(await until("!window.__before && document.readyState === 'complete' && document.getElementById('name') ? true : undefined", 10000), 'the page did not load again');
    await new Promise(r => setTimeout(r, 300));
    assert.deepEqual(await inPage("({ name: document.getElementById('name').value, agree: document.getElementById('agree').checked })"), { name: '', agree: false });
    assert.deepEqual(ctx.page.problems, []);
  });

  // 2026-12-05 (#129): with a bare '%' in the fragment, a file change lost the scrolled box, and a page that wrote such
  // a fragment while it loaded threw URIError, which the agent's check of the page reported as a script error.
  it("a fragment with a bare '%' keeps the place on a file change and throws nothing", T, async () => {
    await write(TALL('Third'));
    assert.ok(await until("document.querySelector('h1')?.textContent === 'Third' ? true : undefined", 20000), 'the long page did not load');
    await inPage("(document.getElementById('list').scrollTop = 420, location.hash = '100%', true)");
    await new Promise(r => setTimeout(r, 600));
    await write(TALL('Fourth'));
    assert.ok(await until("document.querySelector('h1')?.textContent === 'Fourth' ? true : undefined", 20000), 'the change did not show');
    assert.ok(await until("document.getElementById('list').scrollTop === 420 ? true : undefined", 5000), `the box is at ${await inPage("document.getElementById('list').scrollTop")}`);
    // A page that keeps its state in the fragment and writes it as it loads.
    await write(TALL('Fifth').replace('</body>', "<script>location.hash = 'zoom=100%'</script></body>"));
    assert.ok(await until("document.querySelector('h1')?.textContent === 'Fifth' && location.hash === '#zoom=100%' ? true : undefined", 20000), 'the page did not load');
    assert.ok(await until("document.getElementById('list').scrollTop === 420 ? true : undefined", 5000), `the box is at ${await inPage("document.getElementById('list').scrollTop")}`);
    await new Promise(r => setTimeout(r, 500));
    assert.deepEqual(ctx.page.problems, []);
  });
});
