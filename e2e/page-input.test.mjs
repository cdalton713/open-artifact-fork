// End-to-end test of the keyboard and the focus between a page and the Shell around it, in Chrome with real keys and a
// real mouse: a real daemon (in this process, from source, in a temporary home) with one `page` artifact the agent
// rewrites between the cases.
//
// - The person comes back from the Shell (its menu, a dialog the page's own button opened): the field or the button they
//   were at has the focus again, a number field with its caret where they left off. Also in a host's frame that refuses
//   a page's own focus().
// - Escape in the page closes the Shell's comments; Escape twice, then Tab, leaves a page that keeps Tab to itself.
// - Cmd+P (Ctrl+P) prints the page, from the page and from the Shell's bar, unless the page uses the key. Alt+C works
//   on a keyboard set to another script.
// - Text the person selects offers a comment on those words.
// - A page that scrolls and has nothing to focus is one steady tab stop. In Safari a box that scrolls is one too, and in
//   an Android app the comma of a number pad types the point (each as the browser's user agent says).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { clickOn } from './lib/host-page.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 90000 };
/** The page's own frame (its shell's document holds `#stage`). */
const IN_PAGE = "location.hostname.endsWith('.frame.localhost') && !document.getElementById('stage')";
/** The frame's shell, which holds the page's frame in `#stage`. */
const IN_SHELL = "!!document.getElementById('stage') && !!document.querySelector('#stage iframe')";
const MAC = process.platform === 'darwin';
const COMMAND = MAC ? { meta: true } : { ctrl: true };
const IGNORE = [/favicon\.ico/, /open-artifacts\.artifact\.share/, /[Pp]ermissions policy/, /Blocked autofocusing/];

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

