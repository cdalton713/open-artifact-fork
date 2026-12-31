// End-to-end test of going to a place in a page, of its links and forms, and of what it plays, in Chrome: a real daemon
// (in this process, from source, in a temporary home) with `page` artifacts, shown by a page of an app on another origin
// through harness-kit's embed module.
//
// - The app asks for a place that is out of sight (a closed <details>, an unselected tab, a view behind the page's own
//   buttons) or names a part of the page in words: the page's own controls are pressed, and the place is on screen.
// - Links and forms that lead nowhere are told, and the reader stays on the page.
// - The app puts the view away: sound, video and Web Audio stop, and go on when it is shown again.
//
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { buildSync } from 'esbuild';
import { findChrome, launch } from './lib/browser.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 90000 };
const J = JSON.stringify;
/** In a page's own frame. */
const IN_PAGE = "location.hostname.endsWith('.frame.localhost')";
const sleep = ms => new Promise(done => setTimeout(done, ms));

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  return fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'shell', 'index.html')) ? false : 'the Shell is not built (npm run build)';
}

const html = (title, body, script = '') =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>body{margin:0;font:16px/1.5 system-ui}[hidden]{display:none}.tall{height:1400px}</style></head><body>${body}<script>${script}</script></body></html>`;

/** A shop's page: two views behind buttons, a header that stays, tabs, folded notes. */
const SHOP = html('Bakery', `
<header style="position:sticky;top:0;height:60px;background:#fff"><nav><button data-view="today" class="active">Today</button><button data-view="queue">Open orders <span>12</span></button></nav></header>
<main>
<section id="today"><h1>Today</h1><div class="tall"></div>
  <div role="tablist"><button role="tab" id="t-bread" aria-controls="bread" aria-selected="true">Bread</button><button role="tab" id="t-cake" aria-controls="cake" aria-selected="false">Cake</button></div>
  <div role="tabpanel" id="bread" aria-labelledby="t-bread"><p>Rye</p></div>
  <div role="tabpanel" id="cake" aria-labelledby="t-cake" hidden><p>Carrot</p><details id="allergens"><summary id="allergens-title">Allergens</summary><p id="nuts">Walnuts</p></details></div>
  <p><a id="to-nuts" href="#nuts">What has nuts?</a></p>
  <div class="tall"></div><h2>Delivery times for the weekend</h2><p>From nine</p><h2>Delivery times for the weekend of the fair</h2><div class="tall"></div></section>
