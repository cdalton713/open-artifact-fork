// End-to-end test of a page being replaced by a new version of itself, in Chrome: a real daemon (in this process, from
// source, in a temporary home) with one `page` artifact the agent rewrites, and a gate between Chrome and the servers
// (lib/gate.mjs) that holds files back or cuts them off.
//
// - The person keeps their place by what they were reading: a version with more text and pictures above it shows the same
//   paragraph at the same height, also as those pictures arrive late; once they scroll, the page is theirs.
// - The last version stays in front until the new one has drawn, and what they scroll and type there goes along.
// - A second change while the first still loads loses neither.
// - Text an input method has not settled is not lost to a file change.
// - Pictures, style sheets and the page's own behaviors script that a broken connection lost come once it is back.
// - A request sent from the Ask pane: the page goes to what the new version changed, unless the person did something.
//
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { openGate } from './lib/gate.mjs';
import { clickOn } from './lib/host-page.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 90000 };
/** The page's own frame (its shell's document holds `#stage`). */
const IN_PAGE = "location.hostname.endsWith('.frame.localhost') && !document.getElementById('stage')";
/** The frame's shell, which holds the page's frame in `#stage`. */
const IN_SHELL = "!!document.getElementById('stage') && !!document.querySelector('#stage iframe')";
/** What the browser and these tests report on purpose: files the gate cut off. */
const EXPECTED = [/favicon\.ico/, /open-artifacts\.artifact\.share/, /late\.svg|lost\.(svg|css)|never-there\.svg|open-artifacts-page\.js/, /ERR_EMPTY_RESPONSE|ERR_CONNECTION|ERR_PROXY/];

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

const PICTURE = height => `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="${height}"><rect width="200" height="${height}" fill="teal"/></svg>`;
const WORDS = 'harbour river hill bridge market tower garden station library mill quarry orchard'.split(' ');
/**
 * A page of paragraphs told apart by their words alone, no ids. `above`: what comes before them; `edit` changes one.
 * `field`: the name of its text field (a draft stays with a field of the same name).
 */
