// The installed Slides editor in use: shows and their motion, artifacts live on a slide, saving, importing and the page around the deck.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { findChrome, launch } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { pickExport } from './lib/export-panel.mjs';
import { png, until } from './lib/http.mjs';
import { browserOff, install, removeTmp, skipFor, tmpDir, typePath } from './lib/target.mjs';

const EDIT = '[data-open-artifacts-mode="edit"]';
const SHOW = '[role="dialog"][aria-label="Presentation"]';
const node = at => `document.querySelector('${EDIT} [data-open-artifacts-path="${at}"]')`;
const button = name => `[...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent).trim() === ${JSON.stringify(name)})`;
const toasts = `[...document.querySelectorAll('[data-toast]')].map(el => el.textContent).join('|')`;
/** The slide of a show: not the one leaving, nor one that opens ahead. */
const onShow = id => `document.querySelector('${SHOW} [data-open-artifacts-mode="present"][data-open-artifacts-slide="${id}"]')`;
const shown = at => `document.querySelector('${SHOW} [data-open-artifacts-mode="present"] [data-open-artifacts-path="${at}"]')`;
/** How much of an element is seen, with what holds it. */
const opacity = element => `(at => { let seen = 1; for (let el = at; el; el = el.parentElement) { const s = getComputedStyle(el); seen *= s.visibility === 'hidden' ? 0 : Number(s.opacity); } return seen; })(${element})`;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const text = (words, top, more = '') => `<p ${more} style="position:absolute;left:160px;top:${top}px;width:1400px;font-size:60px">${words}</p>`;

