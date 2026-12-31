// A page shown as a live card on a board: what it has no use for goes to the board. In a show the keys turn the slides,
// on a canvas the wheel pans it and a drag moves the card, and Escape gives the keyboard back everywhere. What the page
// uses itself stays with it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { clickOn } from './lib/host-page.mjs';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, skipFor, tmpDir, typePath } from './lib/target.mjs';

const T = { timeout: 90000 };
const BOARD_MCP = path.join(import.meta.dirname, 'fixtures/page-embed-keys/board-mcp.mjs');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const CARD_PAGE = `<!doctype html><html><head><title>Notes</title><style>
  html, body { margin: 0; height: 100%; overflow: hidden; background: #fff }
  #list { position: absolute; left: 0; top: 0; width: 50%; height: 60%; overflow: auto }
  #list > div { height: 900px; background: linear-gradient(#eee, #999) }
  #free { position: absolute; left: 50%; top: 0; width: 50%; height: 60% }
  #field { position: absolute; left: 0; top: 70%; width: 40% }
</style></head><body><div id="list" tabindex="0"><div></div></div><div id="free"></div><input id="field" value="ab"></body></html>`;
/** In the page of a card. */
const inCard = expression => `(document.querySelector('#free') && document.querySelector('#list') ? (() => (${expression}))() : undefined)`;

