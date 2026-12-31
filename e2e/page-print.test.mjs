// End-to-end test of printing a page, in Chrome.
//
// The page laid out for paper: pages of its own for each case, in a frame with a stand-in for the frame's shell
// (`lib/print-stage.mjs`), against the built page scripts: how high the print and its sheets are, where the parts begin,
// what is shown and in which colors, and that the page is afterwards as it was.
//
// Printing from the Shell: a real daemon with a `page` artifact: Export > PDF, a page that declares `print` itself, the
// print shortcut in the page and in the Shell, a browser that opens no print dialog, and a real PDF.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { pickExport } from './lib/export-panel.mjs';
import { isBuilt, printStage } from './lib/print-stage.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 90000 };
const words = (count, word = 'word') => Array.from({ length: count }, (_, i) => `${word}${i}`).join(' ');
const list = (count, item) => Array.from({ length: count }, (_, i) => item(i)).join('');
const page = (css, body, script = '') =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Print</title><style>body{margin:0;font:16px/20px sans-serif}${css}</style></head><body>${body}${script ? `<script>${script}</script>` : ''}</body></html>`;

const noChrome = browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : false;

describe('a page laid out for paper', { skip: noChrome || (!isBuilt() && 'the frame is not built (npm run build)') }, () => {
  let browser;
  let stage;
  before(async () => {
    browser = await launch({ width: 1200, height: 800 });
    stage = await printStage(browser);
  });
  after(async () => {
    await stage?.close();
    await browser?.close();
  });

  /** The page as it is: its markup (but for the tab stop the page script gives the body), and where everything scrolled to. */
  const STATE = `JSON.stringify([document.documentElement.outerHTML.replace(' tabindex="0"', ''), scrollY, [...document.querySelectorAll('*')].map(e => e.scrollTop + ',' + e.scrollLeft).join(' ')])`;
  const top = selector => `Math.round(document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().top + scrollY)`;
  const tops = selector => `[...document.querySelectorAll(${JSON.stringify(selector)})].map(e => Math.round(e.getBoundingClientRect().top + scrollY))`;

  /**
   * Prints `html` and answers the page's answer and, laid out, what `look` gives; then the page has to be as it was.
   * `prepare`: run in the page before, as the person would have left it.
   */
  async function print(html, { plain = false, look = 'null', prepare, changes = false, size } = {}) {
    const shown = await stage.open(html, size);
    try {
      if (prepare) await shown.inPage(`(async () => { ${prepare}; await new Promise(done => setTimeout(done, 100)); })()`);
      const was = await shown.inPage(STATE);
      const answer = await shown.layOut({ plain });
      const seen = await shown.inPage(look);
      assert.equal(await shown.inPage('document.body.inert'), false, 'the laid out page can not be used');
      await shown.putBack();
      if (!changes) assert.equal(await shown.inPage(STATE), was, 'the page is not as it was');
      assert.deepEqual(shown.tab.problems, []);
      return { answer, seen, after: await shown.inPage(look) };
    } finally {
      await shown.close();
    }
  }

  it('opens its scrolling panes to the full, and scrolls them back', T, async () => {
    const { answer, seen, after: later } = await print(
      page('.app{display:flex;height:100vh}aside{width:200px;overflow:auto}main{flex:1;overflow:auto}p{margin:0;height:60px}', `<div class="app"><aside>${list(60, i => `<div>Chapter ${i}</div>`)}</aside><main>${list(40, i => `<p>Paragraph ${i}</p>`)}</main></div>`),
      { prepare: "document.querySelector('main').scrollTop = 900; document.querySelector('aside').scrollTop = 40;", look: "({ main: document.querySelector('main').clientHeight, aside: document.querySelector('aside').scrollHeight, at: document.querySelector('main').scrollTop })" },
    );
    assert.deepEqual(answer, { h: 2400, page: 2400 });
    assert.deepEqual(seen, { main: 2400, aside: 2400, at: 0 });
    assert.deepEqual(later, { main: 700, aside: 1200, at: 900 });
    // Text of another width has other heights: back at the first width it is where the person had it.
    const text = page('main{height:100vh;overflow:auto}', `<main>${words(9000)}</main>`);
    const read = await print(text, { plain: true, prepare: "document.querySelector('main').scrollTop = 1800", look: "[document.querySelector('main').scrollHeight, document.querySelector('main').scrollTop]" });
    assert.equal(read.after[1], 1800);
    assert.ok(read.seen[0] > read.after[0], 'the text is no longer on narrower paper');
  });

  it('starts a sheet at each break, all as high as the tallest part', T, async () => {
    const { answer, seen } = await print(
      page('p,h2{margin:0}section{break-before:page}', '<p>Summary</p><section style="height:500px"><h2>Income</h2></section><section style="height:320px"><h2>Costs</h2></section><section style="height:120px"><h2>Outlook</h2></section>'),
      { look: tops('section') },
    );
    assert.deepEqual(answer, { h: 2000, page: 500 });
    assert.deepEqual(seen, [500, 1000, 1500]);
  });

  it('starts a sheet at a break inside a column of a flex layout, and at one only for paper', T, async () => {
    const { answer, seen } = await print(
      page('body{display:flex;flex-direction:column;gap:20px}.bill{height:300px}@media print{.bill+.bill{break-before:page}.tools{display:none}}', `<div class="tools">Send</div>${list(3, i => `<div class="bill">Bill ${i}</div>`)}`),
      { look: tops('.bill') },
    );
    assert.equal(answer.h, 3 * answer.page);
    assert.deepEqual(seen, [0, answer.page, 2 * answer.page]);
  });

  it('keeps what is as high as the window as high as it was', T, async () => {
    const { answer, seen } = await print(page('.cover{height:100vh}.photo{height:50vh}.text{min-height:100vh}', `<div class="cover">Cover</div><div class="photo">Photo</div><div class="text">${words(1200)}</div>`), {
      look: "['.cover', '.photo'].map(s => document.querySelector(s).clientHeight)",
    });
    assert.deepEqual(seen, [700, 350]);
    assert.ok(answer.h > 1750, `the print is ${answer.h} high`);
  });

  it("asks for the paper's width first in a plain print, the long side for a page that wants it", T, async () => {
    const narrow = page('.wide{display:none}@media(min-width:900px){.wide{display:block}}', '<p class="wide">Beside</p><p>Text</p>');
    const look = '[innerWidth, getComputedStyle(document.querySelector(".wide")).display]';
    assert.deepEqual(await print(narrow, { plain: true, look }), { answer: { h: 700, page: 700, paper: 'portrait' }, seen: [816, 'none'], after: [1000, 'block'] });
    const { answer, seen } = await print(page('@page{size:A4 landscape}', '<p>Text</p>'), { plain: true, look: 'innerWidth' });
    assert.deepEqual([answer.paper, seen], ['landscape', 1056]);
    // Without margins of its own, to the edge of the paper.
    const slides = page('@page{size:1280px 720px;margin:0}.slide{width:1280px;height:720px;position:relative}.slide+.slide{break-before:page}', list(3, i => `<div class="slide">Slide ${i}</div>`));
    const cut = await print(slides, { plain: true, look: tops('.slide') });
    assert.equal(cut.answer.bleed, true);
    assert.equal(cut.answer.h, 3 * cut.answer.page);
    assert.deepEqual(cut.seen, [0, cut.answer.page, 2 * cut.answer.page]);
  });

  const DECK = `${list(4, i => `<section class="slide${i ? '' : ' on'}"><h1>Chapter ${i + 1}</h1><p class="step">First</p><p class="step">Then</p></section>`)}<footer id="count">1 / 4</footer><button id="next">Next</button>`;
  const DECK_RULES = 'html,body{height:100%;overflow:hidden;background:#123;color:#fff}.slide{position:absolute;inset:0;padding:40px;box-sizing:border-box;visibility:hidden;opacity:0;transition:opacity .4s,visibility .4s}.slide.on{visibility:visible;opacity:1}.step{opacity:0}.step.shown{opacity:1}footer,button{position:fixed;bottom:10px}footer{right:10px}';
  const DECK_KEYS = "const slides = [...document.querySelectorAll('.slide')]; let at = 0; addEventListener('keydown', e => { if (e.key !== 'ArrowRight') return; const step = slides[at].querySelector('.step:not(.shown)'); if (step) return step.classList.add('shown'); if (at < 3) { slides[at].classList.remove('on'); slides[++at].classList.add('on'); count.textContent = (at + 1) + ' / 4'; } });";

  it('prints a slideshow that shows one slide at a time as one sheet for each', T, async () => {
    /** What a person sees at the top left of each sheet, and what they read on it. */
    const sheets = height => `Array.from({ length: Math.round(document.documentElement.scrollHeight / ${height}) }, (_, i) => {
      scrollTo({ top: i * ${height}, behavior: 'instant' });
      const top = i * ${height} - scrollY;
      const on = e => { const { y, height: h } = e.getBoundingClientRect(); return h > 0 && y >= top && y < top + ${height} && e.checkVisibility({ opacityProperty: true, visibilityProperty: true }); };
      const read = selector => [...new Set([...document.querySelectorAll(selector)].filter(on).map(e => e.textContent))].join();
      return [read('h1'), read('.step'), read('footer'), read('button')].join(' | ');
    })`;
    const out = await print(page(DECK_RULES, DECK, DECK_KEYS), { plain: true, look: sheets(700) });
    assert.deepEqual(out.answer, { h: 2800, page: 700, paper: 'landscape' });
    // The slide on show is as the person sees it. The others have all that comes one by one and their own number, and
    // the button to the next is gone.
    assert.deepEqual(out.seen, ['Chapter 1 |  | 1 / 4 | ', ...[2, 3, 4].map(i => `Chapter ${i} | First,Then | ${i} / 4 | `)]);
    assert.deepEqual(out.after, ['Chapter 1 |  | 1 / 4 | Next']);
  });

  it('makes a slide that is too long smaller, and leaves out one the deck skips', T, async () => {
    // A deck in an element of its own, which scales its slides to the window.
    const define = `customElements.define('deck-stage', class extends HTMLElement { connectedCallback() {
      this.attachShadow({ mode: 'open' }).innerHTML = '<style>:host{position:fixed;inset:0;display:block}div{position:absolute;width:960px;height:540px;transform-origin:0 0}::slotted(*){position:absolute;inset:0;display:none}::slotted([data-on]){display:block}</style><div><slot></slot></div>';
      this.children[0].toggleAttribute('data-on', true);
    } })`;
    const slides = '<section><h1>Dawn</h1></section><section><h1>Noon</h1><p style="height:300px">1</p><p style="height:300px">2</p><p style="height:300px">3</p></section><section data-deck-skip><h1>Cut</h1></section>';
    const { answer, seen } = await print(page('section{background:#fff}p{margin:0}', `<deck-stage width="960" height="540">${slides}</deck-stage>`, define), {
      plain: true,
      look: "[...document.querySelectorAll('h1')].filter(h => h.checkVisibility({ visibilityProperty: true })).map(h => h.textContent)",
    });
    assert.deepEqual(answer, { h: 2226, page: 1113, paper: 'landscape' });
    assert.ok(!seen.includes('Cut'), String(seen));
  });

  it('gives each slide of a deck that scrolls a sheet of its own', T, async () => {
    const deck = page('.deck{height:100vh;overflow-y:auto;scroll-snap-type:y mandatory}.slide{height:100vh;scroll-snap-align:start;box-sizing:border-box;padding:20px}', `<div class="deck">${list(3, i => `<section class="slide"><h2>Scene ${i}</h2><p>${words(40 * i)}</p></section>`)}</div>`);
    const { answer, seen } = await print(deck, { plain: true, look: tops('section') });
    assert.equal(answer.h, 3 * answer.page);
    assert.deepEqual(seen, [0, answer.page, 2 * answer.page]);
  });

  it('shows what would only come into view later, and neither what the person closed nor a figure still at nothing', T, async () => {
    const rules = '.rise{opacity:0;transform:translateY(20px);transition:opacity .2s,transform .2s}.rise.in{opacity:1;transform:none}.gap{height:1200px}#bar{width:10px;height:10px;animation:grow 4s linear both}@keyframes grow{to{width:100px}}.view{animation:come linear both;animation-timeline:view();animation-range:entry 0% cover 40%}@keyframes come{from{opacity:0}}';
    const { answer, seen, after: later } = await print(
      page(rules, `<p class="rise" id="first">Now</p><div class="gap"></div><p class="rise" id="later">Later</p><p class="rise" id="figure">0 %</p><p class="rise" id="note">Note</p><p class="view" id="scrolled">On scroll</p><div id="bar"></div>`, `
        const watcher = new IntersectionObserver(entries => entries.forEach(e => { if (e.isIntersecting) e.target.classList.add('in'); }));
        document.querySelectorAll('.rise').forEach(e => watcher.observe(e));`),
      { prepare: "note.click(); await new Promise(r => setTimeout(r, 400));", changes: true, look: "({ ...Object.fromEntries(['first', 'later', 'figure', 'note', 'scrolled'].map(id => [id, getComputedStyle(document.getElementById(id)).opacity])), bar: getComputedStyle(bar).width })" },
    );
    assert.ok(answer.h > 1200);
    assert.deepEqual(seen, { first: '1', later: '1', figure: '0', note: '0', scrolled: '1', bar: '100px' });
    assert.notEqual(later.bar, '100px', 'the animation goes on where it was');
  });

  it('prints a dark page dark on light, unless it has colors of its own for paper', T, async () => {
    const look = "({ text: getComputedStyle(document.querySelector('p')).color, body: getComputedStyle(document.body).backgroundColor })";
    const scheme = '@media(prefers-color-scheme:dark){body{background:#101010;color:#eee}}@media(prefers-color-scheme:light){body{background:#fff;color:#222}}';
    const shown = await stage.open(page(scheme, `<p>${words(30)}</p>`));
    try {
      await shown.tab.cdpFrames('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
      assert.equal((await shown.inPage(look)).body, 'rgb(16, 16, 16)');
      await shown.layOut({ plain: true });
      assert.deepEqual(await shown.inPage(look), { text: 'rgb(34, 34, 34)', body: 'rgb(255, 255, 255)' });
    } finally {
      await shown.close();
    }
    const own = await print(page('body{background:#101010;color:#eee}@media print{body{background:#fff;color:#036}}', `<p>${words(30)}</p>`), { plain: true, look });
    assert.deepEqual(own.seen, { text: 'rgb(0, 51, 102)', body: 'rgb(255, 255, 255)' });
  });

  it('makes a chart that is too wide for the paper smaller, with the names beside it, and leaves one far too wide', T, async () => {
    const rules = '#lanes{display:flex}#names{width:100px;flex:none}#names div{height:50px}#chart{overflow-x:auto;flex:1;min-width:0}svg{display:block}#far{overflow-x:auto}#far div{width:9000px;height:20px}';
    const body = `<div id="lanes"><div id="names">${['Sea', 'Lake', 'River', 'Pond'].map(name => `<div>${name}</div>`).join('')}</div><div id="chart"><svg width="1400" height="200"></svg></div></div><div id="far"><div>Far</div></div>`;
    const { seen, after: later } = await print(page(rules, body), { plain: true, prepare: 'chart.scrollLeft = 120', look: "({ chart: Number(chart.style.zoom), names: Number(names.style.zoom), far: far.style.zoom, cut: chart.scrollWidth > chart.clientWidth + 1, at: chart.scrollLeft })" });
    assert.ok(Math.abs(seen.chart - 716 / 1400) < 0.01, `the chart is scaled by ${seen.chart}`);
    assert.deepEqual([seen.names, seen.far, seen.cut], [seen.chart, '', false]);
    assert.deepEqual(later, { chart: 0, names: 0, far: '', cut: true, at: 120 });
  });

  it('opens a list with its panel, but neither one that loads more without an end nor one that stretches a picture', T, async () => {
    const rules = '#panel{height:300px;overflow:hidden;display:flex;flex-direction:column}#panel>div{overflow-y:auto;flex:1}.row{height:20px;margin:0}#beside{display:flex;height:200px}#beside img{height:100%}#beside div{height:200px;overflow-y:auto}';
    const body = `<div id="panel"><b>Tasks</b><div id="tasks">${list(40, i => `<div class="row">Task ${i}</div>`)}</div></div><div id="beside"><img width="200" height="200" src="data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'/%3E"><div id="names">${list(30, i => `<p class="row">Name ${i}</p>`)}</div></div>`;
    const { seen, after: later } = await print(page(rules, body), { prepare: 'tasks.scrollTop = 100', look: '({ panel: panel.offsetHeight, tasks: tasks.clientHeight, beside: beside.offsetHeight, at: tasks.scrollTop })' });
    assert.deepEqual(seen, { panel: 820, tasks: 800, beside: 200, at: 0 });
    assert.deepEqual(later, { panel: 300, tasks: 280, beside: 200, at: 100 });

    // More posts come whenever the last one is in view.
    const endless = "const watch = () => new IntersectionObserver(([entry], watcher) => { if (!entry.isIntersecting) return; watcher.disconnect(); for (let i = 0; i < 15; i++) feed.append(Object.assign(document.createElement('div'), { className: 'row', textContent: 'Older post' })); watch(); }).observe(feed.lastElementChild); watch();";
    const feed = await print(page('#feed{height:200px;overflow:auto}.row{height:20px}', `<div id="feed">${list(15, i => `<div class="row">Post ${i}</div>`)}</div><p>About</p>`, endless), { changes: true, look: 'feed.offsetHeight' });
    assert.deepEqual([feed.answer.page < 2500, feed.after], [true, 200], `the print is ${feed.answer.page} high`);
  });

  it('lays out what is in a shadow root by the window it had', T, async () => {
    const define = "customElements.define('side-note', class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: 'open' }).innerHTML = '<style>.half{height:50vh}.full{min-height:100vh}</style><div class=half>Half</div><div class=full>Full</div>'; } })";
    const { answer, seen } = await print(page('', `<side-note></side-note><p>${words(3000)}</p>`, define), { look: "['.half', '.full'].map(part => document.querySelector('side-note').shadowRoot.querySelector(part).offsetHeight)" });
    assert.deepEqual(seen, [350, 700]);
    assert.ok(answer.h > 4000);
  });

  it('waits for a page that is still at work, but a plain print no longer than the shell does', T, async () => {
    const works = page('', '<div id="report" aria-busy="true">Counting…</div>', "setTimeout(() => { report.removeAttribute('aria-busy'); report.innerHTML = '<div style=height:1500px>Done</div>'; }, 1500)");
    const { answer } = await print(works, { plain: true, changes: true, size: { width: 816 } });
    assert.deepEqual(answer, { h: 1500, page: 1500, paper: 'portrait' });
    const at = Date.now();
    const never = await print(page('', '<div aria-busy="true">Counting…</div>'), { plain: true });
    assert.equal(never.answer.page, 700);
    assert.ok(Date.now() - at < 5000, 'it does not answer in time');
  });

  it('leaves a page with a drawing by hand as it stands, as laying it out would clear the drawing', T, async () => {
    const draw = `const ink = pad.getContext('2d'); pad.addEventListener('pointermove', e => { ink.lineWidth = 8; ink.strokeStyle = '#fff'; ink.beginPath(); ink.moveTo(10, 10); ink.lineTo(e.offsetX, e.offsetY); ink.stroke(); });
      addEventListener('resize', () => { pad.width = 300; });`;
    const stroke = points => `for (const [type, x, y] of ${JSON.stringify(points)}) pad.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 1, clientX: x, clientY: y })); await new Promise(done => setTimeout(done, 200));`;
    const drawing = page('body{background:#111}canvas{display:block}', '<canvas id="pad" width="300" height="100"></canvas>', draw);
    const pixel = "[...pad.getContext('2d').getImageData(40, 25, 1, 1).data]";
    const long = await print(drawing, { plain: true, prepare: stroke([['pointerdown', 10, 10], ['pointermove', 90, 50], ['pointerup', 90, 50]]), look: `({ pixel: ${pixel}, width: innerWidth })` });
    assert.deepEqual(long.answer, { h: 0, page: 0 });
    assert.deepEqual(long.seen, { pixel: [255, 255, 255, 255], width: 1000 });
    // A press that hardly moves draws nothing.
    const tap = await print(drawing, { plain: true, prepare: stroke([['pointerdown', 10, 10], ['pointermove', 13, 12], ['pointerup', 13, 12]]) });
    assert.equal(tap.answer.paper, 'portrait');
  });

  const SAFARI = "Object.defineProperty(navigator, 'vendor', { get: () => 'Apple Computer, Inc.' });";
  const PHONE = "const known = CSS.supports.bind(CSS); CSS.supports = (...asked) => asked[0] === '-webkit-touch-callout' || known(...asked);";

  it('holds a side panel that is folded away, and prints the notes a deck shows only on paper', T, async () => {
    const folded = page('.app{display:flex;height:100vh}nav{width:0;overflow:hidden auto;flex:none}main{flex:1;overflow:auto}p{margin:0;height:300px}', `<div class="app"><nav>${'a '.repeat(300)}</nav><main>${list(4, () => '<p>Text</p>')}</main></div>`);
    // Its letters one below the other are 6000 pixels high. A hundred are left for what it may take once it opens.
    assert.deepEqual((await print(folded)).answer, { h: 1300, page: 1300 });

    const notes = page(`${DECK_RULES}.notes{display:none}@media print{.notes{display:block}}`, DECK.replaceAll('</section>', '<aside class="notes">Say hello</aside></section>'), DECK_KEYS);
    const { answer: deck, seen } = await print(notes, { plain: true, look: "[...document.querySelectorAll('.notes')].filter(e => e.checkVisibility({ visibilityProperty: true })).map(e => e.textContent)" });
    assert.equal(deck.h, 4 * deck.page);
    assert.deepEqual(seen, Array(4).fill('Say hello'));
  });

  it('prints all slides of a deck that goes on by itself, with the picture it makes of a chart for paper', T, async () => {
    const runs = `${DECK_KEYS} setInterval(() => dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })), 300);
      const chart = document.getElementById('chart'); const pen = chart.getContext('2d'); pen.fillStyle = '#0a0'; pen.fillRect(0, 0, 200, 100);
      addEventListener('beforeprint', () => { const image = new Image(200, 100); image.className = 'printed'; image.src = chart.toDataURL(); chart.after(image); });
      addEventListener('afterprint', () => document.querySelectorAll('.printed').forEach(image => image.remove()));`;
    const deck = page(`${DECK_RULES}@media print{canvas{display:none}}`, DECK.replace('<h1>Chapter 1</h1>', '<h1>Chapter 1</h1><canvas id="chart" width="200" height="100"></canvas>'), runs);
    const { answer, seen } = await print(deck, { plain: true, changes: true, look: "({ slides: [...new Set([...document.querySelectorAll('h1')].filter(e => e.checkVisibility({ visibilityProperty: true, opacityProperty: true })).map(e => e.textContent))].sort(), charts: [...document.querySelectorAll('.printed')].filter(e => e.checkVisibility({ visibilityProperty: true, opacityProperty: true })).map(e => e.naturalWidth) })" });
    assert.deepEqual([answer.h, answer.page], [2800, 700]);
    assert.deepEqual(seen, { slides: [1, 2, 3, 4].map(i => `Chapter ${i}`), charts: [200] });
  });

  it("scales a page for wider sheets to the paper, one sheet for each of the page's", T, async () => {
    const poster = page('@page{size:1600px 900px}.sheet{width:1600px;height:900px;box-sizing:border-box;border:1px solid}', list(3, i => `<div class="sheet">Sheet ${i}</div>`));
    const { answer, seen } = await print(poster, { plain: true, look: "[...document.querySelectorAll('.sheet')].map(e => Math.round(e.getBoundingClientRect().width))" });
    assert.equal(answer.paper, 'landscape');
    assert.equal(answer.page, 594, 'as high as 900 is to 1600 of the width');
    assert.equal(answer.h, 3 * 594);
    assert.ok(seen.every(width => Math.abs(width - 1056) <= 1), String(seen));
  });

  it("keeps the heights of the window when the browser prints by itself, and a person's light lines dark on it", T, async () => {
    const shown = await stage.open(page('.cover{height:100vh}#pad{display:block}body{background:#111;color:#eee}@media print{body{background:#fff;color:#111}}', `<div class="cover">Cover</div><canvas id="pad" width="300" height="100"></canvas><p>${words(2500)}</p>`, `
      const ink = pad.getContext('2d'); pad.addEventListener('pointermove', e => { ink.lineWidth = 3; ink.strokeStyle = '#fff'; ink.beginPath(); ink.moveTo(10, 10); ink.lineTo(e.offsetX, e.offsetY); ink.stroke(); });`));
    try {
      const look = "({ cover: document.querySelector('.cover').offsetHeight, rule: document.styleSheets[0].cssRules[1].style.height, least: document.body.style.minHeight !== '', line: [...pad.getContext('2d').getImageData(50, 30, 1, 1).data].slice(0, 3) })";
      await shown.inPage("(async () => { pad.scrollIntoView(); const { left, top } = pad.getBoundingClientRect(); for (const [type, x, y] of [['pointerdown', 10, 10], ['pointermove', 90, 50], ['pointerup', 90, 50]]) pad.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 1, clientX: left + x, clientY: top + y })); scrollTo(0, 0); await new Promise(done => setTimeout(done, 300)); })()");
      // A resize shortly before counts as the browser's, for the print.
      await shown.inPage('new Promise(done => setTimeout(() => done(true), 1100))');
      const before = await shown.inPage(look);
      assert.deepEqual(before, { cover: 700, rule: '100vh', least: false, line: [255, 255, 255] });
      await shown.inPage("(dispatchEvent(new Event('beforeprint')), true)");
      await shown.tab.cdpFrames('Emulation.setEmulatedMedia', { media: 'print' });
      await shown.inPage('new Promise(done => setTimeout(() => done(true), 100))');
      assert.deepEqual(await shown.inPage(look), { cover: 700, rule: '700px', least: true, line: [0, 0, 0] });
      await shown.tab.cdpFrames('Emulation.setEmulatedMedia', { media: '' });
      await shown.inPage("(dispatchEvent(new Event('afterprint')), new Promise(done => setTimeout(() => done(true), 100)))");
      assert.deepEqual(await shown.inPage(look), before);
    } finally {
      await shown.close();
    }
  });

  it('gives Safari what it can print of gradients, masks and text columns', T, async () => {
    const rules = '#title{font-size:48px;background:linear-gradient(90deg,#c00,#00c);background-clip:text;color:transparent}#ring{width:80px;height:80px;background:conic-gradient(#0a0 40%,#ddd 0)}#text{columns:3}';
    const body = `<h1 id="title">Yearly report</h1><div id="ring"></div><div id="text">${words(400)}</div>`;
    const look = "({ letters: getComputedStyle(title).color, ring: getComputedStyle(ring).backgroundImage.slice(0, 5), columns: getComputedStyle(document.getElementById('text')).columnCount })";
    const plain = { letters: 'rgba(0, 0, 0, 0)', ring: 'conic', columns: '3' };
    // Another browser prints them as they are.
    for (const [before, printed] of [[SAFARI, { letters: 'rgb(204, 0, 0)', ring: 'url("', columns: 'auto' }], [undefined, plain]]) {
      const shown = await stage.open(page(rules, body), { before });
      try {
        await shown.layOut({ plain: true });
        await shown.tab.cdpFrames('Emulation.setEmulatedMedia', { media: 'print' });
        assert.deepEqual(await shown.inPage(`new Promise(done => setTimeout(() => done(${look}), 100))`), printed);
        await shown.tab.cdpFrames('Emulation.setEmulatedMedia', { media: '' });
        await shown.putBack();
        assert.deepEqual(await shown.inPage(look), plain);
      } finally {
        await shown.close();
      }
    }
  });

  it('keeps text at its written size on a phone, fields in their boxes and thin table lines on paper', T, async () => {
    const watch = "const asked = document.documentElement.setAttribute; window.hidden = 0; document.documentElement.setAttribute = function (name, value) { if (name === 'aria-hidden') window.hidden++; asked.call(this, name, value); };";
    const size = { before: `${PHONE}${watch}Object.defineProperty(window, 'devicePixelRatio', { get: () => 3 });`, width: 700 };
    const look = "({ text: getComputedStyle(document.documentElement).webkitTextSizeAdjust, day: getComputedStyle(day).maxWidth !== 'none', name: getComputedStyle(document.getElementById('name')).maxWidth, hidden: [window.hidden, document.documentElement.hasAttribute('aria-hidden')], line: cell.style.borderTopWidth })";
    const rules = '#box{overflow-x:auto}table{border-collapse:collapse;width:1500px}td{border:1px solid}';
    const body = '<input id="day" type="date"><input id="name"><div id="box"><table><tr><td id="cell">One</td><td>Two</td></tr></table></div>';
    const { seen, after: later } = await print(page(rules, body), { plain: true, look, size });
    assert.deepEqual(later, { text: '100%', day: true, name: 'none', hidden: [1, false], line: '' });
    // At 700 of 1500 pixels the thinnest line has two pixels of the device, a third of a CSS pixel each.
    assert.equal(parseFloat(seen.line).toFixed(2), '1.34');
    const own = await stage.open(page('html{-webkit-text-size-adjust:120%}', '<input id="day" type="date"><input id="name"><i id="cell"></i>'), size);
    try {
      assert.equal((await own.inPage(look)).text, '120%');
    } finally {
      await own.close();
    }
  });
});

/** The page's own frame (its shell's document holds `#stage`), and the shell's document. */
const IN_PAGE = "location.hostname.endsWith('.frame.localhost') && !document.getElementById('stage')";
const IN_SHELL = "!!document.getElementById('stage') && !!document.querySelector('#stage iframe')";
const CTRL = process.platform === 'darwin' ? { meta: true } : { ctrl: true };