describe('slides shows, live artifacts and saving', { skip: skipFor('slides') || browserOff || !findChrome() }, () => {
  let browser, run, mac;
  before(async () => {
    const home = tmpDir('slides-use-home');
    run = cli(install(typePath('slides')).dir, { HOME: home, OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('slides-use-state') });
    browser = await launch();
  });
  after(async () => {
    await browser?.close();
    removeTmp();
  });

  /** A deck of `slides` (the body of each) with `css` as its shared styles; `t` stops it and closes its tabs. */
  async function deckFiles(t, slides, { setup, css, title = 'Example' } = {}) {
    const root = tmpDir('slides-use');
    const project = path.join(root, 'project');
    const order = Object.keys(slides);
    fs.mkdirSync(path.join(project, 'slides'), { recursive: true });
    fs.mkdirSync(path.join(root, '_blobs'));
    const upload = (bytes, type = '.png') => {
      const id = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
      fs.writeFileSync(path.join(root, '_blobs', id + type), bytes);
      return '/_blob/' + id;
    };
    const more = setup?.({ root, project, upload }) ?? {};
    if (css) fs.writeFileSync(path.join(project, 'deck.css'), css);
    fs.writeFileSync(path.join(project, 'deck.json'), JSON.stringify({
      v: 5, lists: 'css', title, order, cover: order[0], createdOnFiles: { v: 1, at: '2026-12-19T00:00:00Z' },
      sections: {}, faces: {}, designSystems: [], ...(css && { format: { v: 1, shared: ['project/deck.css'] } }), ...more,
    }));
    const file = id => path.join(project, 'slides', id + '.html');
    const write = (id, body) => fs.writeFileSync(file(id), body.startsWith('<section ') ? body : `<section id="${id}">${body}</section>`);
    for (const [id, body] of Object.entries(slides)) write(id, typeof body === 'function' ? body(upload) : body);
    const { url } = await run.json(['open', root, '--type', 'slides', '--json']);
    const tabs = [];
    t.after(async () => {
      for (const tab of tabs) await tab.close();
      await run.run(['stop', root]);
    });
    return { root, url, write, tabs, read: id => fs.readFileSync(file(id), 'utf8') };
  }
  async function deck(t, slides, { slide = Object.keys(slides)[0], query = '', ...options } = {}) {
    const files = await deckFiles(t, slides, options);
    const open = async (at = slide) => {
      const tab = await browser.load(new URL(`index.html?lang=en${query}#slide-~${at}`, files.url).href, { ready: `!!document.querySelector('${EDIT}[data-open-artifacts-slide="${at}"]')` });
      files.tabs.push(tab);
      mac ??= await tab.evaluate("navigator.platform.includes('Mac')");
      return tab;
    };
    return { ...files, open, page: await open() };
  }

  const middle = (page, element) => page.evaluate(`(() => { const r = (${element}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  const clickOn = async (page, element, options) => page.click(...await middle(page, element), options);
  const command = (page, key, options = {}) => page.press(key, { meta: mac, ctrl: !mac, ...options });
  /** Ends typing with a click at the empty corner of the slide. */
  async function clickAway(page) {
    await page.click(...await page.evaluate(`(r => [r.right - 20, r.bottom - 20])(document.querySelector('${EDIT}').getBoundingClientRect())`));
    assert.ok(await page.waitFor('window === top && !document.activeElement.isContentEditable', 3000), 'the text stayed open');
  }
  /** Shows the deck in this window from `slide`. */
  async function show(page, slide) {
    await clickOn(page, button('Ways to present'));
    const here = `[...document.querySelectorAll('[role="menuitem"]')].find(el => el.textContent.startsWith('This window'))`;
    assert.ok(await page.waitFor(here), 'the Present menu did not open');
    await clickOn(page, here);
    assert.ok(await page.waitFor(onShow(slide)), 'the show did not open');
  }
  /** The colours of a PNG at these points of it, as if it were `width` by `height`. */
  const colours = (page, data, points, width = 1920, height = 1080) => page.evaluate(`(async () => {
    const image = new Image();
    image.src = 'data:image/png;base64,${data}';
    await image.decode();
    const canvas = Object.assign(document.createElement('canvas'), { width: ${width}, height: ${height} }), g = canvas.getContext('2d');
    g.drawImage(image, 0, 0, ${width}, ${height});
    return ${JSON.stringify(points)}.map(([x, y]) => [...g.getImageData(x, y, 1, 1).data].slice(0, 3));
  })()`);
  /** The colours of the window at these points of it. */
  async function windowColours(page, points) {
    const { data } = await page.cdp('Page.captureScreenshot', { format: 'png' });
    return colours(page, data, points, ...await page.evaluate('[innerWidth, innerHeight]'));
  }
  /** Stops what moves on the page half way. */
  const holdHalfway = page => page.evaluate(`(() => {
    const moving = document.getAnimations().filter(a => a.effect.getComputedTiming().duration > 300);
    for (const a of moving) { a.pause(); a.currentTime = a.effect.getComputedTiming().duration / 2; }
    return moving.length;
  })()`);
  /** A silent clip of two seconds. */
  async function clip() {
    const maker = await browser.load('about:blank');
    const base64 = await maker.evaluate(`(async () => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 160, height: 90 }), g = canvas.getContext('2d');
      const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: 'video/webm;codecs=vp8' }), parts = [];
      recorder.ondataavailable = event => parts.push(event.data);
      let n = 0;
      const draw = setInterval(() => { g.fillStyle = 'hsl(' + (n++ * 7) % 360 + ' 60% 50%)'; g.fillRect(0, 0, 160, 90); }, 33);
      recorder.start();
      await new Promise(done => setTimeout(done, 2000));
      await new Promise(done => { recorder.onstop = done; recorder.stop(); });
      clearInterval(draw);
      return new Promise(done => { const reader = new FileReader(); reader.onload = () => done(reader.result.split(',')[1]); reader.readAsDataURL(new Blob(parts)); });
    })()`, { timeout: 20_000 });
    await maker.close();
    return Buffer.from(base64, 'base64');
  }
  const turnsTo = async (page, slide, what = `the show is not on ${slide}`) => assert.ok(await page.waitFor(onShow(slide), 5000), what);

  describe('in a show', () => {
    it('has the slide on screen in the page once, as it opens, turns back and forth and is changed on disk', async t => {
      const moving = id => `<section id="${id}" data-transition="push"><h1 style="position:absolute;left:160px;top:100px;width:1400px">${id}</h1>${text('Point', 400, 'data-build-in="fade"')}</section>`;
      const { page, write } = await deck(t, { one: moving('one'), two: moving('two'), three: moving('three') });
      const copies = id => page.evaluate(`document.querySelectorAll('${SHOW} [data-open-artifacts-slide="${id}"]').length`);
      await show(page, 'one');
      assert.equal(await copies('one'), 1);
      for (const key of ['ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'ArrowRight']) await page.press(key);
      await turnsTo(page, 'two');
      assert.ok(await page.waitFor(`window === top && document.querySelectorAll('${SHOW} [data-open-artifacts-slide]').length === 1`, 4000), 'a slide that left stayed in the page');
      write('two', `<h1 style="position:absolute;left:160px;top:100px;width:1400px">Rewritten</h1>`);
      assert.ok(await page.waitFor(`${onShow('two')}?.textContent.includes('Rewritten')`, 8000), 'the change on disk did not reach the show');
      assert.equal(await copies('two'), 1);
      assert.deepEqual(page.problems, []);
    });

    it('picks a slide from the grid with the arrows, Home, End and Enter; Escape closes the grid alone', async t => {
      const ids = ['a', 'b', 'c', 'd', 'e'];
      const { page } = await deck(t, Object.fromEntries(ids.map(id => [id, `<h1>Slide ${id}</h1>`])));
      const grid = `document.querySelector('${SHOW} [data-presenter-grid]')`;
      const at = tile => `document.activeElement?.getAttribute('data-presenter-tile') === '${tile}'`;
      const move = async (key, tile) => {
        await page.press(key);
        assert.ok(await page.waitFor(at(tile), 3000), `${key} did not go to ${tile}`);
      };
      await show(page, 'a');
      await page.press('g');
      assert.ok(await page.waitFor(`${grid} && ${at('a')}`, 4000), 'the grid did not open on the slide on screen');
      await move('ArrowRight', 'b');
      await move('End', 'e');
      await move('ArrowLeft', 'd');
      await move('Home', 'a');
      await move('ArrowRight', 'b');
      await move('ArrowRight', 'c');
      await page.press('Enter');
      await turnsTo(page, 'c');
      assert.ok(await page.waitFor(`window === top && !${grid}`, 3000), 'the grid stayed open');
      await page.press('g');
      assert.ok(await page.waitFor(grid, 3000));
      await page.press('Escape');
      assert.ok(await page.waitFor(`window === top && !${grid}`, 3000), 'Escape did not close the grid');
      assert.ok(await page.evaluate(`!!${onShow('c')}`), 'Escape on the grid ended the show');
      assert.deepEqual(page.problems, []);
    });

    it('goes on while Escape is held down from before it, and ends at one press of its own', async t => {
      const { page } = await deck(t, { one: '<h1>One</h1>', two: '<h1>Two</h1>' });
      await show(page, 'one');
      const held = { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, autoRepeat: true };
      for (let n = 0; n < 5; n++) await page.cdp('Input.dispatchKeyEvent', held);
      await page.cdp('Input.dispatchKeyEvent', { ...held, type: 'keyUp', autoRepeat: false });
      await page.press('ArrowRight');
      await turnsTo(page, 'two', 'the held key ended the show');
      await page.press('Escape');
      assert.ok(await page.waitFor(`window === top && !document.querySelector('${SHOW}')`, 3000), 'one press did not end the show');
      assert.deepEqual(page.problems, []);
    });

    it('gives the keyboard back to the Present button once it ends, on the slide it ended at', async t => {
      const { page } = await deck(t, { one: text('One'), two: text('Two') });
      const present = button('Present');
      for (const [opened, from, key, to] of [['by the button', 'one', 'ArrowRight', 'two'], ['by its keys', 'two', 'ArrowLeft', 'one']]) {
        if (opened === 'by the button') await clickOn(page, present);
        else await command(page, 'Enter');
        await turnsTo(page, from, `no show ${opened}`);
        await page.press(key);
        await turnsTo(page, to);
        await page.press('Escape');
        assert.ok(await page.waitFor(`window === top && !document.querySelector('${SHOW}')`), 'the show did not end');
        assert.ok(await page.waitFor(`document.activeElement === ${present}`, 3000), `opened ${opened}, the keyboard is on ${await page.evaluate('document.activeElement.outerHTML.slice(0, 80)')}`);
        assert.equal(await page.evaluate(`document.querySelector('${EDIT}').getAttribute('data-open-artifacts-slide')`), to);
      }
      assert.deepEqual(page.problems, []);
    });

    it('goes on past a slide that cannot be drawn', async t => {
      const { page } = await deck(t, { one: '<h1>One</h1>', broken: '<x-embed style="position:absolute;left:0;top:0;width:900px;height:500px"><p>Broken</p></x-embed>', three: '<h1>Three</h1>' });
      await show(page, 'one');
      await page.evaluate(`(() => {
        const create = Document.prototype.createElement;
        Document.prototype.createElement = function (name, ...rest) {
          if (window.__breaks !== false && String(name).toLowerCase() === 'iframe') { window.__broke = true; throw new Error('Cannot be drawn'); }
          return create.call(this, name, ...rest);
        };
      })()`);
      await page.press('ArrowRight');
      assert.ok(await page.waitFor(`window.__broke && document.querySelector('${SHOW} [data-presenter-controls]')?.textContent.includes('2 / 3')`, 5000), 'the slide did not fail');
      await page.press('ArrowRight');
      await turnsTo(page, 'three');
      await page.press('Escape');
      assert.ok(await page.waitFor(`!!document.querySelector('${EDIT}') && !document.querySelector('${SHOW}')`, 3000), 'the editor went with the slide');
      assert.deepEqual(page.problems.filter(problem => !problem.includes('Cannot be drawn')), []);
    });

    it('opens on a phone in the show, with Edit in place of Exit, and in the editor after that', async t => {
      const { url, tabs } = await deckFiles(t, { one: '<h1>One</h1>', two: '<h1>Two</h1>' });
      const page = await browser.load('about:blank');
      tabs.push(page);
      await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, screenWidth: 390, screenHeight: 844, deviceScaleFactor: 2, mobile: true });
      const address = new URL('index.html?lang=en', url).href;
      await page.cdp('Page.navigate', { url: address });
      assert.ok(await page.waitFor(onShow('one'), 15000), 'the show did not open by itself');
      const names = `[...document.querySelectorAll('${SHOW} [data-presenter-controls] button')].map(b => (b.getAttribute('aria-label') ?? b.textContent).trim())`;
      const words = await page.evaluate(names);
      assert.ok(words.includes('Edit') && !words.some(word => word.startsWith('Exit')), words.join(', '));
      await clickOn(page, `[...document.querySelectorAll('${SHOW} [data-presenter-controls] button')].find(b => b.textContent.trim() === 'Edit')`);
      assert.ok(await page.waitFor(`!document.querySelector('${SHOW}') && document.querySelector('${EDIT}')`, 5000), 'Edit did not open the editor');
      await page.evaluate('window.__before = true');
      await page.cdp('Page.reload', {});
      assert.ok(await page.waitFor(`!window.__before && document.querySelector('${EDIT}')`, 15000), 'the editor did not come back');
      await pause(900);
      assert.equal(await page.evaluate(`!!document.querySelector('${SHOW}')`), false, 'the show opened again');
      assert.deepEqual(page.problems, []);
    });

    it('follows an object that links to another slide from the keyboard, and the keys still move the show', async t => {
      const { page } = await deck(t, { one: '<div data-href="#three" aria-label="To the end" style="position:absolute;left:200px;top:200px;width:400px;height:300px;background:#2255aa"></div>', two: '<h1>Two</h1>', three: '<h1>Three</h1>', four: '<h1>Four</h1>' });
      await show(page, 'one');
      await page.press('Tab');
      assert.ok(await page.waitFor(`document.activeElement?.closest('[data-open-artifacts-path="0"]') && ${onShow('one')}.contains(document.activeElement)`, 3000), 'Tab did not reach the object');
      await page.press('Enter');
      await turnsTo(page, 'three', 'Enter did not follow it');
      await page.press('ArrowRight');
      await turnsTo(page, 'four', 'the arrow did nothing after the link');
      await page.press('Home');
      await turnsTo(page, 'one');
      await clickOn(page, shown(0));
      await turnsTo(page, 'three', 'a click did not follow it');
      assert.deepEqual(page.problems, []);
    });

    it('plays what an object brings in when it is clicked, without turning the slide', async t => {
      const { page } = await deck(t, {
        one: '<div id="map" style="position:absolute;left:200px;top:200px;width:400px;height:300px;background:#2255aa"></div>' + text('Found', 700, 'data-build-in="fade on:map"'),
        two: '<h1>Two</h1>',
      });
      await show(page, 'one');
      assert.equal(await page.evaluate(opacity(shown(1))), 0, 'it is there before the click');
      await clickOn(page, shown(0));
      assert.ok(await page.waitFor(`${onShow('one')} && ${opacity(shown(1))} === 1`, 4000), 'the click brought nothing in');
      await page.press('ArrowRight');
      await turnsTo(page, 'two');
      assert.deepEqual(page.problems, []);
    });
  });

  describe('motion in a show', () => {
    it('brings a text in line by line, then what comes after it', async t => {
      const { page } = await deck(t, { one: text('First<br>Second<br>Third', 200, 'data-build-in="rise lines"') + text('After', 700, 'data-build-in="fade"'), two: '<h1>Two</h1>' });
      await show(page, 'one');
      const words = `(() => {
        const out = [];
        const walk = document.createTreeWalker(${onShow('one')}, NodeFilter.SHOW_TEXT);
        while (walk.nextNode()) if (walk.currentNode.data.trim() && ${opacity('walk.currentNode.parentElement')} > 0.99) out.push(walk.currentNode.data.trim());
        return out.join(' ');
      })()`;
      const steps = [''];
      steps.push('First', 'First Second', 'First Second Third', 'First Second Third After');
      for (const [n, step] of steps.entries()) {
        if (n) await page.press('ArrowRight');
        assert.ok(await page.waitFor(`${onShow('one')} && ${words} === ${JSON.stringify(step)}`, 4000), `step ${n} shows: ${await page.evaluate(words)}`);
      }
      await page.press('ArrowRight');
      await turnsTo(page, 'two');
      assert.deepEqual(page.problems, []);
    });

    it('starts a clip that waits at its place among the steps', async t => {
      const film = await clip();
      const { page } = await deck(t, {
        one: upload => text('First', 100, 'data-build-in="fade 1"') + text('Second', 800, 'data-build-in="fade 2"') +
          `<img data-video="${upload(film, '.webm')}" data-video-start="click" data-video-after="1" alt="A clip" style="position:absolute;left:480px;top:240px;width:960px;height:540px">`,
        two: '<h1>Two</h1>',
      });
      await show(page, 'one');
      const video = `${onShow('one')}?.querySelector('video')`;
      const state = `[${opacity(shown(0))} === 1, ${opacity(shown(1))} === 1, !!${video} && !${video}.paused].join()`;
      assert.ok(await page.waitFor(`${onShow('one')} && ${state} === 'false,false,false'`, 5000), await page.evaluate(state));
      for (const expected of ['true,false,false', 'true,false,true', 'true,true,true']) {
        await page.press('ArrowRight');
        assert.ok(await page.waitFor(`${onShow('one')} && ${state} === '${expected}'`, 2500), `${expected}: ${await page.evaluate(state)}`);
      }
      await page.press('ArrowRight');
      await turnsTo(page, 'two');
      assert.deepEqual(page.problems, []);
    });

    it('tells a page embedded in a slide which step the show is at', async t => {
      const heard = `<x-embed style="position:absolute;left:0;top:500px;width:800px;height:300px"><p id="said">-</p><script>addEventListener('message', event => { document.getElementById('said').textContent = 'step ' + event.data.step; });</script></x-embed>`;
      const { page } = await deck(t, { one: `<p class="fragment">First</p><p class="fragment">Second</p>${heard}`, two: '<h1>Two</h1>' }, { css: 'section { background: white; color: black; }' });
      await show(page, 'one');
      const said = `document.getElementById('said')?.textContent`;
      for (const step of ['step 0', 'step 1', 'step 2']) {
        if (step !== 'step 0') await page.press('ArrowRight');
        assert.ok(await page.waitFor(`${said} === '${step}'`, 5000), `not told of ${step}: ${await page.evaluateAll(said)}`);
      }
      await page.press('ArrowLeft');
      assert.ok(await page.waitFor(`${said} === 'step 1'`, 5000), 'not told of a step back');
      assert.deepEqual(page.problems, []);
    });

    it('fills a taller window with the slides\u2019 colours while one changes into the other', async t => {
      const slide = (id, colour, left) => `<section id="${id}" data-transition="magic" data-transition-style="magic 1500" style="background:${colour}"><h1 id="${id}-title" style="position:absolute;left:${left}px;top:400px;width:900px">${id}</h1></section>`;
      const { page } = await deck(t, { one: slide('one', '#1b5e3a', 100), two: slide('two', '#7a1f4d', 800) });
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1200, height: 860, deviceScaleFactor: 1, mobile: false });
      await show(page, 'one');
      await page.press('ArrowRight');
      assert.ok(await page.waitFor(`document.querySelectorAll('${SHOW} [data-open-artifacts-slide]').length === 2 && document.getAnimations().some(a => a.effect.getComputedTiming().duration > 300)`, 3000), 'no transition ran');
      assert.ok(await holdHalfway(page) > 0);
      const [top, edge, inside] = await windowColours(page, [[60, 4], [60, 855], [60, 200]]);
      assert.deepEqual([top, edge], [inside, inside], 'the bars show during the transition');
      assert.ok(inside[0] > 0x1b + 10 && inside[0] < 0x7a - 10, `not half way: ${inside}`);
      assert.deepEqual(page.problems, []);
    });

    it('takes a slide away with a picture of the page embedded in it', async t => {
      const { page } = await deck(t, {
        one: '<section id="one" data-transition="push"><x-embed style="position:absolute;left:200px;top:200px;width:900px;height:500px"><body style="background:#20c060"></body></x-embed></section>',
        two: '<h1>Two</h1>',
      });
      await show(page, 'one');
      await pause(1500);
      await page.press('ArrowRight');
      const left = `document.querySelector('${SHOW} [aria-hidden="true"] [data-open-artifacts-slide="one"]')`;
      assert.ok(await page.waitFor(left, 2000), 'no transition ran');
      await holdHalfway(page);
      assert.deepEqual(await page.evaluate(`[${left}.querySelectorAll('iframe').length, !!${left}.querySelector('img')?.naturalWidth]`), [0, true]);
      assert.deepEqual(page.problems, []);
    });
  });

  it('keeps the size of text side by side in a row, and shrinks what a height or a column squeezes', async t => {
    const words = ['We each buy a tool for one job, then store it for years.', 'Neighbours without the money or the space go without.', 'One shared shelf could serve all of us.'];
    const long = 'Every line of this paragraph has to find room in the box it was given. '.repeat(12);
    const { page } = await deck(t, {
      row: `<section id="row" style="display:flex;flex-direction:column;justify-content:space-between;padding:128px"><h1>Side by side</h1><div style="display:flex;gap:96px">${words.map(w => `<p style="flex:1">${w}</p>`).join('')}</div></section>`,
      tight: `<section id="tight" style="padding:128px"><div style="display:flex;gap:96px"><p style="flex:1;height:200px">${long}</p><p style="flex:1">Short</p></div></section>`,
      column: `<section id="column" style="display:flex;flex-direction:column;padding:128px"><p style="font-size:60px">${long.repeat(2)}</p></section>`,
    });
    const sizes = (id, tag = 'p') => `[...document.querySelectorAll('${EDIT}[data-open-artifacts-slide="${id}"] ${tag}')].map(el => parseFloat(getComputedStyle(el).fontSize))`;
    const at = async id => {
      await page.evaluate(`location.hash = '#slide-~${id}'`);
      assert.ok(await page.waitFor(`${sizes(id)}.length > 0`, 8000), id + ' did not open');
      await page.evaluate('document.fonts.ready.then(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))');
      return page.evaluate(sizes(id));
    };
    assert.deepEqual(await at('row'), [32, 32, 32]);
    const [squeezed, beside] = await at('tight');
    assert.ok(squeezed < 32 && squeezed >= 32 * 0.6 - 0.1, `a height of its own: ${squeezed}px`);
    assert.equal(beside, 32);
    const [filled] = await at('column');
    assert.ok(filled < 60, `a full column: ${filled}px`);
    assert.deepEqual(page.problems, []);
  });

  it("gives a table row's colour to its cells, and check finds words too close to the row's fill", async t => {
    const table = '<table><tr class="head"><th>Membership</th><th>Price</th></tr><tr><td>Household</td><td>24</td></tr></table>';
    const { page, root } = await deck(t, { cost: table }, { css: '.head{background:#17382F;color:#F6F2E7}' });
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${EDIT} th, ${EDIT} td')].map(el => getComputedStyle(el).color)`), ['rgb(246, 242, 231)', 'rgb(246, 242, 231)', 'rgb(0, 0, 0)', 'rgb(0, 0, 0)']);
    const contrast = async () => (await run.json(['check', root, '--json'])).findings.map(f => f.message).filter(m => /contrast/.test(m));
    assert.deepEqual(await contrast(), []);
    fs.writeFileSync(path.join(root, 'project/deck.css'), '.head{background:#17382F}');
    const found = await contrast();
    assert.equal(found.length, 2, JSON.stringify(found));
    assert.match(found[0], /<th> text contrast is/);
  });

  describe('in the app', () => {
    const STAGE = '[data-open-artifacts-stage]';
    const FRAME = `document.querySelector('${STAGE} iframe[data-open-artifacts-card]')`;
    let daemon, state, api, previous, downloads, budget;
    before(async () => {
      const home = tmpDir('slides-use-person');
      downloads = path.join(home, 'Downloads');
      fs.mkdirSync(downloads);
      const overrides = {
        // What is exported is saved in this person's Downloads.
        HOME: home,
        OPEN_ARTIFACTS_HOME: tmpDir('slides-use-daemon'),
        OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('slides-use-servers'),
        OPEN_ARTIFACTS_USER_TYPES: tmpDir('slides-use-types'),
        OPEN_ARTIFACTS_BROWSER: 'none',
        OPEN_ARTIFACTS_CHROME: process.env.OPEN_ARTIFACTS_CHROME,
      };
      previous = Object.fromEntries(Object.keys(overrides).map(key => [key, process.env[key]]));
      for (const [key, value] of Object.entries(overrides)) if (value !== undefined) process.env[key] = value;
      const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
      const client = await import('../packages/daemon/src/client.ts');
      api = client.api;
      daemon = await startDaemon({ port: 0, idleMs: 0, quiet: true, builtinTypesDir: path.dirname(typePath('slides')) });
      state = await client.readDaemon();
      const solid = (id, colour, body) => `<section id="${id}" style="background:${colour};color:#ffffff">${body}</section>`;
      budget = await make('Budget review', {
        red: solid('red', '#d02020', text('Totals', 100) + text('Rent', 300, 'data-build-in="fade 1"')),
        blue: solid('blue', '#2040d0', text('Costs', 100)),
        green: solid('green', '#107030', text('Next year', 100)),
      });
    });
    after(async () => {
      await daemon?.close();
      for (const [key, value] of Object.entries(previous ?? {})) value === undefined ? delete process.env[key] : (process.env[key] = value);
    });

    const rootOf = url => daemon.store.require(url.split('/').at(-1)).root;
    const slideFile = (url, id) => fs.readFileSync(path.join(rootOf(url), 'project/slides', id + '.html'), 'utf8');
    async function make(title, slides) {
      const made = await api(state, 'tools.call', {
        name: 'Artifact', arguments: { action: 'publish', type_url: 'open-artifacts://type/slides', title },
        caller: { harness: 'e2e', session: 'slides-use', workspace: tmpDir('slides-use-workspace') },
      });
      assert.equal(made.error, undefined, JSON.stringify(made.error));
      const root = rootOf(made.url);
      fs.mkdirSync(path.join(root, 'project/slides'), { recursive: true });
      fs.writeFileSync(path.join(root, 'project/deck.json'), JSON.stringify({
        v: 5, lists: 'css', title, order: Object.keys(slides), cover: Object.keys(slides)[0], sections: {}, faces: {}, designSystems: [],
        createdOnFiles: { v: 1, at: '2026-01-01T00:00:00Z' },
      }));
      for (const [id, body] of Object.entries(slides)) fs.writeFileSync(path.join(root, 'project/slides', id + '.html'), body.startsWith('<section ') ? body : `<section id="${id}">${body}</section>`);
      return made.url;
    }
    const live = (href, [x, y, w, h] = [400, 225, 1120, 630], kind = 'read') => `<div data-artifact="${href}" data-live="${kind}" style="position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px"><p>Budget review</p></div>`;
    async function open(t, url, { ready = `document.querySelector('${STAGE} ${EDIT}')`, query = '', hash = '', ...options } = {}) {
      const page = await browser.load(`${state.url}/a/${url.split('/').at(-1)}${query}${hash}`, { ready, ...options });
      t.after(() => page.close());
      mac ??= await page.evaluate("navigator.platform.includes('Mac')");
      return page;
    }
    /** What the page the expression is about answers: the shell, the deck in it or a deck in that. */
    const first = async (page, expr) => (await page.evaluateAll(expr)).find(value => value !== undefined && value !== null && value !== false);
    const inBudget = expr => `location.search.includes('open_artifacts_id=${budget.split('/').at(-1)}') && (${expr})`;
    /** Where the middle of an element of the shell or the deck in it is on the page. */
    async function middleOf(page, element) {
      assert.ok(await page.waitFor(`!!(${element})`, 8000), `not there: ${element}`);
      const inside = await first(page, `(el => { el?.scrollIntoViewIfNeeded(); const r = el?.getBoundingClientRect(); return r && [r.x + r.width / 2, r.y + r.height / 2]; })(${element})`);
      const [x, y] = await page.evaluate(`(r => r ? [r.left, r.top] : [0, 0])(document.querySelector('iframe[name="open-artifacts-shell"]')?.getBoundingClientRect())`);
      return [x + inside[0], y + inside[1]];
    }
    const press = async (page, element) => page.click(...await middleOf(page, element));
    /** Selects the live artifact on the slide, then goes into it. */
    async function goInto(page) {
      assert.ok(await page.waitFor(FRAME, 15000), 'nothing live on the slide');
      assert.ok(await page.waitFor(inBudget(`!!document.querySelector('[data-open-artifacts-slide]')`), 15000), 'its deck did not open');
      await press(page, FRAME);
      assert.ok(await page.waitFor(`${FRAME}?.style.pointerEvents === 'auto'`, 8000), 'it was not selected');
      await pause(700);
      await press(page, FRAME);
      assert.ok(await page.waitFor(`!!${FRAME} && document.activeElement === ${FRAME}`, 5000), 'the pointer did not go into it');
      assert.ok(await page.waitFor(inBudget('document.hasFocus()'), 5000), 'the keyboard did not go into it');
    }
    const thumb = n => `document.querySelectorAll('[data-open-artifacts-thumbs] [data-slide-index]')[${n}]`;
    const startShow = async page => {
      await press(page, `document.querySelector('${STAGE}')`);
      await page.press('Enter', { meta: mac, ctrl: !mac });
      assert.ok(await page.waitFor(`document.querySelector('${SHOW}')`, 8000), 'no show');
    };
    // The deck names a new slide before its file is written.
    const isWritten = (url, id) => fs.existsSync(path.join(rootOf(url), 'project/slides', id + '.html'));
    const saved = (url, id, what, message) => until(() => isWritten(url, id) && what.test(slideFile(url, id)), 8000).then(ok => assert.ok(ok, `${message}: ${isWritten(url, id) ? slideFile(url, id) : 'no file'}`));

    it('takes a picture of the slide an agent names, by its place or its id', async t => {
      const snapshot = args => api(state, 'tools.call', { name: 'Artifact', arguments: { action: 'call', url: budget, name: 'snapshot', args }, caller: { harness: 'e2e', session: 'slides-use', workspace: tmpDir('slides-use-workspace') } });
      const page = await browser.load('about:blank');
      t.after(() => page.close());
      const corners = async image => colours(page, fs.readFileSync(image).toString('base64'), [[8, 8], [1912, 8], [8, 1072], [1912, 1072]]);
      const near = (seen, colour) => seen.every(at => at.every((value, i) => Math.abs(value - colour[i]) <= 3));
      const second = await snapshot({ slide: 2 });
      assert.equal(second.error, undefined, JSON.stringify(second.error));
      assert.deepEqual([second.slide, second.position, second.count], ['blue', 2, 3]);
      assert.ok(near(await corners(second.image), [0x20, 0x40, 0xd0]), JSON.stringify(await corners(second.image)));
      const last = await snapshot({ slide: 'green', width: 960, height: 540 });
      assert.deepEqual([last.slide, last.position], ['green', 3]);
      assert.ok(near(await corners(last.image), [0x10, 0x70, 0x30]), JSON.stringify(await corners(last.image)));
      const whole = await snapshot({});
      assert.equal(whole.slide, undefined);
      assert.ok(!near(await corners(whole.image), [0xd0, 0x20, 0x20]), 'without slide: the editor, not one slide');
      for (const slide of [4, 'none']) assert.equal((await snapshot({ slide })).error?.code, 'no_page', String(slide));
    });

    it('puts an artifact found by its title on the slide, live, from the Media menu', async t => {
      const url = await make('Host', { one: text('Beside it', 60) });
      const before = slideFile(url, 'one');
      const page = await open(t, url);
      await press(page, `document.querySelector('[aria-label="Media"]')`);
      await press(page, `[...document.querySelectorAll('[role^="menuitem"]')].find(el => el.textContent.trim() === 'Artifact')`);
      assert.ok(await page.waitFor(`document.activeElement?.getAttribute('aria-label') === 'Search by title or paste a link'`, 5000), 'the search field was not ready to type in');
      await page.type('budget');
      const row = `[...document.querySelectorAll('[data-open-artifacts-artifact-picker] [role="option"]')].find(el => el.textContent.trim() === 'Budget review')`;
      assert.ok(await page.waitFor(row, 8000), 'it was not found');
      await press(page, row);
      assert.ok(await page.waitFor(inBudget(`document.body.innerText.includes('Totals')`), 15000), 'it did not open on the slide');
      await saved(url, 'one', /data-live="read"/, 'it was not saved');
      const [card] = slideFile(url, 'one').match(/<div [^>]*data-artifact=[^>]*>/);
      assert.ok(card.includes(budget.split('/').at(-1)), card);
      for (const side of ['left:\\s*400px', 'top:\\s*225px', 'width:\\s*1120px', 'height:\\s*630px']) assert.match(card, new RegExp(side));
      await page.press('z', { meta: mac, ctrl: !mac });
      assert.ok(await until(() => !slideFile(url, 'one').includes('data-artifact'), 8000), 'one undo did not take it away');
      assert.equal(slideFile(url, 'one').includes('Beside it'), before.includes('Beside it'));
      assert.deepEqual(page.problems, []);
    });

    it('gives an artifact a slide of its own from the New slide dialog, and from the one it is on', async t => {
      const url = await make('Host', { one: text('Beside it', 60) + live(budget) });
      const order = () => JSON.parse(fs.readFileSync(path.join(rootOf(url), 'project/deck.json'), 'utf8')).order;
      const whole = /<div [^>]*data-live="read"[^>]*left:\s*0(px)?;\s*top:\s*0(px)?;\s*width:\s*1920px;\s*height:\s*1080px/;
      const page = await open(t, url);
      await press(page, FRAME);
      await press(page, button('Make it a slide'));
      assert.ok(await until(() => order().length === 2, 8000), 'no new slide');
      const [, made] = order();
      await saved(url, made, whole, 'it does not fill its slide');
      await page.press('z', { meta: mac, ctrl: !mac });
      assert.ok(await until(() => order().length === 1, 8000), 'one undo did not take the slide away');
      await press(page, `document.querySelector('button[aria-label="Add slide"]')`);
      await press(page, `[...document.querySelectorAll('[role="dialog"] [role="option"]')].find(el => el.textContent.trim() === 'Artifact')`);
      assert.ok(await page.waitFor(`document.activeElement?.getAttribute('aria-label') === 'Search by title or paste a link'`, 5000), 'no search in the dialog');
      await page.type('budget');
      assert.ok(await page.waitFor(`!!document.querySelector('[data-open-artifacts-artifact-picker] [role="option"][data-highlighted]')`, 8000), 'nothing found');
      await page.press('Enter');
      assert.ok(await until(() => order().length === 2, 8000), 'no slide from the dialog');
      await saved(url, order()[1], whole, 'it does not fill the slide');
      assert.deepEqual(page.problems, []);
    });

    it('opens the title of a live artifact\u2019s cover to type in, and shows the artifact again', async t => {
      const url = await make('Host', { one: '' });
      const page = await open(t, url);
      await press(page, `document.querySelector('[aria-label="Media"]')`);
      await press(page, `[...document.querySelectorAll('[role^="menuitem"]')].find(el => el.textContent.trim() === 'Artifact')`);
      assert.ok(await page.waitFor(`document.activeElement?.getAttribute('aria-label') === 'Search by title or paste a link'`, 5000), 'no search');
      await page.type('budget');
      assert.ok(await page.waitFor(`!!document.querySelector('[data-open-artifacts-artifact-picker] [role="option"][data-highlighted]')`, 8000), 'nothing found');
      await page.press('Enter');
      const seen = `!!${FRAME}?.checkVisibility({ visibilityProperty: true, opacityProperty: true })`;
      assert.ok(await page.waitFor(seen, 15000), 'it is not live on the slide');
      await saved(url, 'one', /width:\s*1920px;\s*height:\s*1080px/, 'it does not fill an empty slide');
      await press(page, button('Edit cover'));
      assert.ok(await page.waitFor(`document.activeElement?.isContentEditable && document.activeElement.textContent === 'Artifact' && !(${seen})`, 5000), 'its title is not open');
      await page.evaluateAll('document.activeElement?.isContentEditable && getSelection().selectAllChildren(document.activeElement)');
      await page.type('Our budget');
      await page.press('Escape');
      await saved(url, 'one', /Our budget/, 'the title was not saved');
      // The title, what holds it, then the card.
      for (let n = 0; n < 2; n++) await page.press('Escape');
      assert.equal(await first(page, `!!document.querySelector('${STAGE}') && String(${seen})`), 'false', 'the artifact is back while its cover is still in hand');
      await press(page, button('Edit cover'));
      assert.ok(await page.waitFor(seen, 3000), 'the artifact did not come back');
      assert.deepEqual(page.problems, []);
    });

    it('makes a slide of a live artifact dragged off the stage between two slides of the list', async t => {
      const url = await make('Host', { one: text('Beside it', 60) + live(budget), two: text('Two', 60) });
      const order = () => JSON.parse(fs.readFileSync(path.join(rootOf(url), 'project/deck.json'), 'utf8')).order;
      const page = await open(t, url);
      const from = await middleOf(page, FRAME);
      const [x, above] = await middleOf(page, thumb(0));
      const [, below] = await middleOf(page, thumb(1));
      await page.dragMouse(from, [x, (above + below) / 2]);
      assert.ok(await until(() => order().length === 3, 8000), 'no slide of its own');
      const [one, made, two] = order();
      assert.deepEqual([one, two], ['one', 'two'], 'it is not between them');
      await saved(url, made, /data-live="read"[^>]*width:\s*1920px;\s*height:\s*1080px/, 'it does not fill its slide');
      await saved(url, 'one', /Beside it(?![\s\S]*data-artifact)/, 'it is still on the slide it came from');
      await page.press('z', { meta: mac, ctrl: !mac });
      assert.ok(await until(() => order().length === 2 && slideFile(url, 'one').includes('data-artifact'), 8000), 'one undo did not put it back');
      assert.deepEqual(page.problems, []);
    });

    it('keeps the slide a live deck is turned to in its link, as one step and without a page in the browser\u2019s history', async t => {
      const url = await make('Host', { one: text('Beside it', 60) + live(`${budget}#slide-~red`) });
      const page = await open(t, url);
      await goInto(page);
      const before = await page.evaluate('history.length');
      await page.evaluateAll(inBudget('window.kept = true'));
      const showing = id => page.waitFor(inBudget(`window.kept && document.querySelector('[data-open-artifacts-slide]')?.dataset.openArtifactsSlide === '${id}'`), 5000);
      for (const id of ['blue', 'green']) {
        for (let presses = 0; presses < 4 && !await first(page, inBudget(`document.querySelector('[data-open-artifacts-slide]')?.dataset.openArtifactsSlide === '${id}'`)); presses++) {
          await page.press('ArrowRight');
          await pause(150);
        }
        assert.ok(await showing(id), `it was not turned to ${id}`);
        await saved(url, 'one', new RegExp(`#slide-~${id}"`), 'the link did not follow');
      }
      await press(page, `document.querySelector('${STAGE} [data-open-artifacts-path="0"]')`);
      await page.press('z', { meta: mac, ctrl: !mac });
      await saved(url, 'one', /#slide-~red"/, 'one undo did not go back to the first slide');
      assert.ok(await showing('red'), 'the deck was opened again or stayed where it was');
      assert.equal(await page.evaluate('history.length'), before);
      assert.deepEqual(page.problems, []);
    });

    it('keeps the tools of a live deck away in a card too small for them', async t => {
      const url = await make('Host', { one: live(budget, [100, 200, 340, 230], 'edit') + live(budget, [500, 200, 900, 600], 'edit') });
      const page = await open(t, url);
      const frame = at => `document.querySelectorAll('${STAGE} iframe[data-open-artifacts-card="edit"]')[${at}]`;
      const tools = `[...document.querySelectorAll('[data-open-artifacts-toolbar]')].some(el => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }))`;
      const ready = small => inBudget(`document.documentElement.hasAttribute('data-slide-card-small') === ${small} && document.documentElement.dataset.slideCard`);
      for (const [at, small] of [[0, true], [1, false]]) {
        assert.ok(await page.waitFor(`${ready(small)} === 'away'`, 15000), `card ${at + 1} did not open`);
        assert.equal(await first(page, `${ready(small)} && !(${tools})`), true, 'tools with nobody in it');
        await press(page, frame(at));
        assert.ok(await page.waitFor(`${frame(at)}?.style.pointerEvents === 'auto'`, 8000), 'it was not selected');
        await pause(700);
        await press(page, frame(at));
        assert.ok(await page.waitFor(`${ready(small)} === 'active' && (${tools}) === ${!small}`, 6000), `card ${at + 1} with someone in it`);
      }
      assert.deepEqual(page.problems, []);
    });

    it('walks a show through the deck that fills a slide, opened before its turn, and back', async t => {
      const url = await make('Host', { one: text('Opening', 100), two: live(budget, [0, 0, 1920, 1080]), three: text('Closing', 100) });
      const page = await open(t, url);
      await startShow(page);
      const frame = `document.querySelector('${SHOW} iframe')`;
      assert.ok(await page.waitFor(inBudget(`!!document.querySelector('[data-open-artifacts-inline-view] [data-open-artifacts-slide]')`), 15000), 'the next slide did not open ahead');
      await page.evaluateAll(`${frame} && (${frame}.kept = true)`);
      const words = `(document.querySelector('[data-open-artifacts-inline-view]') ? [...document.querySelectorAll('[data-open-artifacts-inline-view] p[data-open-artifacts-path]')].filter(el => ${opacity('el')} > 0.99).map(el => el.textContent.trim()).join(' ') : undefined)`;
      const at = async (slide, said, how) => {
        assert.ok(await page.waitFor(`${onShow(slide)}`, 5000), `${how}: slide ${slide} is not on`);
        if (said) assert.ok(await page.waitFor(inBudget(`${words} === ${JSON.stringify(said)}`), 5000), `${how}: ${JSON.stringify(await page.evaluateAll(words))}`);
      };
      await at('one', null, 'at first');
      const places = [['two', 'Totals'], ['two', 'Totals Rent'], ['two', 'Costs'], ['two', 'Next year'], ['three', null]];
      for (const [slide, said] of places) {
        await page.press('ArrowRight');
        await at(slide, said, 'on');
        if (slide === 'two') assert.ok(await first(page, `${frame}?.kept`), 'it was opened again');
        // The deck says how many steps it has once its slide is on.
        if (said === 'Totals') await pause(300);
      }
      for (const [slide, said] of places.slice(0, -1).reverse()) {
        await page.press('ArrowLeft');
        await at(slide, said, 'back');
        if (said !== 'Costs') continue;
        await page.evaluateAll(`${frame}?.focus()`);
        assert.ok(await page.waitFor(inBudget(`!!document.querySelector('[data-open-artifacts-slide]') && document.hasFocus()`), 5000), 'the deck did not take the keyboard');
        await page.press('Escape');
        assert.ok(await page.waitFor(`document.activeElement?.matches('[data-presenter-frame]')`, 5000), 'Escape did not come back out');
      }
      await page.press('ArrowLeft');
      await at('one', null, 'back');
      assert.deepEqual(page.problems, []);
    });

    it('takes the keyboard into a live artifact on a slide of a show and out again', async t => {
      const url = await make('Host', { one: text('Beside it', 60) + live(budget), two: text('Closing', 100) });
      const page = await open(t, url);
      await startShow(page);
      const stop = `document.activeElement?.matches('[data-presenter-frame]')`;
      await page.press('Tab');
      assert.ok(await page.waitFor(stop, 5000), 'Tab did not stop at it');
      assert.equal(await first(page, `document.activeElement?.matches('[data-presenter-frame]') && document.activeElement.getAttribute('aria-label')`), 'Budget review, interact');
      assert.ok(await page.waitFor(inBudget(`!!document.querySelector('[data-open-artifacts-inline-view] [data-open-artifacts-slide]')`), 15000));
      const showing = id => inBudget(`document.hasFocus() && document.querySelector('[data-open-artifacts-slide]')?.dataset.openArtifactsSlide === '${id}'`);
      for (const [from, to] of [['red', 'blue'], ['blue', 'green']]) {
        await page.press('Enter');
        assert.ok(await page.waitFor(showing(from), 5000), 'Enter did not go into it');
        await page.press('ArrowRight');
        assert.ok(await page.waitFor(showing(to), 5000), 'the keys do not reach the deck');
        await page.press('Escape');
        assert.ok(await page.waitFor(stop, 5000), 'Escape did not come back out');
      }
      assert.ok(await first(page, `!!${onShow('one')}`), 'the show moved on');
      await page.press('ArrowRight');
      assert.ok(await page.waitFor(onShow('two'), 5000), 'the show did not go on');
      assert.deepEqual(page.problems, []);
    });

    it('steps through a deck on a slide from the keyboard once the pointer is in it', async t => {
      const url = await make('Host', { one: live(budget) });
      const words = `[...document.querySelectorAll('[data-open-artifacts-inline-view] p[data-open-artifacts-path]')].filter(el => ${opacity('el')} > 0.99).map(el => el.textContent.trim()).join(' ')`;
      const pager = name => `document.querySelector('[data-slide-pager] button[aria-label="${name}"]')`;
      const page = await open(t, url);
      const says = async (expected, how) => assert.ok(await page.waitFor(inBudget(`${words} === ${JSON.stringify(expected)}`), 5000), `${how}: ${JSON.stringify(await page.evaluateAll(inBudget(words)))}`);
      await goInto(page);
      await says('Totals Rent', 'everything shows before it is stepped through');
      for (const [key, expected] of [['ArrowRight', 'Costs'], ['ArrowRight', 'Next year'], ['ArrowLeft', 'Costs'], ['ArrowLeft', 'Totals Rent'], ['ArrowLeft', 'Totals']]) {
        await page.press(key);
        await says(expected, key);
      }
      assert.ok(await page.waitFor(inBudget(`${pager('Previous')}?.getAttribute('aria-disabled') === 'true' && !${pager('Next')}.hasAttribute('aria-disabled')`), 3000), 'the start is not marked');
      assert.ok(await first(page, inBudget(`!!${pager('Present')}`)), 'no way to present it');
      assert.deepEqual(page.problems, []);
    });

    /** Exports from the panel; answers the file, base64. */
    async function exported(page, what, type) {
      await pickExport(page, what);
      if (type === '.html') await press(page, `[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === 'Download')`);
      const name = () => fs.readdirSync(downloads).find(file => file.endsWith(type));
      assert.ok(await until(name, 30_000), `no ${type} was saved`);
      const file = path.join(downloads, name());
      await until(() => fs.statSync(file).size > 0, 5000);
      const bytes = fs.readFileSync(file);
      fs.rmSync(file);
      return bytes.toString('base64');
    }

    it('puts a picture of a live artifact, at the slide it links to, in an image of the slide', async t => {
      const url = await make('Pictures', { one: live(`${budget}#slide-~blue`) });
      const page = await open(t, url, { ready: FRAME });
      const data = await exported(page, 'Current slide as image (.png)', '.png');
      const [[r, g, b], beside] = await colours(page, data, [[960, 700], [200, 540]]);
      assert.ok(Math.abs(r - 0x20) < 12 && Math.abs(g - 0x40) < 12 && Math.abs(b - 0xd0) < 12, `not its slide: ${[r, g, b]}`);
      assert.deepEqual(beside, [255, 255, 255]);
      assert.deepEqual(page.problems, []);
    });

    it('prints a live artifact no picture can be taken of by its cover, under its present name', async t => {
      const plans = await make('Old name', { red: '<h1>Plans</h1>' });
      const draft = await make('Draft', { one: text('Beside it', 60) });
      const drawn = await open(t, draft);
      await press(drawn, `document.querySelector('[aria-label="Media"]')`);
      await press(drawn, `[...document.querySelectorAll('[role^="menuitem"]')].find(el => el.textContent.trim() === 'Artifact')`);
      assert.ok(await drawn.waitFor(`document.activeElement?.getAttribute('aria-label') === 'Search by title or paste a link'`, 5000));
      await drawn.type(plans);
      await drawn.press('Enter');
      await saved(draft, 'one', /data-live="read"/, 'it was not saved');
      // The same cover as nobody has named it.
      const url = await make('Without pictures', { one: slideFile(draft, 'one').replace(/^<section[^>]*>|<\/section>\s*$/g, '').replace('Old name', 'Artifact') });
      await api(state, 'artifacts.update', { url: plans, title: 'Plans for spring' });
      const page = await open(t, url, { ignore: [/HTTP 409: .*artifact-picture/] });
      await page.evaluateAll(`window.print = () => { window.printed = [...document.querySelectorAll('[data-print-slide]')].map(el => el.textContent); }`);
      process.env.OPEN_ARTIFACTS_CHROME = '/nowhere';
      try {
        await pickExport(page, 'Print\u2026');
        assert.ok(await page.waitFor('window.printed?.length === 1', 30_000), 'nothing was printed');
      } finally {
        if (previous.OPEN_ARTIFACTS_CHROME === undefined) delete process.env.OPEN_ARTIFACTS_CHROME;
        else process.env.OPEN_ARTIFACTS_CHROME = previous.OPEN_ARTIFACTS_CHROME;
      }
      const [printed] = await first(page, 'window.printed');
      assert.match(printed, /Plans for spring/);
      assert.doesNotMatch(printed, /Old name|Artifact\b/);
      assert.deepEqual([...page.problems, ...drawn.problems], []);
    });

    it('leaves the sample words nobody changed out of a show and of an exported page', async t => {
      const url = await make('Plans', {
        start: '<h2 data-starter="Heading">Heading</h2><ul data-starter="First point|Second point|Third point"><li>Rent goes up</li><li>Second point</li><li>Third point</li></ul>',
      });
      const page = await open(t, url);
      const words = at => `[...document.querySelectorAll('${at} [data-open-artifacts-path]')].map(el => el.innerText.trim()).filter(Boolean).join('|')`;
      const canvas = await first(page, `document.querySelector('${EDIT}') && ${words(EDIT)}`);
      for (const line of ['Heading', 'Rent goes up', 'Second point', 'Third point']) assert.ok(canvas.includes(line), canvas);
      assert.deepEqual(await first(page, `document.querySelector('${EDIT}') && [...document.querySelectorAll('${EDIT} [data-open-artifacts-hint]')].map(el => el.textContent)`), ['Heading', 'Second point', 'Third point']);
      await startShow(page);
      const seen = await first(page, `document.querySelector('${SHOW}') && document.querySelector('${SHOW} [data-open-artifacts-slide]').innerText`);
      assert.match(seen, /Rent goes up/);
      assert.doesNotMatch(seen, /Heading|Second point|Third point/);
      await page.press('Escape');
      const html = Buffer.from(await exported(page, 'Web page (.html)', '.html'), 'base64').toString();
      const file = path.join(tmpDir('slides-use-html'), 'plans.html');
      fs.writeFileSync(file, html);
      const player = await browser.load(pathToFileURL(file).href, { ready: `document.querySelector('.open-artifacts-on')` });
      t.after(() => player.close());
      const page1 = await player.evaluate('document.body.innerText');
      assert.match(page1, /Rent goes up/);
      assert.doesNotMatch(page1, /Heading|Second point|Third point/);
      assert.deepEqual(page.problems, []);
    });
  });

  describe('saving', () => {
    const heading = (words, more = '') => `<h1 id="plan" style="position:absolute;left:160px;top:200px;width:1200px;font-size:80px">${words}</h1>${more}`;
    /** Writes `words` over a text, and clicks away from it. */
    async function retype(page, at, words) {
      await page.clickTimes(...await middle(page, node(at)), 2);
      assert.ok(await page.waitFor('document.activeElement.isContentEditable', 3000), 'the text did not open');
      await page.evaluate('getSelection().selectAllChildren(document.activeElement)');
      await page.type(words);
      await clickAway(page);
    }
    /** Has `answer(send, input, init, n)` answer the page's saves; `n` counts them from 1. */
    const answerSaves = (page, answer) => page.evaluate(`(() => {
      const send = window.fetch.bind(window), answer = ${answer};
      window.saves = 0;
      window.fetch = (input, init) => String(input.url ?? input).includes('/_api/publish') ? answer(() => send(input, init), ++window.saves) : send(input, init);
    })()`);

    it('keeps your words where someone else changed the same text at that moment, says so, and undo gives theirs', async t => {
      const { page, read, write } = await deck(t, { one: heading('Plan', text('Costs', 600)) });
      await answerSaves(page, `(send, n) => n === 1 ? new Promise(done => { window.letGo = done; }).then(send) : send()`);
      await retype(page, '0', 'Mine');
      assert.ok(await page.waitFor(`typeof window.letGo === 'function'`, 5000), 'nothing was saved');
      write('one', heading('Theirs', text('Costs and rent', 600)));
      await page.evaluate('window.letGo()');
      assert.ok(await page.waitFor(`${toasts}.includes('yours was kept')`, 8000), await page.evaluate(toasts));
      assert.ok(await until(() => read('one').includes('Mine') && read('one').includes('Costs and rent')), read('one'));
      assert.equal(await page.evaluate(`${node('0')}.textContent`), 'Mine');
      assert.ok(await page.evaluate(`!(${button('Keep mine')}) && !(${button('Use theirs')})`), 'it asks which version to keep');
      await command(page, 'z');
      assert.ok(await page.waitFor(`${node('0')}.textContent === 'Theirs'`, 3000), await page.evaluate(`${node('0')}.textContent`));
      assert.ok(await until(() => read('one').includes('Theirs') && read('one').includes('Costs and rent')), read('one'));
      assert.deepEqual(page.problems.filter(problem => !/HTTP 409: .*publish/.test(problem)), []);
    });

    it('goes on saving when the answer to a save is lost', async t => {
      const { page, read } = await deck(t, { one: heading('Plan', text('Costs', 600)) });
      await answerSaves(page, `(send, n) => n === 1 ? send().then(() => { throw new TypeError('Failed to fetch'); }) : send()`);
      await retype(page, '0', 'First words');
      assert.ok(await until(() => read('one').includes('First words')), read('one'));
      // The words are on disk before the page hears that the answer is lost. Its notice then takes a row above the slide, which moves the text down.
      assert.ok(await page.waitFor(`[...document.querySelectorAll('[role="status"]')].some(el => el.textContent.includes('The server is unreachable'))`, 5000), 'nothing says that the save failed');
      await retype(page, '1', 'Last words');
      assert.ok(await until(() => read('one').includes('First words') && read('one').includes('Last words'), 15_000), read('one'));
      assert.ok(await page.waitFor(`window.saves >= 2`));
      assert.doesNotMatch(await page.evaluate('document.body.innerText'), /changed by someone else|which version/i);
      assert.doesNotMatch(await page.evaluate(toasts), /changed|Merged/);
      assert.deepEqual(page.problems.filter(problem => !/HTTP 409: .*publish/.test(problem)), []);
    });

    it('keeps saying the deck could not be opened while it tries again, then puts the keyboard on the slide', async t => {
      const { url, tabs } = await deckFiles(t, { one: heading('Plan'), two: heading('Costs') });
      const page = await browser.load(new URL('index.html?lang=en', url).href, {
        beforeLoad: `(() => {
          const send = window.fetch.bind(window);
          window.fetch = (input, init) => !String(input.url ?? input).includes('two.html') || window.opened ? send(input, init)
            : window.asking ? window.asking.then(() => { window.opened = true; return send(input, init); }) : Promise.resolve(new Response('{}', { status: 403 }));
        })()`,
        ready: `!!(${button('Try again')})`,
      });
      tabs.push(page);
      const said = `document.body.innerText.includes('This presentation could not be opened')`;
      assert.ok(await page.evaluate(said));
      await page.evaluate('window.asking = new Promise(done => { window.answer = done; }), 0');
      await page.evaluate(`${button('Try again')}.focus()`);
      await page.press('Enter');
      assert.ok(await page.waitFor(`${button('Try again')}?.getAttribute('aria-disabled') === 'true'`, 3000), 'nothing shows that it tries again');
      assert.ok(await page.evaluate(`${said} && document.activeElement === ${button('Try again')}`), 'the message or the button left while it tries');
      await page.evaluate('window.answer()');
      assert.ok(await page.waitFor(`!!document.querySelector('${EDIT}')`, 8000), 'the deck did not open');
      assert.ok(await page.waitFor(`!!document.activeElement.closest('[data-open-artifacts-stage]')`, 3000), await page.evaluate('document.activeElement.outerHTML.slice(0, 200)'));
      await page.press('ArrowRight');
      assert.ok(await page.waitFor(`document.querySelector('${EDIT}[data-open-artifacts-slide="two"]')`, 3000), 'the arrows do not turn the slides');
      assert.deepEqual(page.problems, []);
    });
  });

  describe('importing', () => {
    /** A PDF of `count` pages, base64. */
    async function pages(count) {
      const tab = await browser.load('about:blank');
      await tab.evaluate(`document.body.innerHTML = Array.from({ length: ${count} }, (_, i) => '<p style="break-after:page">Section ' + (i + 1) + '</p>').join('')`);
      const { data } = await tab.cdp('Page.printToPDF', { pageRanges: `1-${count}` });
      await tab.close();
      return data;
    }
    const PICKER = 'input[type="file"][accept*=".pdf"]';
    const choose = (page, data, name) => page.evaluate(`(() => {
      const input = document.querySelector('${PICKER}'), transfer = new DataTransfer();
      transfer.items.add(new File([Uint8Array.from(atob('${data}'), c => c.charCodeAt(0))], '${name}'));
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);

    it('goes on with an import by itself when the connection is back within seconds', async t => {
      const { root, url, tabs } = await deckFiles(t, {});
      const page = await browser.load(new URL('index.html?lang=en', url).href, { ready: `!!document.querySelector('${PICKER}')` });
      tabs.push(page);
      const index = () => JSON.parse(fs.readFileSync(path.join(root, 'project/deck.json'), 'utf8'));
      await page.evaluate(`(() => {
        const send = window.fetch.bind(window);
        window.saves = 0;
        window.fetch = (input, init) => String(input.url ?? input).includes('/_api/publish') && [2, 3].includes(++window.saves) ? Promise.reject(new TypeError('Failed to fetch')) : send(input, init);
        window.asked = false;
        new MutationObserver(() => { window.asked ||= /Import the rest|Couldn\u2019t import/.test(document.body.innerText); }).observe(document.body, { childList: true, subtree: true });
      })()`);
      await choose(page, await pages(10), 'report.pdf');
      assert.ok(await until(() => index().order.length === 10 && !index().importing, 20_000), JSON.stringify(index()));
      // One save writes the deck's index and its slides, one file after another.
      assert.ok(await until(() => fs.existsSync(path.join(root, 'project/slides/slide-10.html'))), 'the last slide has no file');
      assert.deepEqual(index().order, Array.from({ length: 10 }, (_, i) => `slide-${i + 1}`));
      assert.match(fs.readFileSync(path.join(root, 'project/slides/slide-10.html'), 'utf8'), /Section 10/);
      assert.ok(await page.evaluate('window.saves') >= 4, 'the connection was never away');
      assert.equal(await page.evaluate('window.asked'), false, 'it asked for the file again');
      assert.deepEqual(page.problems, []);
    });
  });

  describe('on the slide', () => {
    it('types over sample words from a double-click, and over the word clicked in a sample line left of a changed list', async t => {
      const box = top => `style="position:absolute;left:160px;top:${top}px;width:1200px;font-size:80px"`;
      const { page, read } = await deck(t, {
        one: `<h2 data-starter="Your heading" ${box(100)}>Your heading</h2>` +
          `<ul data-starter="First point|Second point|Third point" ${box(400)}><li>Rent</li><li>Second point</li><li>Third point</li></ul>`,
      });
      const hints = `[...document.querySelectorAll('${EDIT} [data-open-artifacts-hint]')].map(el => el.textContent)`;
      assert.deepEqual(await page.evaluate(hints), ['Your heading', 'Second point', 'Third point']);
      /** Double-clicks the middle of these letters of a text, types `words` and clicks away. */
      const typeOver = async (element, [from, to], selected, words) => {
        await page.clickTimes(...await page.evaluate(`(() => {
          const text = document.createTreeWalker(${element}, NodeFilter.SHOW_TEXT).nextNode(), range = document.createRange();
          range.setStart(text, ${from}); range.setEnd(text, ${to});
          const r = range.getBoundingClientRect();
          return [r.x + r.width / 2, r.y + r.height / 2];
        })()`), 2);
        assert.ok(await page.waitFor('document.activeElement.isContentEditable', 3000), 'the text did not open');
        assert.equal(await page.evaluate('getSelection().toString().trim()'), selected);
        await page.type(words);
        await clickAway(page);
      };
      await typeOver(node('0'), [5, 12], 'Your heading', 'Costs');
      await typeOver(`document.querySelectorAll('${EDIT} li')[1]`, [7, 12], 'point', 'year of rent');
      assert.ok(await until(() => />Costs<\/h2>/.test(read('one')) && /<li>Second year of rent<\/li>/.test(read('one'))), read('one'));
      assert.deepEqual(await page.evaluate(hints), ['Third point']);
      assert.deepEqual(page.problems, []);
    });

    it('adds a slide at Ctrl+M without a dialog, once while it is held, with what was being typed kept', async t => {
      const { root, page, read } = await deck(t, { one: text('Costs', 300), two: text('Rent', 300) });
      const order = () => JSON.parse(fs.readFileSync(path.join(root, 'project/deck.json'), 'utf8')).order;
      const key = { key: 'm', code: 'KeyM', windowsVirtualKeyCode: 77, modifiers: 2 };
      const hint = `document.getElementById(${button('Add slide')}?.getAttribute('aria-describedby'))?.textContent`;
      assert.ok(await page.waitFor(`/(Control|Ctrl)\\W*M\\b/.test(${hint})`, 3000), `its button names other keys: ${await page.evaluate(hint)}`);
      await page.clickTimes(...await middle(page, node('0')), 2);
      assert.ok(await page.waitFor('document.activeElement.isContentEditable', 3000));
      await page.evaluate('getSelection().selectAllChildren(document.activeElement)');
      await page.type('Costs so far');
      await page.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key });
      for (let n = 0; n < 4; n++) await page.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key, autoRepeat: true });
      await page.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
      assert.ok(await until(() => order().length === 3), JSON.stringify(order()));
      assert.equal(await page.evaluate(`!!document.querySelector('[role="dialog"]')`), false, 'a dialog opened');
      assert.deepEqual([order()[0], order()[2]], ['one', 'two']);
      assert.ok(await page.waitFor(`document.querySelector('${EDIT}').getAttribute('data-open-artifacts-slide') === '${order()[1]}'`), 'the new slide is not shown');
      assert.ok(await until(() => read('one').includes('Costs so far')), read('one'));
      await command(page, 'z');
      assert.ok(await until(() => order().length === 2), 'one undo did not take the slide away');
      assert.ok(read('one').includes('Costs so far'), read('one'));
      assert.deepEqual(page.problems, []);
    });

    it('fills a coloured shape with the picture pasted after Paste to replace, its frame and corners kept', async t => {
      const { page, read } = await deck(t, {
        one: '<div style="position:absolute;left:300px;top:200px;width:800px;height:300px;background:#cc3333;border-radius:24px"></div>' + text('Costs', 700),
      });
      await clickOn(page, node('0'));
      assert.ok(await page.waitFor(`document.querySelectorAll('[data-resize-handle]').length > 0`), 'the shape was not selected');
      await command(page, 'r', { shift: true });
      assert.ok(await page.waitFor(`${toasts}.includes('to replace what\u2019s selected')`), await page.evaluate(toasts));
      await page.evaluate(`(() => {
        const data = new DataTransfer();
        data.items.add(new File([Uint8Array.from(atob('${png([20, 90, 200], { width: 64, height: 40 }).toString('base64')}'), c => c.charCodeAt(0))], 'chart.png', { type: 'image/png' }));
        (document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
      })()`);
      assert.ok(await until(() => /<img /.test(read('one'))), read('one'));
      const image = read('one').match(/<img [^>]*>/)[0];
      for (const part of ['left:300px', 'top:200px', 'width:800px', 'height:300px', 'object-fit:cover', 'border-radius:24px']) assert.ok(image.includes(part), image);
      assert.doesNotMatch(read('one'), /#cc3333/);
      assert.ok(await page.waitFor(`${node('0')}?.querySelector('img')?.naturalWidth === 64`, 5000), 'the picture is not drawn');
      await command(page, 'z');
      assert.ok(await until(() => /#cc3333/.test(read('one')) && !/<img /.test(read('one'))), read('one'));
      assert.deepEqual(page.problems, []);
    });
  });
});