const sleep = ms => new Promise(r => setTimeout(r, ms));
/** A page whose body is `body` and whose script is `script`; `ready` tells it from the one before. */
const html = (ready, body, script = '', style = '') =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Input</title><style>body{font:16px/24px sans-serif;margin:24px}${style}</style></head>` +
  `<body data-ready="${ready}">${body}<script>${script}</script></body></html>`;
const CAMERA = "document.getElementById('camera').onclick=()=>navigator.mediaDevices.getUserMedia({video:true}).catch(()=>{})";

/** A tab with the artifact in it, and ways to look and press inside the page. */
function viewing(page) {
  const ask = where => async expression => (await page.evaluateAll(`(${where}) ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined);
  const inPage = ask(IN_PAGE);
  const inShell = ask(IN_SHELL);
  const until = async (expression, what, where = inPage, ms = 8000) => {
    const end = Date.now() + ms;
    for (;;) {
      const got = await where(expression);
      if (got) return got;
      if (Date.now() > end) throw new Error(`${what}: ${JSON.stringify(got)}`);
      await sleep(50);
    }
  };
  /** The new version of the page is the one on screen, and drawn. */
  const shows = async ready => {
    await until(`document.body?.dataset.ready === '${ready}' && document.readyState === 'complete'`, `the page ${ready} did not load`);
    await until("document.querySelectorAll('#stage iframe').length === 1", 'the last frame stayed', inShell);
    const drawn = 'new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))';
    await inShell(drawn);
    await inPage(drawn);
  };
  /** The top left corner of the frame's shell in the tab, and of the page's frame in that. */
  const corner = "(f => { const r = f.getBoundingClientRect(); return [r.x, r.y]; })";
  const shellAt = () => page.evaluate(`${corner}([...document.querySelectorAll('iframe')].find(f => f.offsetWidth > 200))`);
  const pageAt = async () => {
    const [outer, inner] = [await shellAt(), await inShell(`${corner}(document.querySelector('#stage iframe'))`)];
    return [outer[0] + inner[0], outer[1] + inner[1]];
  };
  const click = async selector => {
    const at = await inPage(`(r => [r.x + r.width / 2, r.y + r.height / 2])(document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect())`);
    const frame = await pageAt();
    await page.click(at[0] + frame[0], at[1] + frame[1]);
  };
  /** The middle, in the tab, of `word` in the element `selector` finds. */
  const wordAt = async (selector, word) => {
    const at = await inPage(`(() => { const t = document.querySelector(${JSON.stringify(selector)}).firstChild, i = t.data.indexOf(${JSON.stringify(word)}); const g = document.createRange(); g.setStart(t, i); g.setEnd(t, i + ${word.length}); const r = g.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    const frame = await pageAt();
    return [at[0] + frame[0], at[1] + frame[1]];
  };
  /** The page has the keyboard, and what has the focus in it. */
  const focused = () => inPage("[document.hasFocus(), document.activeElement.id || document.activeElement.localName].join(' ')");
  const holds = async (expected, what) => {
    await until(`[document.hasFocus(), document.activeElement.id || document.activeElement.localName].join(' ') === '${expected}'`, what, inPage, 5000).catch(async () => {
      assert.equal(await focused(), expected, what);
    });
  };
  return { page, inPage, inShell, until, shows, shellAt, pageAt, click, wordAt, focused, holds };
}

describe('the keyboard and the focus between a page and the Shell', { skip: skip() }, () => {
  const ctx = {};
  let view;
  const tool = async args => {
    const out = await ctx.daemon.tools.call('Artifact', args, ctx.caller);
    assert.equal(out.error, undefined, JSON.stringify(out.error));
    return out;
  };
  let version = 0;
  /** The agent rewrites the page, and the person sees it. */
  const write = async (body, script, style) => {
    const ready = `v${++version}`;
    await tool({ action: 'publish', url: ctx.url, files: { 'index.html': html(ready, body, script, style) } });
    return ready;
  };
  const show = async (...parts) => view.shows(await write(...parts));
  const viewUrl = () => `${ctx.daemon.origin}/a/${ctx.id}`;
  const IS_PAGE = `(${IN_PAGE}) && !!document.body?.dataset.ready`;

  before(async () => {
    const tmp = tmpDir('page-input');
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
    ctx.caller = { harness: 'dsh', session: 'e2e-page-input', workspace };
    const made = await tool({ action: 'publish', type_url: 'open-artifacts://type/page', title: 'Input', open: 'never', capabilities: { camera: true } });
    ctx.url = made.url;
    ctx.id = ctx.daemon.store.require(made.url).id;
    await write('<p>First</p>');
    ctx.browser = await launch({ width: 1100, height: 760, args: ['--lang=en-US', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
    view = viewing(await ctx.browser.load(viewUrl(), { ready: IS_PAGE, ignore: IGNORE }));
    assert.deepEqual(view.page.problems, []);
  });

  after(async () => {
    await ctx.other?.close();
    await ctx.browser?.close();
    await ctx.daemon?.close();
    ctx.host?.close();
    removeTmp();
  });

  const COMMENT_BUTTON = `document.querySelector('header [aria-label="Comments"]')`;
  const commenting = on => view.page.waitFor(`${COMMENT_BUTTON}?.getAttribute('aria-pressed') === '${on}'`, 5000);
  // A case that failed half way leaves the next one no comment mode.
  beforeEach(async () => {
    if (!(await view.page.evaluate(`${COMMENT_BUTTON}?.getAttribute('aria-pressed') === 'true'`))) return;
    await view.page.evaluate(`(${COMMENT_BUTTON}.click(), true)`);
    await commenting(false);
  });

  /** Opens the title's menu in the Shell with the mouse, and closes it with Escape. */
  const useShellMenu = async () => {
    const button = `document.querySelector('header [aria-label="Artifact options"]')`;
    const [x, y] = await view.page.evaluate(`(r => [r.x + r.width / 2, r.y + r.height / 2])(${button}.getBoundingClientRect())`);
    await view.page.click(x, y);
    assert.ok(await view.page.waitFor("!!document.querySelector('[role=menu]')", 5000), 'the menu did not open');
    assert.equal(await view.focused(), 'false body', 'the page still has the focus');
    await view.page.press('Escape');
    assert.ok(await view.page.waitFor("!document.querySelector('[role=menu]')", 5000), 'the menu stayed');
  };
  /** What a host, or the Shell itself, does to give the page's frame the keyboard. */
  const focusFrame = () => view.page.evaluate("([...document.querySelectorAll('iframe')].find(f => f.offsetWidth > 200).focus(), true)");

  // The focus stopped at the frame's shell: the page looked as it did, and what the person typed went nowhere.
  it('a field has its focus and its caret again when the keyboard comes back from the Shell, every time', T, async () => {
    await show('<input id="name"><input id="amount" type="number"><button id="other">Other</button>');
    const value = id => view.inPage(`document.getElementById('${id}').value`);
    for (const [id, first, second] of [['name', 'ab', 'cd'], ['amount', '12', '34']]) {
      await view.click(`#${id}`);
      await view.page.type(first);
      for (const more of second) {
        await useShellMenu();
        await focusFrame();
        await view.holds(`true ${id}`, 'back from the menu');
        await view.page.type(more);
      }
      assert.equal(await value(id), first + second);
    }
  });

  it('a button of the page that opened a dialog in the Shell has the focus again when the dialog closes', T, async () => {
    await show('<input id="name"><button id="camera">Camera</button>', CAMERA);
    await view.click('#camera');
    assert.ok(await view.page.waitFor("!!document.querySelector('[role=dialog], [role=alertdialog]')", 10000), 'nothing asked for the camera');
    assert.equal(await view.focused(), 'false body');
    // A press on the question counts only once the person has had time to see it.
    await sleep(700);
    await view.page.press('Escape');
    await view.holds('true camera', 'the dialog closed');
  });

  it('a page a host lets take no focus by itself has the field it asked for once the host gives it the keyboard', T, async () => {
    await show('<input id="name">', "document.getElementById('name').focus()");
    ctx.host = http.createServer((_req, res) => {
      res.setHeader('content-type', 'text/html');
      res.end(`<!doctype html><input id="mine"><iframe id="art" allow="focus-without-user-activation 'none'" style="width:900px;height:600px" src="${viewUrl()}"></iframe>`);
    });
    const port = await freePort();
    await new Promise(done => ctx.host.listen(port, '127.0.0.1', done));
    const host = viewing(await ctx.browser.load(`http://127.0.0.1:${port}/`, { ready: IS_PAGE, ignore: [/./] }));
    // Closed whatever happens: the artifact's own tab, behind this one, draws nothing.
    try {
      await sleep(500);
      assert.equal(await host.focused(), 'false body', 'the browser let the page take the focus');
      await host.page.evaluate("(document.getElementById('art').focus(), true)");
      await host.holds('true name', 'the host gave its frame the focus');
      await host.page.type('Ada');
      assert.equal(await host.inPage("document.getElementById('name').value"), 'Ada');
    } finally {
      await host.page.close();
    }
  });

  it('Escape in the page ends comment mode, unless the page or something open in it uses the key', T, async () => {
    await show('<h1 id="title">Title</h1><input id="name"><dialog id="dialog"><button id="in-dialog">In it</button></dialog>',
      "window.uses=false;addEventListener('keydown',e=>{if(uses&&e.key==='Escape')e.preventDefault()})");
    const comments = async on => assert.ok(await commenting(on), `comment mode is not ${on ? 'on' : 'off'}`);
    await view.click('#title');
    await view.page.press('c', { alt: true });
    await comments(true);
    await view.inPage('(window.uses = true)');
    await view.page.press('Escape');
    await sleep(200);
    await comments(true);
    await view.inPage('(window.uses = false, true)');
    await view.page.press('Escape');
    await comments(false);

    // Outside comment mode too: the list of comments, with the keyboard in the page.
    const listed = "document.querySelector('#comments-ui').innerText.includes('All comments') || [...document.querySelectorAll('#comments-ui *')].some(el => el.shadowRoot?.textContent.includes('All comments'))";
    await clickOn(view.page, `document.querySelector('header [aria-label="More comment options"]')`, 'the comments menu');
    await clickOn(view.page, "[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.includes('Show all comments'))", 'Show all comments');
    await view.until(listed, 'the list did not open', view.inShell);
    await view.click('#title');
    await view.page.press('Escape');
    await view.until(`!(${listed})`, 'the list stayed open', view.inShell);
  });

  it('Alt+C works from the page on a Russian keyboard', T, async () => {
    await show('<h1 id="title">Title</h1>');
    await view.click('#title');
    const key = { key: '\u0441', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: 1 };
    for (const on of [true, false]) {
      await view.page.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key });
      await view.page.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
      assert.ok(await commenting(on), `comment mode is not ${on ? 'on' : 'off'}`);
      await sleep(100);
    }
  });

  it('Escape twice, then Tab, leaves a page that keeps Tab, and its scripts do not take the focus back', T, async () => {
    await show('<textarea id="code"></textarea><button id="next">Next</button>',
      "document.getElementById('code').addEventListener('keydown',e=>{if(e.key==='Tab'){e.preventDefault();e.target.value+='  '}if(e.key==='Escape')e.preventDefault()})");
    await view.inShell("(window.left = 0, addEventListener('message', e => { if (e.data?.__frame_embed_escape === true && document.activeElement?.localName === 'iframe') left++; }), true)");
    await view.click('#code');
    await view.page.press('Tab');
    await view.page.press('Escape');
    await view.page.press('Tab');
    await sleep(200);
    assert.deepEqual([await view.inPage("document.getElementById('code').value.length"), await view.inShell('left')], [4, 0], 'Tab indents');
    await view.page.press('Escape');
    await view.page.press('Escape');
    await view.page.press('Tab');
    await view.until('left === 1', 'the shell did not hear of it', view.inShell, 5000);
    // As a board does then.
    await view.page.evaluate("(document.querySelector('header [aria-label=\"Artifact options\"]').focus(), true)");
    await view.until('!document.hasFocus()', 'the page kept the focus');
    await view.inPage("(document.getElementById('next').focus(), true)");
    await sleep(200);
    assert.equal(await view.focused(), 'false body');
    await focusFrame();
    await view.until('document.hasFocus()', 'the page has no focus');
    await view.inPage("(document.getElementById('next').focus(), true)");
    await view.holds('true next', 'the person is back');
  });

  // The guard went by the frame's window, which stays when the frame loads another document.
  it('nor do the scripts of a frame in the page, whichever document it shows', T, async () => {
    await show('<textarea id="code"></textarea><iframe id="inner" srcdoc="<input id=one>"></iframe>',
      "document.getElementById('code').addEventListener('keydown',e=>{if(e.key==='Tab')e.preventDefault()})");
    const inner = "document.getElementById('inner').contentDocument";
    for (const [id, next] of [['one', 'two'], ['two', null]]) {
      await view.until(`!!${inner}?.getElementById('${id}') && ${inner}.readyState === 'complete'`, `the frame does not show ${id}`);
      await view.click('#code');
      for (const key of ['Escape', 'Escape', 'Tab']) await view.page.press(key);
      await sleep(100);
      await view.page.evaluate("(document.querySelector('header [aria-label=\"Artifact options\"]').focus(), true)");
      await view.until('!document.hasFocus()', 'the page kept the focus');
      await view.inPage(`(${inner}.getElementById('${id}').focus(), true)`);
      await sleep(200);
      assert.equal(await view.inPage('document.hasFocus()'), false, `a script focused ${id}`);
      if (next) await view.inPage(`(document.getElementById('inner').srcdoc = '<input id=${next}>', true)`);
    }
  });

  it('Cmd+P or Ctrl+P prints the page, from the page and from the bar, and is the page’s where it uses it', T, async () => {
    await show('<h1 id="title">Title</h1>', "window.uses=false;window.kept=0;addEventListener('keydown',e=>{if(uses&&e.key==='p'){e.preventDefault();kept++}})");
    await view.inShell('(window.printed = 0, window.print = () => { printed++; setTimeout(() => dispatchEvent(new Event("afterprint")), 0); }, true)');
    await view.click('#title');
    await view.page.press('p', COMMAND);
    await view.until('printed === 1', 'the page did not print', view.inShell);
    await view.until("!document.querySelector('#stage iframe[data-printing]')", 'the page is still laid out for paper', view.inShell);

    await view.inPage('(window.uses = true)');
    await view.click('#title');
    await view.page.press('p', COMMAND);
    await view.until('kept === 1', 'the page did not get its key');
    await sleep(500);
    assert.equal(await view.inShell('printed'), 1, 'printed over the page’s own use of the key');

    await view.page.evaluate("(document.querySelector('header [aria-label=\"Artifact options\"]').focus(), true)");
    await view.page.press('p', COMMAND);
    await view.until('printed === 2', 'the Shell did not print the page', view.inShell);
  });

  const OFFER = "document.querySelector('.frame-comments-offer[data-placed]')";
  it('text the person selects offers a comment on those words', T, async () => {
    await show('<h1 id="title">Spring sale</h1><p id="text">Every order ships free until Sunday.</p><p id="off" data-uncommentable>Nothing to say here.</p><input id="name" value="Words of a field">');
    await view.page.clickTimes(...await view.wordAt('#text', 'ships'), 2);
    await view.until(`!!${OFFER}`, 'no offer', view.inShell);
    const box = await view.inShell(`(r => [r.x, r.y, r.width, r.height])(${OFFER}.getBoundingClientRect())`);
    const word = await view.wordAt('#text', 'ships');
    const shell = await view.shellAt();
    assert.ok(Math.abs(box[0] + box[2] / 2 + shell[0] - word[0]) <= 2, 'over the middle of the word');
    assert.ok(box[1] + box[3] + shell[1] < word[1], 'above it');

    // Elsewhere there is none: a press takes it away, and no comment goes on a field or on what takes none.
    for (const [selector, text] of [['#off', 'say'], ['#title', null]]) {
      if (text) await view.page.clickTimes(...await view.wordAt(selector, text), 2);
      else await view.click(selector);
      await view.until(`!${OFFER}`, 'the offer stayed', view.inShell);
      await sleep(500);
      assert.equal(await view.inShell(`!!${OFFER}`), false, selector);
    }

    await view.page.clickTimes(...await view.wordAt('#text', 'ships'), 2);
    await view.until(`!!${OFFER}`, 'no offer the second time', view.inShell);
    const again = await view.inShell(`(r => [r.x + r.width / 2, r.y + r.height / 2])(${OFFER}.getBoundingClientRect())`);
    await view.page.click(again[0] + shell[0], again[1] + shell[1]);
    await view.until("document.activeElement?.shadowRoot?.activeElement?.matches('textarea, [contenteditable]') || document.activeElement?.matches('textarea, [contenteditable]')", 'no comment to write', view.inShell);
    assert.equal(await view.inShell(`!!${OFFER}`), false);
    await view.page.type('Until when?');
    await view.page.press('Enter');
    let thread;
    for (let i = 0; i < 50 && !thread; i++) {
      const read = await ctx.daemon.tools.call('ArtifactComments', { action: 'read', url: ctx.url }, ctx.caller);
      thread = JSON.stringify(read).includes('Until when?') ? read.threads.at(-1) : undefined;
      if (!thread) await sleep(100);
    }
    assert.ok(thread, 'the comment was not saved');
    assert.match(JSON.stringify(thread), /Selected text: ships/, 'the comment names the words');
    // Twice: the card, then comment mode.
    await view.page.press('Escape');
    await view.page.press('Escape');
  });

  it('text selected with the keyboard offers it too, and Escape on the offer gives the page the keyboard back', T, async () => {
    await show('<p id="text" tabindex="0">Every order ships free until Sunday.</p>');
    await view.click('#text');
    await view.page.press('a', { ...COMMAND, commands: ['selectAll'] });
    assert.equal(await view.inPage('getSelection().toString().trim()'), 'Every order ships free until Sunday.');
    await view.until(`!!${OFFER}`, 'no offer', view.inShell);
    await view.inShell(`(${OFFER}.querySelector('[data-comment-offer]').shadowRoot.querySelector('button').focus(), true)`);
    await sleep(500);
    assert.equal(await view.inShell(`!!${OFFER}`), true, 'gone from under the keyboard');
    await view.page.press('Escape');
    await view.until(`!${OFFER}`, 'the offer stayed', view.inShell);
    await view.holds('true text', 'the page has the keyboard again');
  });

  // The body the script made a tab stop counted as something to focus: with each change of the page it was one, then none.
  it('a page that scrolls with nothing to focus is one steady tab stop', T, async () => {
    await show('<div style="height:3000px">Long</div>');
    await view.until("document.body.getAttribute('tabindex') !== null", 'not a tab stop');
    const seen = await view.inPage("new Promise(done => { const seen = new Set(); let n = 0; const at = setInterval(() => { seen.add(document.body.getAttribute('tabindex')); if (++n % 5 === 0) document.body.append(document.createElement('p')); }, 20); setTimeout(() => { clearInterval(at); done([...seen]); }, 2000); })");
    assert.equal(seen.length, 1, `it was ${JSON.stringify(seen)} in turns`);
    await view.inPage("(document.body.append(Object.assign(document.createElement('button'), { textContent: 'Go' })), true)");
    await view.until("document.body.getAttribute('tabindex') === null", 'a tab stop beside the button');
  });

  describe('as other browsers', () => {
    /** The artifact in a tab whose pages take the browser for the one `userAgent` names. */
    const as = async (userAgent, { vendor, args = [] } = {}) => {
      await ctx.other?.close();
      ctx.other = await launch({ width: 1100, height: 760, args });
      const page = await ctx.other.load(viewUrl(), { ready: IS_PAGE, ignore: IGNORE });
      // Each frame has its own, for the next document it loads.
      const userAgentMetadata = { brands: [], platform: '', platformVersion: '', architecture: '', model: '', mobile: false };
      await page.cdpFrames('Emulation.setUserAgentOverride', { userAgent, userAgentMetadata });
      if (vendor) {
        // A frame takes a script for its next document only with this on.
        await page.cdpFrames('Page.enable');
        await page.cdpFrames('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(Navigator.prototype, 'vendor', { get: () => ${JSON.stringify(vendor)} })` });
      }
      const other = viewing(page);
      await other.inPage('(setTimeout(() => location.reload(), 0), true)');
      await other.until(`${IS_PAGE} && navigator.userAgent === ${JSON.stringify(userAgent)}`, 'the page did not load as the other browser');
      await other.shows(`v${version}`);
      return other;
    };

    it('Safari: a box that scrolls is a tab stop while nothing in it can have the focus', T, async () => {
      await show('<div id="box" style="height:100px;overflow:auto"><p style="height:600px">Long</p></div><div id="plain">Short</div>');
      const safari = await as('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15', { vendor: 'Apple Computer, Inc.' });
      const stops = "[...document.querySelectorAll('div')].filter(el => el.getAttribute('tabindex') === '0').map(el => el.id).join()";
      await safari.until(`${stops} === 'box'`, 'the box is no tab stop');
      await safari.inPage("(document.querySelector('#box p').innerHTML = '<a href=\"#x\">A link</a>', true)");
      await safari.until(`${stops} === ''`, 'still a tab stop beside the link');
    });

    it('an Android app: the comma of a number pad types the point where numbers have a comma', T, async () => {
      await show('<input id="price" type="number" step="any" inputmode="decimal"><input id="count" type="number" step="1">');
      const app = await as('Mozilla/5.0 (Linux; Android 16; Pixel 11 Build/AB1; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36', { args: ['--lang=en-US', '--accept-lang=de-DE,de'] });
      // A frame that shares a process with another has the zone already.
      await app.page.cdpFrames('Emulation.setTimezoneOverride', { timezoneId: 'Europe/Berlin' }).catch(() => {});
      assert.deepEqual(await app.inPage('[navigator.language, Intl.DateTimeFormat().resolvedOptions().timeZone, new Intl.NumberFormat().format(1.5)]'), ['de-DE', 'Europe/Berlin', '1.5']);
      for (const [id, value] of [['price', '1.5'], ['count', '15']]) {
        await app.click(`#${id}`);
        await app.page.type('1,5');
        assert.equal(await app.inPage(`document.getElementById('${id}').value`), value, id);
      }
    });
  });
});