/** A TCP port nobody listens on now. */
const freePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

const REPORT = page(
  '.app{display:flex;height:100vh}nav{width:160px;overflow:auto}main{flex:1;overflow:auto}h2{break-before:page;margin:0;height:600px}p{margin:0;height:50px}@media print{nav{display:none}}',
  `<div class="app"><nav>Contents</nav><main id="main">${list(10, i => `<p>Line ${i}</p>`)}<h2>Costs</h2><h2>Outlook</h2></main></div>`,
  "window.events = []; addEventListener('beforeprint', () => events.push('before')); addEventListener('afterprint', e => events.push(`after:${e.detail}`));",
);

const noShell = noChrome || (!fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'shell', 'index.html')) && 'the Shell is not built (npm run build)');

describe('printing from the Shell', { skip: noShell }, () => {
  const ctx = {};
  const tool = async args => {
    const out = await ctx.daemon.tools.call('Artifact', args, ctx.caller);
    assert.equal(out.error, undefined, JSON.stringify(out.error));
    return out;
  };
  const inFrame = where => async expression => (await ctx.tab.evaluateAll(`(${where}) ? (${expression}) : undefined`).catch(() => [])).find(value => value !== undefined);
  const inPage = inFrame(IN_PAGE);
  const inShell = inFrame(IN_SHELL);
  const until = async (where, expression, what, ms = 15000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise(done => setTimeout(done, 50))) if (await where(`(${expression}) || undefined`)) return;
    assert.fail(`${what}: ${JSON.stringify(await where(expression))}`);
  };
  const toast = text => ctx.tab.waitFor(`document.body.innerText.includes(${JSON.stringify(text)})`, 10000);

  /** Shows `html` in the Shell, in a tab of its own, with a print dialog that only counts how often it opened. */
  async function show(html, { opens = true } = {}) {
    await ctx.tab?.close();
    const { url } = await tool({ action: 'publish', type_url: 'open-artifacts://type/page', title: 'Report', open: 'never' });
    await tool({ action: 'publish', url, files: { 'index.html': html } });
    const { id } = ctx.daemon.store.require(url);
    ctx.tab = await ctx.browser.load(`${ctx.daemon.origin}/a/${id}`, { ready: `(${IN_PAGE}) && document.readyState === 'complete'`, ignore: [/favicon\.ico/, /open-artifacts\.artifact\.share/] });
    await until(inShell, "document.readyState === 'complete'", 'the shell did not load');
    await inShell(`(window.prints = 0, window.print = () => { prints++; ${opens ? "dispatchEvent(new Event('beforeprint'));" : ''} }, true)`);
    await inPage("(window.pressed = 0, addEventListener('keydown', e => { setTimeout(() => { if (e.key === 'p' && !e.defaultPrevented) pressed++; }); }), true)");
  }
  /** Closes the print dialog. */
  const closeDialog = () => inShell("(dispatchEvent(new Event('afterprint')), true)");
  const focusPage = async () => {
    const [x, y] = await ctx.tab.evaluate("(r => [r.x + r.width - 60, r.y + 60])(document.querySelector('iframe[name=open-artifacts-shell]').getBoundingClientRect())");
    await ctx.tab.click(x, y);
    await until(inPage, 'document.hasFocus()', 'the page has no focus');
  };

  before(async () => {
    const tmp = tmpDir('page-print');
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
    ctx.caller = { harness: 'dsh', session: 'e2e-page-print', workspace };
    ctx.browser = await launch({ width: 1100, height: 760, args: ['--lang=en-US'] });
  });
  after(async () => {
    await ctx.browser?.close();
    await ctx.daemon?.close();
    removeTmp();
  });

  it('Export > PDF prints the page over the paper of the browser, and then puts it back', T, async () => {
    await show(REPORT);
    const width = await inPage('innerWidth');
    await inPage('(main.scrollTop = 300, true)');
    await pickExport(ctx.tab, 'PDF');
    assert.ok(await toast('Preparing to print…'), 'the person does not hear that the page gets ready');
    await until(inShell, 'prints === 1', 'the dialog did not open');
    // The page is a letter sheet wide in the print, and cut at its headings: five hundred pixels, then six hundred twice.
    const css = await inShell('[...document.head.querySelectorAll("style")].map(style => style.textContent).join("")');
    assert.match(css, /@page\{size:880px 664px;margin:32px\}/);
    assert.match(css, /@media print\{#stage iframe\[data-printing\]\{width:816px!important/);
    assert.match(css, /height:1799px!important/);
    assert.deepEqual(await inPage('({ events: events.join(), nav: getComputedStyle(document.querySelector("nav")).display, tops: [...document.querySelectorAll("h2")].map(e => e.getBoundingClientRect().top + scrollY) })'), { events: 'before', nav: 'none', tops: [600, 1200] });
    assert.ok(await ctx.tab.waitFor("!document.body.innerText.includes('Preparing to print…')", 5000), 'the message stays while the dialog is open');
    await closeDialog();
    await until(inPage, "events.join() === 'before,after:true'", 'the page does not know that it was printed');
    assert.deepEqual(await inPage('({ width: innerWidth, nav: getComputedStyle(document.querySelector("nav")).display, main: main.scrollTop })'), { width, nav: 'block', main: 300 });
    assert.equal(await inShell('!!document.querySelector("iframe[data-printing]")'), false);
    assert.deepEqual(ctx.tab.problems, []);
  });

  it('the print shortcut prints the page, pressed in it or in the Shell around it', T, async () => {
    await show(REPORT);
    await focusPage();
    await ctx.tab.press('p', CTRL);
    await until(inShell, 'prints === 1', 'the key in the page prints nothing');
    await closeDialog();
    await until(inPage, "events.at(-1) === 'after:true'", 'the print is not over');
    await ctx.tab.evaluate("(document.activeElement?.blur(), document.body.tabIndex = -1, document.body.focus(), true)");
    await ctx.tab.press('p', CTRL);
    await until(inShell, 'prints === 2', 'the key in the Shell prints nothing');
    await closeDialog();
    assert.equal(await inPage('pressed'), 0, 'the browser would print too');
    assert.deepEqual(ctx.tab.problems, []);
  });

  it('says so where no print dialog opens, and leaves the shortcut to the browser from then on', T, async () => {
    await show(REPORT, { opens: false });
    await pickExport(ctx.tab, 'PDF');
    assert.ok(await toast('Couldn’t open the print dialog here. Try again from a regular browser tab.'), `the Shell says: ${await ctx.tab.evaluate('document.body.innerText')}`);
    assert.equal(await inShell('prints'), 1);
    await until(inPage, "events.join() === 'before,after:false'", 'the page stays laid out for paper');
    await focusPage();
    await ctx.tab.press('p', CTRL);
    await until(inPage, 'pressed === 1', 'the shell keeps the key');
    assert.equal(await inShell('prints'), 1);
  });

  it('a page that lists print among its own formats is printed as wide as it is', T, async () => {
    const declares = REPORT.replace('</body>', "<script>addEventListener('load', () => parent.postMessage({ __frame_chrome_report: true, snapshot: { v: 1, exports: [{ format: 'print' }, { format: 'csv' }] } }, '*'));</script></body>");
    await show(declares);
    const width = await inPage('innerWidth');
    await pickExport(ctx.tab, 'PDF');
    await until(inShell, 'prints === 1', 'the dialog did not open');
    const css = await inShell('[...document.head.querySelectorAll("style")].map(style => style.textContent).join("")');
    assert.ok(css.includes(`@page{size:${width + 64}px 664px;margin:32px}`), css.slice(-400));
    assert.equal(await inPage('innerWidth'), width);
    await closeDialog();
    await until(inPage, "events.join() === 'before,after:true'", 'the print is not over');
  });

  it("the browser's own print of the Shell shows the page alone, all of it", T, async () => {
    await show(page('p{margin:0;height:200px}', list(24, i => `<p>Entry ${i}</p>`)));
    await until(inShell, "document.documentElement.style.getPropertyValue('--page-height') === '4800px'", 'the page does not say how tall it is');
    const { data } = await ctx.tab.cdp('Page.printToPDF', { paperWidth: 8.5, paperHeight: 11, marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0 });
    const pdf = Buffer.from(data, 'base64').toString('latin1');
    // 4800 pixels on sheets of 1056.
    assert.equal([...pdf.matchAll(/\/Type\s*\/Page\b/g)].length, 5);
  });
});