<section id="queue" hidden><h2>Waiting now</h2><div class="tall"></div><p id="order-7">Order 7</p><div class="tall"></div></section>
</main>`, `
window.presses = [];
for (const b of document.querySelectorAll('nav button')) b.onclick = () => {
  presses.push(b.dataset.view);
  for (const other of document.querySelectorAll('nav button')) other.classList.toggle('active', other === b);
  for (const view of document.querySelectorAll('main > section')) view.hidden = view.id !== b.dataset.view;
};
// These tabs switch as the button goes down.
for (const t of document.querySelectorAll('[role=tab]')) t.onmousedown = () => {
  presses.push(t.id);
  for (const other of document.querySelectorAll('[role=tab]')) {
    other.setAttribute('aria-selected', String(other === t));
    document.getElementById(other.getAttribute('aria-controls')).hidden = other !== t;
  }
};`);

/** A page that draws its view from the fragment by itself: words in it are its own. */
const ROUTER = html('Handbook', '<div id="view"></div>', `
const draw = () => { view.innerHTML = '<h1>Page ' + (location.hash.slice(1) || 'start') + '</h1><div class="tall"></div><h2>Holidays and leave</h2><div class="tall"></div>'; };
const view = document.getElementById('view'); addEventListener('hashchange', draw); draw();`);

const LINKS = html('Links', `
<p><a id="mail" href="mailto:shop@example.test">Write to us</a> <a id="copy" href="mailto:copied@example.test">Copy the address</a></p>
<p><a id="gone" href="gone.html">A page that is not there</a> <a id="there" href="there.html">A page that is</a> <a id="own" href="own.html">A view of the page</a></p>
<form id="post" method="post" action="/order"><button id="send">Order</button></form>
<form id="find" action="nowhere.html"><input name="q" value="rye"><button id="search">Search</button></form>
<form id="find-there" action="there.html"><input name="q" value="rye"><button id="search-there">Search there</button></form>
<p><button id="window">Open the price list</button></p>`, `
document.getElementById('copy').onclick = ev => { ev.preventDefault(); window.copied = true; };
document.getElementById('window').onclick = () => { window.asked = window.open('https://prices.example.test/list') ? 'open' : 'refused'; };
navigation.addEventListener('navigate', ev => { if (/own\\.html$/.test(ev.destination.url)) ev.intercept({ handler: async () => { window.routed = true; } }); });`);

/** One second or a minute of a quiet tone. */
function wav(seconds) {
  const rate = 8000;
  const data = Buffer.alloc(seconds * rate, 128);
  for (let i = 0; i < data.length; i++) data[i] = 128 + Math.round(20 * Math.sin(i / 3));
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate, 28);
  head.writeUInt16LE(1, 32);
  head.writeUInt16LE(8, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

const PLAYER = html('Radio', '<audio id="song" src="song.wav" loop></audio><audio id="self" src="song.wav" loop autoplay></audio><audio id="late" src="song.wav"></audio><audio id="stopped" src="song.wav"></audio><div id="host"></div><iframe id="inner" srcdoc="<audio id=in src=song.wav loop></audio>"></iframe>', `
const byId = id => document.getElementById(id);
const shadow = byId('host').attachShadow({ mode: 'open' }); shadow.innerHTML = '<audio src="song.wav" loop></audio>';
window.detached = new Audio('song.wav'); detached.loop = true;
window.chime = new Audio('chime.wav'); chime.preload = 'auto';
window.said = {};
const tell = (name, promise) => { said[name] = 'waits'; promise.then(() => (said[name] = 'played'), e => (said[name] = e.name + ': ' + e.message)); };
window.startAll = async () => {
  window.context = new AudioContext();
  const tone = context.createOscillator(); tone.connect(context.destination); tone.start();
  await Promise.all([byId('song').play(), shadow.firstChild.play(), detached.play(), byId('inner').contentDocument.getElementById('in').play(), context.resume()]);
};
window.askWhileAway = () => {
  tell('late', byId('late').play());
  tell('chime', chime.play());
  tell('stopped', byId('stopped').play()); byId('stopped').pause();
  navigator.wakeLock?.request('screen').catch(e => (said.lock = e.name));
};
window.state = () => ({
  song: !byId('song').paused, self: !byId('self').paused, shadow: !shadow.firstChild.paused, detached: !detached.paused,
  inner: !byId('inner').contentDocument.getElementById('in').paused, late: !byId('late').paused, chime: !chime.paused, stopped: !byId('stopped').paused, context: window.context?.state,
});`);

describe('going to a place in a page', { skip: skip() }, () => {
  const ctx = { pages: {} };
  /** What an expression gives in the page's own frame. */
  const inPage = async (app, expression) => (await app.evaluateAll(`${IN_PAGE} ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined);
  const until = async (read, expected, what, ms = 8000) => {
    const end = Date.now() + ms;
    let last;
    do {
      last = await read();
      if (J(last) === J(expected)) return;
      await sleep(80);
    } while (Date.now() < end);
    assert.deepEqual(last, expected, what);
  };
  const open = async (name, { hash = '', away = '', panel = 'block', ignore = [] } = {}) => {
    const app = await ctx.browser.load(`http://127.0.0.1:${ctx.app.address().port}/?${new URLSearchParams({ id: ctx.pages[name], hash, away, panel })}`, {
      ready: 'window.ready === true',
      ignore: [/favicon\.ico/, ...ignore],
    });
    assert.ok(await app.waitFor(`${IN_PAGE} && document.readyState === 'complete' && !!window.openArtifacts`, 15000), 'the page never came');
    // Where the shell takes a link to: kept here instead of opening another app or a site.
    await app.evaluateAll(`void (HTMLAnchorElement.prototype.click = function () { (window.__opened ??= []).push(this.href); })`);
    return app;
  };
  /** What the shell opened for the page, and the last thing it told the person. */
  const opened = async app => (await app.evaluateAll('window.__opened').catch(() => [])).flat().filter(Boolean);
  const told = async app => (await app.evaluateAll(`document.body?.innerText.match(/This (link|form|file) can’t be [a-z ]+here\\./)?.[0]`).catch(() => [])).find(Boolean) ?? null;
  /** Clicks an element of the page with the real mouse. */
  const click = async (app, id) => {
    await inPage(app, `document.getElementById(${J(id)}).scrollIntoView({ block: 'center' })`);
    const boxes = (await app.evaluateAll(`(() => {
      const el = ${IN_PAGE} ? document.getElementById(${J(id)}) : [...document.querySelectorAll('iframe')].find(f => f.getClientRects().length);
      const r = el?.getBoundingClientRect();
      return r && (${IN_PAGE} ? [r.x + r.width / 2, r.y + r.height / 2] : [r.x, r.y]);
    })()`)).filter(Boolean);
    await app.click(boxes.reduce((sum, [x]) => sum + x, 0), boxes.reduce((sum, [, y]) => sum + y, 0));
  };
  /** How far under the page's own header an element's top is, or null while it is not shown. */
  const under = (app, id) => inPage(app, `(() => { const el = document.getElementById(${J(id)}); if (!el.checkVisibility()) return 'hidden'; const y = Math.round(el.getBoundingClientRect().top); return y >= 55 && y <= 90 ? 'at the top' : y; })()`);

  before(async () => {
    const tmp = tmpDir('page-parts');
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION']) delete process.env[name];
    Object.assign(process.env, {
      OPEN_ARTIFACTS_HOME: path.join(tmp, 'home'),
      OPEN_ARTIFACTS_USER_TYPES: path.join(tmp, 'types'),
      OPEN_ARTIFACTS_INSTALLED_TYPES: path.join(tmp, 'installed-types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'),
    });
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({ port: 0, idleMs: 0, quiet: true, browse: null, harnessCli: async () => [] });
    const files = {
      shop: { 'index.html': SHOP },
      router: { 'index.html': ROUTER },
      links: { 'index.html': LINKS, 'there.html': html('There', '<h1 id="arrived">There it is</h1>') },
      player: { 'index.html': PLAYER, 'song.wav': wav(60), 'chime.wav': wav(1) },
    };
    for (const [name, all] of Object.entries(files)) {
      const root = path.join(tmp, name);
      fs.mkdirSync(root);
      for (const [file, text] of Object.entries(all)) fs.writeFileSync(path.join(root, file), text);
      ctx.pages[name] = ctx.daemon.store.create({ root, type: 'page', title: name }).id;
    }
    // The same page made with somebody else's template, whose frame may open no window.
    const theirs = path.join(tmp, 'installed-types', 'their-links');
    fs.mkdirSync(path.join(theirs, 'starter'), { recursive: true });
    fs.writeFileSync(path.join(theirs, 'artifact-type.json'), J({ slug: 'their-links', uid: randomUUID(), name: 'their-links', title: 'Links', description: 'A template of the test.', version: '1.0.0', base: 'page' }));
    fs.writeFileSync(path.join(theirs, 'starter', 'index.html'), LINKS);
    const made = await ctx.daemon.tools.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/their-links', title: 'Their links', open: 'never' }, { harness: 'dsh', session: 'e2e-page-parts', workspace: tmp });
    assert.equal(made.error, undefined, J(made.error));
    ctx.pages.theirs = ctx.daemon.store.require(made.url).id;
    const kit = buildSync({ stdin: { contents: "export * from '@openartifactsai/harness-kit/embed';", resolveDir: repoRoot, loader: 'js' }, bundle: true, format: 'iife', globalName: 'kit', write: false }).outputFiles[0].text;
    ctx.app = http.createServer((_req, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html><title>app</title><body style="margin:0"><iframe id="f" style="display:block;width:100vw;height:100vh;border:0"></iframe><script>${kit}</script><script>
      const asked = new URLSearchParams(location.search);
      document.getElementById('f').style.display = asked.get('panel');
      window.places = [];
      window.view = kit.embedArtifact(document.getElementById('f'), {
        url: ${J(ctx.daemon.origin)} + '/a/' + asked.get('id'), toolbar: true, shown: !asked.get('away'),
        onPlace: place => places.push(place.hash), onReady: () => { window.ready = true; },
      });
      if (asked.get('hash')) view.goto(asked.get('hash'));
    </script>`));
    await new Promise(done => ctx.app.listen(0, '127.0.0.1', done));
    ctx.browser = await launch({ width: 1000, height: 700, args: ['--autoplay-policy=no-user-gesture-required'] });
  });

  after(async () => {
    await ctx.browser?.close();
    ctx.app?.close();
    await ctx.daemon?.close();
    removeTmp();
  });

  it('opens the tab and the folded note around the place, from the app, from a link of the page and at the first load', T, async () => {
    const app = await open('shop');
    await app.evaluate("view.goto('#nuts')");
    await until(() => under(app, 'nuts'), 'at the top', 'the place in a closed note of an unselected tab');
    assert.deepEqual(await inPage(app, 'presses'), ['t-cake']);
    // A view behind the page's own buttons, then back: only what is hidden is pressed for.
    await app.evaluate("view.goto('#order-7')");
    await until(() => under(app, 'order-7'), 'at the top', 'the place in the other view');
    assert.deepEqual(await inPage(app, 'presses'), ['t-cake', 'queue']);
    await app.evaluate("view.goto('#allergens-title')");
    await until(() => under(app, 'allergens-title'), 'at the top', 'the note’s own title, in the first view');
    assert.deepEqual(await inPage(app, 'presses'), ['t-cake', 'queue', 'today'], 'the tab was on already');
    assert.deepEqual(app.problems, []);
    await app.close();

    const reader = await open('shop');
    await click(reader, 'to-nuts');
    await until(() => under(reader, 'nuts'), 'at the top', 'the page’s own link to it');
    await reader.close();

    const early = await open('shop', { hash: '#nuts' });
    await until(() => under(early, 'nuts'), 'at the top', 'asked for while the page loads');
    await early.close();

    // In a panel that is not displayed yet nothing of the page is laid out: it waits instead of pressing for all of it.
    const folded = await open('shop', { hash: '#nuts', panel: 'none' });
    await sleep(900);
    assert.deepEqual(await inPage(folded, 'presses'), []);
    await folded.evaluate(`document.getElementById('f').style.display = 'block'`);
    await until(() => under(folded, 'nuts'), 'at the top', 'once the panel is displayed');
    assert.deepEqual(await inPage(folded, 'presses'), ['t-cake']);
    await folded.close();
  });

  it('finds a part of the page by its words', T, async () => {
    const app = await open('shop');
    /** The words of the first heading that shows, below the page's own header. */
    const heading = () => inPage(app, `[...document.querySelectorAll('h2')].find(h => h.checkVisibility() && Math.round(h.getBoundingClientRect().top) >= 60 && h.getBoundingClientRect().bottom <= innerHeight)?.textContent ?? null`);
    await app.evaluate("view.goto('#delivery-weekend')");
    await until(heading, 'Delivery times for the weekend', 'the shortest heading that has the words');
    await app.evaluate("view.goto('#open-orders')");
    await until(heading, 'Waiting now', 'the view that the page’s own button of that name shows');
    assert.deepEqual(await inPage(app, 'presses'), ['queue']);
    await app.evaluate("view.goto('#cake')");
    await until(() => inPage(app, `document.getElementById('cake').checkVisibility()`), true, 'an id comes first');
    assert.deepEqual(await inPage(app, 'presses'), ['queue', 'today', 't-cake']);
    const at = await inPage(app, 'scrollY');
    await app.evaluate("view.goto('#no-such-thing')");
    await sleep(900);
    assert.equal(await inPage(app, 'scrollY'), at, 'a name nothing has leaves the reader where they are');
    await app.close();
  });

  it('leaves a page that draws its view from the fragment to do so', T, async () => {
    const app = await open('router');
    await app.evaluate("view.goto('#leave')");
    await until(() => inPage(app, `document.querySelector('h1').textContent`), 'Page leave', 'the page’s router');
    await sleep(900);
    assert.equal(await inPage(app, 'scrollY'), 0, 'its view shows from the start, not at the heading with that word');
    // It changes its address by itself: the app hears where it is.
    await inPage(app, `void navigation.navigate('#own', { history: 'replace' })`);
    await until(() => app.evaluate('places.at(-1)'), '#own', 'the place it is at');
    await app.close();
  });

  it('presses nothing for a place while the person is commenting', T, async () => {
    const app = await open('shop');
    await inPage(app, `void dispatchEvent(new MessageEvent('message', { data: { __open_artifacts_comments: true, op: 'mode', on: true }, source: parent, origin: window.__OPEN_ARTIFACTS_FRAME.shellOrigin }))`);
    await app.evaluate("view.goto('#nuts')");
    await sleep(900);
    assert.deepEqual(await inPage(app, 'presses'), []);
    await app.close();
  });

  it('opens an address in its app, unless the page did something else with the click', T, async () => {
    const app = await open('links');
    await click(app, 'copy');
    await until(() => inPage(app, 'window.copied'), true, 'the page’s own click');
    await click(app, 'mail');
    await until(() => opened(app), ['mailto:shop@example.test'], 'only the link the page left alone');
    // An Enter still held down from the shell does not press what has the focus here.
    assert.equal(await inPage(app, `(() => { const link = document.getElementById('mail'); link.focus(); dispatchEvent(new Event('blur')); const held = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true }); link.dispatchEvent(held); return held.defaultPrevented; })()`), true);
    assert.equal(await inPage(app, `(() => { const link = document.getElementById('mail'); const press = repeat => { const ev = new KeyboardEvent('keydown', { key: 'Enter', repeat, bubbles: true, cancelable: true }); link.dispatchEvent(ev); return ev.defaultPrevented; }; return press(false) || press(true); })()`), false);
    await app.close();
  });

  it('says that a page or a form leads nowhere, and stays', T, async () => {
    for (const [id, words] of [['gone', 'This link can’t be opened here.'], ['send', 'This form can’t be sent from here.'], ['search', 'This form can’t be sent from here.']]) {
      const app = await open('links', { ignore: [/404|gone\.html|nowhere\.html/] });
      await click(app, id);
      await until(() => told(app), words, id);
      assert.equal(await inPage(app, '!!document.getElementById("gone")'), true, `${id}: the reader is still on the page`);
      await app.close();
    }
    for (const id of ['there', 'search-there']) {
      const app = await open('links');
      await click(app, id);
      await until(() => inPage(app, `document.getElementById('arrived')?.textContent`), 'There it is', id);
      assert.equal(await told(app), null);
      await app.close();
    }
  });

  it('leaves a page of its own router alone, and says that a window cannot open where the page may open none', T, async () => {
    const app = await open('links');
    await click(app, 'own');
    await until(() => inPage(app, 'window.routed'), true, 'the page’s router took the link');
    await sleep(600);
    assert.equal(await told(app), null);
    await click(app, 'window');
    await until(() => inPage(app, 'window.asked'), 'open', 'its own window');
    await sleep(300);
    assert.deepEqual(await opened(app), [], 'and the shell opens no second one');
    await app.close();
    const theirs = await open('theirs', { ignore: [/Blocked opening/] });
    await click(theirs, 'window');
    await until(() => told(theirs), 'This link can’t be opened here.', 'a window of a template somebody else wrote');
    assert.equal(await inPage(theirs, 'window.asked'), 'refused');
    assert.deepEqual(await opened(theirs), []);
    await theirs.close();
  });

  it('stops what plays while the app has put the view away, and goes on after', T, async () => {
    const app = await open('player');
    const state = () => inPage(app, 'state()');
    const all = { song: true, self: true, shadow: true, detached: true, inner: true, late: false, chime: false, stopped: false, context: 'running' };
    await inPage(app, 'startAll().then(() => undefined)');
    await until(state, all, 'everything plays');
    await app.evaluate('view.setShown(false)');
    const none = { song: false, self: false, shadow: false, detached: false, inner: false, late: false, chime: false, stopped: false, context: 'suspended' };
    await until(state, none, 'nothing plays while it is away');
    await inPage(app, 'askWhileAway()');
    await sleep(1300);
    assert.deepEqual(await state(), none, 'nor what the page starts then');
    const said = await inPage(app, 'said');
    assert.equal(said.late, 'waits');
    assert.match(said.stopped, /^AbortError: The play\(\) request was interrupted by a call to pause\(\)/);
    if ('lock' in said) assert.equal(said.lock, 'NotAllowedError');
    await app.evaluate('view.setShown(true)');
    await until(state, { ...all, late: true }, 'all of it goes on, and what waited starts, but for a chime of a moment ago');
    assert.equal(await inPage(app, 'said.late'), 'played');
    assert.match(await inPage(app, 'said.chime'), /^AbortError: play\(\) was not carried out because the artifact was hidden/);
    assert.deepEqual(app.problems, []);
    await app.close();

    const away = await open('player', { away: '1' });
    await sleep(1300);
    const self = () => inPage(away, 'state().self');
    assert.equal(await self(), false, 'a page that loads in a closed panel starts nothing by itself');
    await away.evaluate('view.setShown(true)');
    await until(self, true, 'until it is shown');
    await away.close();
  });
});