const STORY = (version, { above = '', head = '', field = '', edit = text => text } = {}) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Story</title>${head}<style>body{margin:0;font:16px/20px sans-serif}p{margin:0 0 20px;min-height:80px}img{display:block}</style></head><body>` +
  `<h1 id="version">${version}</h1><input id="note" name="${field}" aria-label="Note">${above}` +
  Array.from({ length: 48 }, (_, i) => `<p>${edit(`Part ${i + 1}: how the ${WORDS[i % 12]} looked in year ${1900 + i}.`, i + 1)}</p>`).join('') +
  '</body></html>';
/** Where the paragraph that starts with `Part <n>:` is on the screen. */
const part = n => `Math.round([...document.querySelectorAll('p')].find(p => p.textContent.startsWith('Part ${n}:')).getBoundingClientRect().top)`;

describe('a page replaced by a new version of itself', { skip: skip() }, () => {
  const ctx = {};
  const publish = async files => {
    const out = await ctx.daemon.tools.call('Artifact', { action: 'publish', url: ctx.url, files }, ctx.caller);
    assert.equal(out.error, undefined, JSON.stringify(out.error));
  };
  const answers = async (where, expression) => (await ctx.page.evaluateAll(`(${where}) ? (${expression}) : undefined`).catch(() => [])).filter(v => v !== undefined);
  /** The page's own frame answers `expression`, or undefined; with two versions there, the one whose heading is `version`. */
  const inPage = async (expression, version = ctx.version) => (await answers(`${IN_PAGE} && document.getElementById('version')?.textContent === ${JSON.stringify(version)}`, expression))[0];
  const inShell = async expression => (await answers(IN_SHELL, expression))[0];
  const until = async (ask, what, ms = 15000) => {
    const end = Date.now() + ms;
    let last;
    while (Date.now() < end) {
      last = await ask();
      if (last) return last;
      await new Promise(r => setTimeout(r, 50));
    }
    assert.fail(`${what} (last: ${JSON.stringify(last)})`);
  };
  const frames = () => inShell("document.querySelectorAll('#stage iframe').length");
  const drawnTwice = 'new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))';
  /** `version` alone is on the screen. */
  const shown = async version => {
    ctx.version = version;
    await until(() => inPage('true'), `${version} did not load`);
    await until(async () => (await frames()) === 1, 'the last version stayed');
    await inShell(drawnTwice);
    await inPage(drawnTwice);
  };
  /** Publishes `html` as `version` and waits until it is the page on the screen. */
  const show = async (version, options, files = {}) => {
    await publish({ 'index.html': STORY(version, options), ...files });
    await shown(version);
  };
  /** Where a point of the page's frame is in the window. */
  const onWindow = async (x, y) => {
    const stage = await inShell("(() => { const r = document.querySelector('#stage iframe').getBoundingClientRect(); return [r.x, r.y]; })()");
    const outer = await ctx.page.evaluate("(() => { const r = [...document.querySelectorAll('iframe')].find(f => f.offsetWidth > 200).getBoundingClientRect(); return [r.x, r.y]; })()");
    return [x + stage[0] + outer[0], y + stage[1] + outer[1]];
  };
  /** Turns the mouse's wheel over the page, as a person scrolls. */
  const wheel = async deltaY => {
    const [x, y] = await onWindow(300, 300);
    await ctx.page.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
  };
  const toTop = async () => {
    await inPage('(scrollTo(0, 0), true)');
    await new Promise(r => setTimeout(r, 300));
  };
  const clickNote = async () => {
    await toTop();
    const [left, top] = await inPage("(() => { const r = document.getElementById('note').getBoundingClientRect(); return [r.x + 20, r.y + r.height / 2]; })()");
    await ctx.page.click(...(await onWindow(left, top)));
    await until(() => inPage("document.activeElement?.id === 'note'"), 'the field did not get the focus');
  };
  /** Scrolls the page and waits until the place is kept. */
  const scrollTo = async top => {
    await inPage(`(scrollTo(0, ${top}), true)`);
    await until(() => inPage(`(JSON.parse(sessionStorage.getItem(Object.keys(sessionStorage).find(k => k.startsWith('open-artifacts:scroll'))) ?? '{}').y === ${top}) || undefined`), 'the place was not kept');
  };

  before(async () => {
    const tmp = tmpDir('page-reload');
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
    ctx.caller = { harness: 'dsh', session: 'e2e-page-reload', workspace };
    const made = await ctx.daemon.tools.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title: 'Story', open: 'never' }, ctx.caller);
    ctx.url = made.url;
    ctx.id = ctx.daemon.store.require(made.url).id;
    await publish({ 'index.html': STORY('Start') });
    ctx.gate = await openGate();
    ctx.browser = await launch({ width: 1100, height: 760, args: ['--lang=en-US', ...ctx.gate.args] });
    ctx.page = await ctx.browser.load(`${ctx.daemon.origin}/a/${ctx.id}`, {
      ready: `(${IN_PAGE}) && !!document.getElementById('version')`,
      ignore: EXPECTED,
    });
    ctx.version = 'Start';
  });
  after(async () => {
    await ctx.browser?.close();
    await ctx.gate?.close();
    await ctx.daemon?.close();
    removeTmp();
  });
  beforeEach(() => ctx.gate.open());

  it('shows the paragraph the person was reading where it was, also as pictures above it arrive', T, async () => {
    await show('Read');
    await scrollTo(2000);
    const at = await inPage(part(23));
    ctx.gate.hold(/late\.svg/);
    const above = '<h2>A new introduction</h2><p>It takes some room above everything else.</p><img src="late.svg" alt="">';
    await publish({ 'index.html': STORY('Longer', { above }), 'late.svg': PICTURE(700) });
    await shown('Longer');
    assert.ok(Math.abs((await inPage(part(23))) - at) <= 1, `the paragraph is at ${await inPage(part(23))}, was at ${at}`);
    assert.ok(ctx.gate.holding() > 0, 'the picture arrived already');
    const before = await inPage('scrollY');
    ctx.gate.open();
    await until(() => inPage("document.querySelector('img').naturalHeight === 700 || undefined"), 'the picture did not load');
    await inPage(drawnTwice);
    assert.ok(Math.abs((await inPage(part(23))) - at) <= 1, `with the picture the paragraph is at ${await inPage(part(23))}, was at ${at}`);
    assert.ok((await inPage('scrollY')) >= before + 690, 'the page did not get longer above it');
    // The words of the paragraph itself changed: it is still the 23rd of as many.
    await show('Edited', { above, edit: text => text.replace('looked', 'seemed') });
    assert.ok(Math.abs((await inPage(part(23))) - at) <= 1, `with other words the paragraph is at ${await inPage(part(23))}, was at ${at}`);
    assert.deepEqual(ctx.page.problems, []);
  });

  it('leaves the page where the person scrolls it while pictures above still arrive', T, async () => {
    await show('Scrolled');
    await scrollTo(2000);
    ctx.gate.hold(/late\.svg/);
    await publish({ 'index.html': STORY('Theirs', { above: '<img src="late.svg?b" alt="">' }), 'late.svg': PICTURE(700) });
    await shown('Theirs');
    const from = await inPage('scrollY');
    await wheel(400);
    await until(() => inPage(`scrollY >= ${from + 390} || undefined`), 'the wheel did not scroll the page');
    await new Promise(r => setTimeout(r, 400));
    const at = await inPage(part(29));
    ctx.gate.open();
    await until(() => inPage("document.querySelector('img').naturalHeight === 700 || undefined"), 'the picture did not load');
    await new Promise(r => setTimeout(r, 300));
    assert.ok(Math.abs((await inPage(part(29))) - at) <= 2, `the paragraph is at ${await inPage(part(29))}, was at ${at}`);
    assert.deepEqual(ctx.page.problems, []);
  });

  it('knows the place of a page that is taken away as it scrolls', T, async () => {
    await show('Scrolling');
    await scrollTo(2000);
    // The place is written down a moment after a scroll: that moment does not come any more.
    await inPage("(() => { const later = window.setTimeout; window.setTimeout = (fn, ms, ...rest) => (ms === 150 ? 0 : later(fn, ms, ...rest)); return true; })()");
    await inPage('new Promise(done => { addEventListener("scroll", () => done(true), { once: true }); scrollTo(0, 2400); })');
    const at = await inPage(part(27));
    await show('Gone on', { above: '<h2>A new introduction</h2><p>It takes some room above everything else.</p>' });
    assert.ok(Math.abs((await inPage(part(27))) - at) <= 1, `the paragraph is at ${await inPage(part(27))}, was at ${at}`);
    assert.deepEqual(ctx.page.problems, []);
  });

  it('keeps the last version in front until the new one has drawn, with what the person does there', T, async () => {
    await show('Shown');
    await clickNote();
    await ctx.page.type('Ask');
    ctx.gate.hold(/slow\.js/);
    await publish({ 'index.html': STORY('Slow', { head: '<script src="slow.js"></script>' }), 'slow.js': 'window.slow = true;' });
    await until(() => ctx.gate.holding() > 0, 'the new version did not start');
    await new Promise(r => setTimeout(r, 400));
    assert.equal(await frames(), 2, 'the last version gave way to a page with nothing on it');
    assert.equal(await inPage("document.getElementById('version').textContent", 'Shown'), 'Shown');
    await ctx.page.type(' Ada');
    assert.equal(await inPage("document.getElementById('note').value", 'Shown'), 'Ask Ada');
    await wheel(600);
    const at = await until(() => inPage('scrollY >= 590 ? Math.round(scrollY) : undefined', 'Shown'), 'the last version did not scroll');
    ctx.gate.open();
    await shown('Slow');
    await until(() => inPage("document.getElementById('note').value === 'Ask Ada' || undefined"), 'what was typed did not come along');
    assert.ok(Math.abs((await inPage('scrollY')) - at) <= 1, `the page is at ${await inPage('scrollY')}, was at ${at}`);
    await until(() => inPage("document.activeElement?.id === 'note' || undefined"), 'the field lost the focus');
    await ctx.page.type('!');
    assert.equal(await inPage("document.getElementById('note').value"), 'Ask Ada!');
    assert.deepEqual(ctx.page.problems, []);
  });

  it('loses nothing to a second change while the first still loads', T, async () => {
    await show('First', { field: 'second' });
    await clickNote();
    await ctx.page.type('Draft');
    ctx.gate.hold(/slow\.js/);
    await publish({ 'index.html': STORY('Second', { field: 'second', head: '<script src="slow.js?2"></script>' }), 'slow.js': 'window.slow = true;' });
    await until(() => ctx.gate.holding() > 0, 'the second version did not start');
    await ctx.page.type(' two');
    await publish({ 'index.html': STORY('Third', { field: 'second' }) });
    await shown('Third');
    await until(() => inPage("document.getElementById('note').value === 'Draft two' || undefined"), 'the draft is gone');
    assert.equal(await inPage('document.activeElement?.id'), 'note');
    assert.deepEqual(ctx.page.problems, []);
  });

  it('waits for text the person is still composing', T, async () => {
    await show('Compose', { field: 'composed' });
    await clickNote();
    // DevTools composes text only in the tab's own document, not in a frame of another origin: its events, by hand.
    const compose = (type, text) => inPage(`(() => {
      const note = document.getElementById('note');
      if (${JSON.stringify(type)} === 'compositionstart') note.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      note.value = ${JSON.stringify(text)};
      if (${JSON.stringify(type)} === 'compositionend') note.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: note.value }));
      return true;
    })()`);
    await ctx.page.type('x');
    await compose('compositionstart', 'xにほ');
    await publish({ 'index.html': STORY('Composed', { field: 'composed' }) });
    await new Promise(r => setTimeout(r, 700));
    assert.equal(await frames(), 1, 'the change did not wait');
    assert.equal(await inPage("document.getElementById('note').value", 'Compose'), 'xにほ');
    await compose('compositionend', 'x日本');
    await shown('Composed');
    await until(() => inPage("document.getElementById('note').value === 'x日本' || undefined"), 'the text is gone');
    assert.deepEqual(ctx.page.problems, []);
  });

  it('loads what a broken connection lost once the server answers again, and not what is missing', T, async () => {
    const files = { 'lost.svg': PICTURE(120), 'lost.css': 'h1{color:rgb(1, 2, 3)}' };
    ctx.gate.cut(/lost\.(svg|css)/);
    await show('Lost', { head: '<link rel="stylesheet" href="lost.css">', above: '<img id="lost" src="lost.svg" alt=""><img id="none" src="never-there.svg" alt="">' }, files);
    await until(() => inPage("document.getElementById('lost').complete || undefined"), 'the picture is still on its way');
    assert.equal(await inPage("document.getElementById('lost').naturalHeight"), 0);
    const pageAddress = /^HEAD .*\/_f\/[^/]+\/$/;
    const asked = ctx.gate.seen(pageAddress).length;
    // The server cannot be reached at all from here on.
    ctx.gate.cut(/\/_f\/[^/]+\/$/);
    await until(() => ctx.gate.seen(pageAddress).length > asked, 'the page did not ask for its server', 10000);
    assert.equal(await inPage("document.getElementById('lost').naturalHeight"), 0);
    ctx.gate.open();
    await until(() => inPage("document.getElementById('lost').naturalHeight === 120 || undefined"), 'the picture did not come back', 30000);
    await until(() => inPage("getComputedStyle(document.querySelector('h1')).color === 'rgb(1, 2, 3)' || undefined"), 'the style sheet did not come back');
    assert.equal(ctx.gate.seen(/never-there\.svg/).length, 1, 'a picture the server does not have was asked for again');
  });

  it("loads the page's own behaviors again when their script did not arrive", T, async () => {
    ctx.gate.cut(/open-artifacts-page\.js/);
    await publish({ 'index.html': STORY('Bare') });
    await shown('Bare');
    assert.equal(await inPage('window.__openArtifactsPage === undefined'), true);
    ctx.gate.open();
    await until(() => inPage('window.__openArtifactsPage || undefined'), 'the behaviors did not come');
    assert.equal(await inPage("document.querySelectorAll('script[src*=\"open-artifacts-page\"]').length"), 1, 'the second try stayed in the document');
  });

  describe('for a request sent from the Ask pane', () => {
    const askPane = `document.querySelector('aside[aria-label^="Ask "]')`;
    const askButton = `[...document.querySelectorAll('header button')].find(b => /^Ask /.test(b.textContent.trim()))`;
    const send = async words => {
      if (!(await ctx.page.evaluate(`!!${askPane}`))) await clickOn(ctx.page, askButton, 'Ask');
      const field = `${askPane}?.querySelector('form textarea')`;
      await until(() => ctx.page.evaluate(`!!${field}`), 'the Ask pane did not open');
      await clickOn(ctx.page, field, 'the Ask field');
      await ctx.page.cdp('Input.insertText', { text: words });
      await ctx.page.press('Enter');
      await until(() => inPage(`(JSON.parse(sessionStorage.getItem('open-artifacts:follow') ?? '{}').version === location.pathname.split('/')[2]) || undefined`), 'the page heard of no request');
    };
    const longer = n => (text, i) => (i === n ? `${text} The mayor of the time wrote about it at length, and people still quote what was said then.` : text);

    it('goes to what the new version changed', T, async () => {
      await show('Asked');
      await toTop();
      await send('Say more about year 1939');
      await show('Answered', { edit: longer(40) });
      await until(() => inPage(`(() => { const top = ${part(40)}; return (top > 100 && top < innerHeight - 100) || undefined; })()`), 'the changed paragraph is not on the screen');
      assert.deepEqual(ctx.page.problems, []);
    });

    it('stays where the person is once they did something themselves', T, async () => {
      await show('Asked again', { edit: longer(40) });
      await toTop();
      await send('Say more about year 1934');
      await wheel(200);
      await until(() => inPage('scrollY >= 190 || undefined'), 'the wheel did not scroll the page');
      await new Promise(r => setTimeout(r, 400));
      const at = await inPage('Math.round(scrollY)');
      await show('Answered again', { edit: longer(35) });
      await new Promise(r => setTimeout(r, 1500));
      assert.ok(Math.abs((await inPage('Math.round(scrollY)')) - at) <= 1, `the page went to ${await inPage('scrollY')} from ${at}`);
      assert.deepEqual(ctx.page.problems, []);
    });
  });
});