describe('a live card and its board', { skip: skipFor('slides') || skipFor('whiteboard') || skipFor('design') || (browserOff || !findChrome() ? 'no browser' : false) }, () => {
  let daemon, browser, state, api, previous, note;

  before(async () => {
    const overrides = {
      OPEN_ARTIFACTS_HOME: tmpDir('embed-keys-daemon'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('embed-keys-state'),
      OPEN_ARTIFACTS_USER_TYPES: tmpDir('embed-keys-types'),
      OPEN_ARTIFACTS_BROWSER: 'none',
    };
    fs.writeFileSync(path.join(overrides.OPEN_ARTIFACTS_HOME, 'connectors.json'), JSON.stringify({ mcpServers: { board: { command: process.execPath, args: [BOARD_MCP] } } }));
    previous = Object.fromEntries(Object.keys(overrides).map(key => [key, process.env[key]]));
    Object.assign(process.env, overrides);
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    const client = await import('../packages/daemon/src/client.ts');
    api = client.api;
    daemon = await startDaemon({ port: 0, idleMs: 0, quiet: true, builtinTypesDir: path.dirname(typePath('slides')) });
    state = await client.readDaemon();
    note = await make('page', 'Notes', { 'index.html': CARD_PAGE });
    browser = await launch();
  });
  after(async () => {
    await browser?.close();
    await daemon?.close();
    for (const [key, value] of Object.entries(previous ?? {})) value === undefined ? delete process.env[key] : (process.env[key] = value);
    removeTmp();
  });

  /** An artifact with these files: its address on this computer, its id and its folder. */
  async function make(type, title, files, capabilities) {
    const made = await api(state, 'tools.call', {
      name: 'Artifact', arguments: { action: 'publish', type_url: `open-artifacts://type/${type}`, title, ...(capabilities && { capabilities }) },
      caller: { harness: 'e2e', session: 'card-input', workspace: tmpDir('embed-keys-workspace') },
    });
    assert.equal(made.error, undefined, JSON.stringify(made.error));
    const id = made.url.split('/').at(-1);
    const { root } = daemon.store.require(id);
    for (const [name, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      fs.writeFileSync(path.join(root, name), typeof body === 'string' ? body : JSON.stringify(body));
    }
    return { id, root, href: `open-artifacts://artifact/${id}`, url: `${state.url}/a/${id}` };
  }

  /** A doc longer than its card. */
  async function makeDoc() {
    const doc = await make('docs', 'Long text', {});
    const { birth } = await import('../packages/type-server/src/docs/calls.ts');
    const { docDirOf } = await import('../packages/type-server/src/docs/store.ts');
    const markdown = ['# Long text', ...Array.from({ length: 60 }, (_, line) => `Paragraph ${line + 1} of a text that is longer than the card.`)].join('\n\n');
    assert.equal(birth(docDirOf(doc.root), { name: 'Long text', doc: { markdown } }, { id: 'owner', name: 'Owner' }).status, 200);
    return doc;
  }
  /** A deck of these slides, by id. */
  const makeDeck = (title, slides) => make('slides', title, {
    'project/deck.json': { v: 5, lists: 'css', title, order: Object.keys(slides), cover: Object.keys(slides)[0], sections: {}, faces: {}, designSystems: [], createdOnFiles: { v: 1, at: '2026-01-01T00:00:00Z' } },
    ...Object.fromEntries(Object.entries(slides).map(([id, body]) => [`project/slides/${id}.html`, `<section id="${id}">${body}</section>`])),
  });

  /** What the one frame that has an answer answers. */
  const read = async (page, expression) => (await page.evaluateAll(`(() => { try { return ${expression}; } catch { return undefined; } })()`)).find(value => value !== null && value !== undefined);
  const hit = async (page, expression, what) => assert.ok(await page.waitFor(expression, 10000), what);
  /** Where a point of the card's page is in the window: shares of the frame `frame`, below the Shell's bar. */
  async function pointIn(page, frame, x, y) {
    const [left, top, width, height] = await read(page, `(r => r && [r.left, r.top, r.width, r.height])(${frame}?.getBoundingClientRect())`);
    const [outerLeft, outerTop] = await page.evaluate(`(r => r ? [r.left, r.top] : [0, 0])(document.querySelector('iframe[name="open-artifacts-shell"]')?.getBoundingClientRect())`);
    return [outerLeft + left + width * x, outerTop + top + height * y];
  }
  const wheel = (page, [x, y], deltaX, deltaY, modifiers = 0) => page.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX, deltaY, modifiers });
  async function drag(page, [x, y], dx, dy) {
    await page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await page.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    for (let step = 1; step <= 6; step++) {
      await page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + dx * step / 6, y: y + dy * step / 6, button: 'left', buttons: 1 });
      await pause(20);
    }
    await page.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x + dx, y: y + dy, button: 'left', buttons: 0, clickCount: 1 });
  }

  it('in a show, turns the slides with the keys the page in a card has no use for', T, async t => {
    const doc = await makeDoc();
    const live = `<div data-artifact="${doc.href}" data-live="read" style="position:absolute;left:160px;top:140px;width:1600px;height:800px"><p>Long text</p></div>`;
    const words = id => `<p style="position:absolute;left:100px;top:100px;width:600px">${id}</p>`;
    const deck = await makeDeck('Show', { one: words('one'), two: live, three: words('three') });
    const page = await browser.load(`${deck.url}#slide-~two`, { ready: `!!document.querySelector('[data-open-artifacts-stage] iframe')` });
    t.after(() => page.close());
    const button = `[...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent).trim() === 'Ways to present')`;
    await page.click(...await pointIn(page, button, 0.5, 0.5));
    const here = `[...document.querySelectorAll('[role="menuitem"]')].find(el => el.textContent.startsWith('This window'))`;
    await hit(page, `!!${here}`, 'the Present menu did not open');
    await page.click(...await pointIn(page, here, 0.5, 0.5));
    const on = id => `!!document.querySelector('[role="dialog"][aria-label="Presentation"] [data-open-artifacts-mode="present"][data-open-artifacts-slide="${id}"]')`;
    const frame = `document.querySelector('[role="dialog"][aria-label="Presentation"] iframe')`;
    const inDoc = expression => `(location.hostname.startsWith('docs.type.') ? (${expression}) : undefined)`;
    const into = async () => {
      await hit(page, `${on('two')} && !!${frame}`, 'the show is not on the card');
      await hit(page, inDoc(`document.body.innerText.includes('Paragraph 3 ')`), 'the doc did not open');
      await pause(800);
      await page.click(...await pointIn(page, frame, 0.95, 0.5));
      await hit(page, inDoc('document.hasFocus()'), 'the press did not go into the doc');
    };
    const scrolled = inDoc(`!document.hasFocus() ? undefined : [document.scrollingElement, ...document.querySelectorAll('*')].reduce((most, el) => Math.max(most, el.scrollTop), 0)`);

    /** The card goes with its slide, and Chrome never says what became of a key pressed in a frame that is gone. */
    const turnAway = key => void page.press(key).catch(error => assert.match(error.message, /dispatchKeyEvent/));
    await into();
    turnAway('ArrowRight');
    await hit(page, on('three'), 'the arrow did not turn the show');
    await page.press('ArrowLeft');
    await into();
    turnAway('PageUp');
    await hit(page, on('one'), 'Page Up at the top of the doc did not turn the show back');
    await page.press('ArrowRight');

    // The doc scrolls first: the show stays where it is.
    await into();
    await page.press('PageDown');
    assert.ok(await until(async () => await read(page, scrolled) > 40, 5000), 'the doc did not scroll');
    assert.ok(await read(page, `${on('two')} || undefined`), 'a key of the doc turned the show');
    await page.press('Escape');
    await hit(page, `document.activeElement?.matches('[data-presenter-frame]')`, 'Escape did not come back out');
    assert.deepEqual(page.problems, []);
  });

  it('on a slide being edited, moves the card, zooms the stage and gives the keyboard back', T, async t => {
    const numbers = await make('data', 'Fruit prices', {
      'db/dash/meta.json': { title: 'Fruit prices' },
      'db/files/index.html.json': { text: '<main><h1 id="prices">Fruit prices</h1><p>January review</p></main>' },
    });
    const deck = await makeDeck('Edited', { one: `<div data-artifact="${numbers.href}" data-live="edit" style="position:absolute;left:200px;top:200px;width:1000px;height:600px"><p>Fruit prices</p></div>` });
    const frame = `document.querySelector('[data-open-artifacts-stage] iframe')`;
    const page = await browser.load(deck.url, { ready: `!!${frame}` });
    t.after(() => page.close());
    const inside = expression => `(location.hostname.startsWith('data.type.') ? (${expression}) : undefined)`;
    await hit(page, inside(`!!document.querySelector('#prices')`), 'the dashboard did not open');
    const blank = () => pointIn(page, frame, 0.6, 0.85);
    await page.click(...await blank());
    await pause(700);
    await page.click(...await blank());
    await hit(page, inside('document.hasFocus()'), 'the press did not go into the dashboard');
    const left = () => Number(/left:\s*([\d.]+)px/.exec(fs.readFileSync(path.join(deck.root, 'project/slides/one.html'), 'utf8'))?.[1]);
    await drag(page, await blank(), 80, 40);
    assert.ok(await until(() => left() > 220, 8000), `the card did not move: ${left()}`);
    const width = async () => read(page, `${frame}?.getBoundingClientRect().width`);
    const before = await width();
    await wheel(page, await blank(), 0, -100, 2);
    assert.ok(await until(async () => await width() > before * 1.05, 5000), `the stage did not zoom: ${await width()}, ${before}`);
    await page.press('Escape');
    await hit(page, inside('!document.hasFocus()'), 'Escape did not leave the dashboard');
    assert.deepEqual(page.problems, []);
  });

  it('on a whiteboard, pans and zooms the board and moves the card where the page has nothing to scroll or drag', T, async t => {
    const card = { type: 'link', x: 0, y: 0, href: note.href, preview: { page: true, w: 480, h: 340 } };
    const board = await make('whiteboard', 'Board', { 'db/board/meta.json': { v: 1, title: 'Board', order: ['card'] }, 'db/elements/card.json': card });
    const frame = `document.querySelector('#wb-card iframe')`;
    const page = await browser.load(board.url, { ready: `!!${frame}` });
    t.after(() => page.close());
    await hit(page, inCard('document.readyState === "complete"'), 'the page did not load');
    await page.click(...await pointIn(page, `document.querySelector('#wb-card [data-wb-enter-page]')`, 0.5, 0.5));
    await hit(page, `document.querySelector('#wb-card [data-entered]')`, 'the page was not entered');
    await hit(page, inCard('document.hasFocus()'), 'the page has no focus');
    await pause(300);
    const place = () => read(page, `(r => r && [Math.round(r.left), Math.round(r.top), Math.round(r.width)])(${frame}?.getBoundingClientRect())`);

    const start = await place();
    await wheel(page, await pointIn(page, frame, 0.25, 0.3), 0, 120);
    await hit(page, inCard(`document.querySelector('#list').scrollTop > 60`), 'the list did not scroll');
    assert.deepEqual(await place(), start, 'the board moved with the list');
    // Turns that follow each other closely are one movement, and stay with who took the first.
    await pause(300);
    await wheel(page, await pointIn(page, frame, 0.75, 0.3), 0, 120);
    assert.ok(await until(async () => (await place())[1] === start[1] - 120, 5000), `the board did not pan: ${await place()}`);
    await pause(300);
    await wheel(page, await pointIn(page, frame, 0.75, 0.3), 0, -100, 2);
    assert.ok(await until(async () => (await place())[2] > start[2] * 1.1, 5000), `the board did not zoom: ${await place()}`);

    const file = () => JSON.parse(fs.readFileSync(path.join(board.root, 'db/elements/card.json'), 'utf8'));
    await drag(page, await pointIn(page, frame, 0.75, 0.3), 90, 60);
    assert.ok(await until(() => file().x > 40 && file().y > 25, 8000), `the card did not move: ${JSON.stringify(file())}`);

    await page.press('Escape');
    await hit(page, `!!document.querySelector('#wb-card') && !document.querySelector('#wb-card [data-entered]')`, 'Escape did not leave the page');
    assert.deepEqual(page.problems, []);
  });

  it('on a design canvas, pans it, moves the card and gives the keyboard back', T, async t => {
    const card = { x: 0, y: 0, w: 520, h: 400, kind: 'link', href: note.url, title: 'Notes', live: { editable: true } };
    const canvas = await make('design', 'Canvas', { 'project/canvas.json': { v: 1, boards: {}, notes: { card } } });
    const frame = `document.querySelector('[data-note="card"] iframe')`;
    const page = await browser.load(canvas.url, { ready: `!!${frame}` });
    t.after(() => page.close());
    await hit(page, inCard('document.readyState === "complete"'), 'the page did not load');
    await pause(500);
    const place = () => read(page, `(r => r && [Math.round(r.left), Math.round(r.top)])(${frame}?.getBoundingClientRect())`);
    const start = await place();
    await wheel(page, await pointIn(page, frame, 0.75, 0.3), 0, 80);
    assert.ok(await until(async () => (await place())[1] === start[1] - 80, 5000), `the canvas did not pan: ${await place()}, ${start}`);
    await pause(300);
    await wheel(page, await pointIn(page, frame, 0.25, 0.3), 0, 120);
    await hit(page, inCard(`document.querySelector('#list').scrollTop > 60`), 'the list did not scroll');

    const file = () => JSON.parse(fs.readFileSync(path.join(canvas.root, 'project/canvas.json'), 'utf8')).notes.card;
    await page.click(...await pointIn(page, frame, 0.75, 0.3));
    await hit(page, inCard('document.hasFocus()'), 'the press did not go into the page');
    await hit(page, `document.querySelector('[data-card-bar]')`, 'the card is not in use');
    await page.press('Escape');
    await hit(page, `!!document.activeElement?.matches('[data-canvas-surface]') && !document.querySelector('[data-card-bar]')`, 'Escape did not come back to the canvas');
    await drag(page, await pointIn(page, frame, 0.75, 0.3), 90, 60);
    assert.ok(await until(() => file().x > 20 && file().y > 15, 8000), `the card did not move: ${JSON.stringify(file())}`);
    assert.deepEqual(page.problems, []);
  });

  // ---- a page in an element of another page

  /** A page that runs `script` with `embed` and shows these elements. */
  const embedder = (title, body, script, head = '') => `<!doctype html><html><head><title>${title}</title>${head}<style>body { margin: 0; background: #fff } .slot { margin: 10px }</style></head>
<body>${body}<script>(async () => { const embed = await openArtifacts.use('embed'); const views = window.views = {}; ${script}; window.ready = true })();</script></body></html>`;
  /** In the frame of the page with this title. */
  const inPage = (title, expression) => `(document.title === ${JSON.stringify(title)} && location.pathname.startsWith('/_f/') ? (() => (${expression}))() : undefined)`;
  const openPage = async (t, made, title) => {
    const page = await browser.load(made.url, { ready: `!!document.querySelector('iframe')` });
    t.after(() => page.close());
    await hit(page, inPage(title, 'window.ready === true'), `${title} did not run`);
    return page;
  };
  const GUIDE = `<!doctype html><html><head><title>Guide</title><style>
    body { margin: 0; font: 16px/20px sans-serif } .cols { display: grid; grid-template-columns: 200px 1fr 1fr; gap: 20px; height: 100vh; overflow: auto }
    nav { position: sticky; top: 0 } #costs { height: 260px; background: #eef } p { margin: 0 0 12px }
  </style></head><body>
    <h1 id="top">Guide</h1><div class="cols"><nav><button data-tab="people">People</button></nav><div id="costs">Costs</div><div id="sales" hidden>Sales</div></div>
    <article><h2 id="setup">Setup</h2><p>One</p><h3>Detail</h3><p>Two</p><h2 id="after">After</h2><p>Three</p></article>
    <svg width="60" height="60"><defs><linearGradient id="g"></linearGradient></defs></svg>
  </body></html>`;
  const SHOP = `<!doctype html><html><head><title>Shop</title></head><body><p id="view"></p><script>
    const show = () => { document.getElementById('view').textContent = location.hash + location.search }; addEventListener('hashchange', show); show();
    openArtifacts.use('embed').then(embed => { document.body.dataset.host = JSON.stringify(embed.host()) })</script></body></html>`;

  it('in another page, shows only the part a link names, and opens the page and the route it names', T, async t => {
    const guide = await make('page', 'Guide', { 'index.html': GUIDE, 'shop/index.html': SHOP });
    const calls = { costs: '#costs', sales: '#sales', setup: '#setup', people: '#people', none: '#nowhere', route: '?path=shop/index.html%3Ftab%3D2#/orders/7', gone: '?path=gone.html' };
    const report = await make('page', 'Parts', {
      'index.html': embedder('Parts', Object.keys(calls).map(id => `<div class="slot" id="${id}"></div>`).join(''),
        `for (const [id, at] of Object.entries(${JSON.stringify(calls)})) views[id] = await embed.render(document.getElementById(id), { slug: ${JSON.stringify(guide.id)} + at })`),
    });
    const page = await openPage(t, report, 'Parts');
    // Frames below the view load as they come near it.
    for (const id of Object.keys(calls)) {
      await page.evaluateAll(inPage('Parts', `void document.getElementById('${id}').scrollIntoView()`));
      await hit(page, inPage('Parts', `views.${id}.status !== 'loading'`), `${id} did not start`);
    }
    const views = () => read(page, inPage('Parts', 'Object.fromEntries(Object.entries(views).map(([id, v]) => [id, v.reason ?? v.status]))'));
    assert.ok(await until(async () => { const now = await views(); return now.none === 'part_missing' && Object.entries(now).every(([id, is]) => id === 'none' || is === 'live'); }, 30000), JSON.stringify(await views()));

    const shown = async hash => (await page.evaluateAll(inPage('Guide', `location.hash === ${JSON.stringify(hash)} ? [...document.querySelectorAll('h1, h2, h3, p, #costs, #sales, nav')].filter(el => el.checkVisibility()).map(el => el.id || el.textContent) : undefined`))).find(Array.isArray);
    assert.deepEqual(await shown('#costs'), ['costs']);
    assert.deepEqual(await shown('#sales'), ['sales'], 'hidden by the page, shown when it is the part');
    assert.deepEqual(await shown('#setup'), ['setup', 'One', 'Detail', 'Two'], 'a heading with what it heads');
    const whole = ['top', 'People', 'costs', 'setup', 'One', 'Detail', 'Two', 'after', 'Three'];
    assert.deepEqual(await shown('#people'), whole, 'a tab leads there: the page shows as it is');
    assert.deepEqual(await shown(''), whole, 'no such page: the artifact opens at its start');

    const heights = await read(page, inPage('Parts', `Object.fromEntries(['costs', 'setup'].map(id => [id, document.getElementById(id).offsetHeight]))`));
    assert.ok(heights.costs >= 260 && heights.costs < 330, `as tall as the part: ${heights.costs}`);
    assert.ok(heights.setup > 60 && heights.setup < 220, `as tall as the part: ${heights.setup}`);
    const wide = await read(page, inPage('Guide', `location.hash === '#costs' ? document.getElementById('costs').offsetWidth / innerWidth : undefined`));
    assert.ok(wide > 0.95, `out of its column: ${wide}`);

    assert.equal(await read(page, inPage('Shop', `document.getElementById('view').textContent`)), '#/orders/7?tab=2');
    assert.deepEqual(JSON.parse(await read(page, inPage('Shop', 'document.body.dataset.host'))), { id: report.id });
  });

  it('in another page, moves that page only for what the person does in it', T, async t => {
    const mover = await make('page', 'Mover', {
      'index.html': `<!doctype html><html data-x><head><title>Mover</title><style>body { margin: 0 } div { height: 700px }</style></head><body>
        <button id="go">Go</button><div></div><input id="end"><script>
        const end = document.getElementById('end'); end.scrollIntoView(); end.focus({ preventScroll: true }); end.blur();
        document.getElementById('go').onclick = () => end.scrollIntoView();
        openArtifacts.use('embed').then(embed => embed.onInput(input => { if (input) { end.scrollIntoView(); end.focus(); window.heard = true } }))</script></body></html>`,
    });
    const report = await make('page', 'Around', {
      'index.html': embedder('Around', '<div class="slot" id="one"></div><p style="height:1500px"></p>', `views.one = await embed.render(document.getElementById('one'), { slug: ${JSON.stringify(mover.id)} })`),
    });
    const page = await openPage(t, report, 'Around');
    await hit(page, inPage('Around', `views.one.status === 'live' && document.getElementById('one').offsetHeight > 700`), 'the embed did not take the height of its page');
    const scrolled = () => read(page, inPage('Around', 'scrollY'));
    await pause(300);
    assert.equal(await scrolled(), 0, 'the page around moved by itself');
    await page.evaluateAll(inPage('Around', `void views.one.update({ slug: ${JSON.stringify(mover.id)}, input: { go: 1 } })`));
    await hit(page, inPage('Mover', 'window.heard === true'), 'the input did not arrive');
    await pause(300);
    assert.equal(await scrolled(), 0, 'the page around moved for its own input');
    const [left, top] = await pointIn(page, inPage('Around', `document.getElementById('one')`), 0, 0);
    await page.click(left + 15, top + 10);
    assert.ok(await until(async () => await scrolled() > 100, 5000), 'the page around did not follow the person');
  });

  it('in another page as tall as itself, takes that page along to where the person goes in it', T, async t => {
    const long = await make('page', 'Long', {
      'index.html': `<!doctype html><html><head><title>Long</title><style>body { margin: 0; height: 1600px; position: relative } button, a, p { position: absolute; margin: 0; width: 120px; height: 20px }</style></head><body>
        <button id="down" style="left: 0; top: 0">Down</button><a id="to" href="#there" style="left: 150px; top: 0">There</a><button id="ask" style="left: 300px; top: 0">Ask</button>
        <p id="there" style="top: 1200px">There</p><a id="up" href="#" style="top: 1230px">Up</a><button id="back" style="left: 150px; top: 1230px">Back</button>
        <dialog><button id="done">Done</button></dialog><script>
        const on = (id, does) => { document.getElementById(id).onclick = does };
        const dialog = document.querySelector('dialog');
        on('down', () => scrollTo({ top: 1200 }));
        on('back', () => { const kept = scrollY; scrollTo(0, kept) });
        on('ask', () => dialog.showModal());</script></body></html>`,
    });
    const report = await make('page', 'Outside', {
      'index.html': embedder('Outside', '<div class="slot" id="one"></div><p style="height:1500px"></p>', `views.one = await embed.render(document.getElementById('one'), { slug: ${JSON.stringify(long.id)} })`),
    });
    const page = await openPage(t, report, 'Outside');
    await hit(page, inPage('Outside', `views.one.status === 'live' && document.getElementById('one').offsetHeight > 1600`), 'the embed did not take the height of its page');
    const scrolled = () => read(page, inPage('Outside', 'scrollY'));
    /** Presses what is at this place of the embedded page. */
    const press = async (x, y) => {
      const [left, top] = await pointIn(page, inPage('Outside', `document.getElementById('one')`), 0, 0);
      await page.click(left + 1 + x, top + 1 + y);
    };
    const settles = (test, what) => until(async () => test(await scrolled()), 5000).then(async ok => assert.ok(ok, `${what}: ${await scrolled()}`));
    await press(10, 10);
    await settles(y => y > 1100 && y < 1300, 'scrollTo did not take the page around along');
    await press(160, 1240);
    await pause(300);
    assert.ok(await scrolled() > 1100, 'a page that puts its position back moved the page around');
    await press(10, 1240);
    await settles(y => y < 50, 'a link to the top did not');
    await press(160, 10);
    await settles(y => y > 1100, 'a link into the page did not');
    await page.evaluateAll(inPage('Outside', 'void scrollTo(0, 0)'));
    await press(160, 10);
    await settles(y => y > 1100, 'the same link did not a second time');
    assert.equal(await read(page, inPage('Long', `document.documentElement.getAttribute('style')`)) || null, null, 'it left something on the page');
    await page.evaluateAll(inPage('Outside', 'void scrollTo(0, 0)'));
    await press(310, 10);
    await hit(page, inPage('Long', `document.querySelector('dialog').open`), 'the dialog did not open');
    await page.evaluateAll(inPage('Outside', 'void scrollTo(0, 900)'));
    await page.press('Escape');
    await settles(y => y < 50, 'the page around did not follow the focus a dialog gave back');
  });

  it('in another page, runs those near the view, and says at once when the page may not show them', T, async t => {
    const one = await make('page', 'Small', { 'index.html': '<!doctype html><html><head><title>Small</title></head><body style="margin:0;height:300px"><input id="in"></body></html>' });
    const ids = Array.from({ length: 16 }, (_, i) => `s${i}`);
    const many = await make('page', 'Many', {
      'index.html': embedder('Many', ids.map(id => `<div class="slot" id="${id}" style="min-height:900px"></div>`).join(''),
        `for (const id of ${JSON.stringify(ids)}) views[id] = await embed.render(document.getElementById(id), { slug: ${JSON.stringify(one.id)} })`),
    });
    const page = await openPage(t, many, 'Many');
    const waiting = () => read(page, inPage('Many', `Object.keys(views).filter(id => views[id].reason === 'over_cap')`));
    await hit(page, inPage('Many', `views.s0.status === 'live'`), 'the first did not run');
    const parked = await waiting();
    assert.ok(parked.length >= 2 && parked.length <= 4 && parked.includes('s15') && !parked.includes('s0'), JSON.stringify(parked));
    await page.evaluateAll(inPage('Many', `void document.getElementById('s15').scrollIntoView()`));
    assert.ok(await until(async () => await read(page, inPage('Many', `views.s15.status === 'live'`)), 15000), 'the last did not run once it was near');

    // One the person used stays a moment after it is taken away, and gives the keyboard back.
    const target = await pointIn(page, inPage('Many', `document.getElementById('s15')`), 0, 0);
    await page.click(target[0] + 20, target[1] + 10);
    await hit(page, inPage('Small', 'document.hasFocus()'), 'the press did not go into the embed');
    await pause(400);
    const running = async () => (await page.evaluateAll(inPage('Small', 'true'))).filter(Boolean).length;
    const before = await running();
    await page.evaluateAll(inPage('Many', 'void views.s15.remove()'));
    await pause(300);
    assert.equal(await running(), before, 'it was cut off at once');
    assert.equal(await read(page, inPage('Many', 'document.hasFocus() && document.activeElement === document.body')), true);
    assert.ok(await until(async () => await running() === before - 1, 9000), 'it was never taken away');

    const strict = await make('page', 'Strict', {
      'index.html': embedder('Strict', '<div class="slot" id="one"></div>', `views.one = await embed.render(document.getElementById('one'), { slug: ${JSON.stringify(one.id)} })`,
        `<meta http-equiv="Content-Security-Policy" content="frame-src 'none'">`),
    });
    const closed = await openPage(t, strict, 'Strict');
    await hit(closed, inPage('Strict', `views.one.cause === 'csp'`), 'the policy was not named');
    assert.deepEqual(await read(closed, inPage('Strict', '[views.one.status, views.one.reason]')), ['fallback', 'unsupported']);
  });

  it("shows the app of a connector's tool, which works with the connector as far as the page may", T, async t => {
    const tools = await make('page', 'Tools', {
      'index.html': embedder('Tools', '<div class="slot" id="one" title="Team board"></div><div class="slot" id="two" title="Notes"></div>',
        `views.one = await embed.render(document.getElementById('one'), { server: 'board', tool: 'show_board', input: { of: 'team' } });
         views.two = await embed.render(document.getElementById('two'), { server: 'board', tool: 'count' })`),
    }, { mcp: { servers: [{ server: 'board', tools: ['show_board', 'count', 'forget'] }] } });
    const page = await openPage(t, tools, 'Tools');
    const inApp = expression => `(window.board && location.href === 'about:srcdoc' ? (() => (${expression}))() : undefined)`;
    // The first use asks the person, as any call of the connector does.
    const allow = `document.querySelector('[data-mcp-allow]')`;
    await hit(page, `!!${allow} && document.getAnimations().every(a => a.playState !== 'running')`, 'nobody was asked');
    assert.equal(await read(page, inPage('Tools', 'views.one.status')), 'loading');
    await clickOn(page, allow, 'Allow');
    await hit(page, inPage('Tools', `views.one.status === 'live'`), 'the app did not start');
    assert.equal(await read(page, inPage('Tools', `document.getElementById('one').getBoundingClientRect().height >= 260`)), true);
    const heard = await read(page, inApp('board.heard.length > 1 && board.heard'));
    assert.deepEqual(heard[0], ['tool-input', { arguments: { of: 'team' } }]);
    assert.equal(heard[1][0], 'tool-result');
    assert.equal(heard[1][1].structuredContent.name, 'show_board');
    assert.equal(await read(page, inApp('board.host.hostInfo.name')), 'Open Artifacts');

    await page.evaluateAll(inApp(`void document.getElementById('count').click()`));
    await hit(page, inApp(`document.getElementById('said').textContent.startsWith('calls: ')`), 'the app could not call its connector');
    const answer = (method, params) => read(page, inApp(`board.ask(${JSON.stringify(method)}, ${JSON.stringify(params)}).then(result => ({ result }), error => ({ error }))`));
    assert.equal((await answer('tools/call', { name: 'forget' })).error.message, "apps can't call this tool");
    assert.ok((await answer('tools/call', { name: 'other' })).error, 'an undeclared tool ran');
    assert.equal((await answer('resources/read', { uri: 'ui://board/names' })).result.contents[0].text, '["Ann"]');
    assert.ok((await answer('resources/read', { uri: 'file:///private' })).error, 'it read what is not an app\'s');
    // It has no origin: nothing of the page, no storage, no request its connector does not name.
    assert.equal(await read(page, inApp(`(() => { try { return !!parent.document } catch { return 'closed' } })()`)), 'closed');
    assert.equal(await read(page, inApp(`fetch(${JSON.stringify(state.url)}).then(() => 'open', () => 'closed')`)), 'closed');

    // A tool without an app says so in the element.
    await hit(page, inPage('Tools', `views.two.status === 'fallback' && views.two.reason === 'failed'`), 'a tool without an app did not fall back');
  });
});
