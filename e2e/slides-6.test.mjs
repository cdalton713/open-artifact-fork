// Working with the elements of a slide in the installed Slides editor: pointer gestures, touch, diagrams, copying,
// layers, the thumbnails and their menus, and where the keyboard goes when a menu or a dialog closes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { crashes, findChrome, launch } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { png, until } from './lib/http.mjs';
import { browserOff, install, removeTmp, skipFor, tmpDir, typePath } from './lib/target.mjs';

const EDIT = '[data-open-artifacts-mode="edit"]';
const PANEL = `document.querySelector('[data-open-artifacts-properties]')`;
const FORMAT = `document.querySelector('[data-open-artifacts-format-bar]')`;
const node = at => `document.querySelector('${EDIT} [data-open-artifacts-path="${at}"]')`;
const named = (list, name) => `[...document.querySelectorAll('${list}')].find(el => (el.getAttribute('aria-label') ?? el.textContent).trim() === ${JSON.stringify(name)})`;
const button = name => named('button', name);
const menuItem = label => `[...document.querySelectorAll('[role^="menuitem"]')].find(el => el.textContent.trim().startsWith(${JSON.stringify(label)}))`;
const menuRows = `[...([...document.querySelectorAll('[role="menu"]')].at(-1)?.querySelectorAll('[role^="menuitem"], [role="separator"]') ?? [])].map(el => el.getAttribute('role') === 'separator' ? '-' : el.textContent.trim())`;
/** What a row of a menu says without its keys. */
const plain = text => text.replace(/[⌘⇧⌥⌃⌫⌦].*|(Ctrl|Shift|Alt)\+.*|(?<=\w)(Delete|Backspace)$/, '').trim();
const menuGone = `window === top && !document.querySelector('[role="menu"]')`;
const thumb = id => `document.querySelector('[data-open-artifacts-thumbs] [data-slide-id="${id}"]')`;
const thumbPicture = id => `${thumb(id)}.querySelector('[data-thumb-box]')`;
const handle = id => `document.querySelector('[data-resize-handle="${id}"]')`;
const corner = id => `document.querySelector('[data-multi-resize-handle="${id}"]')`;
const cropping = `document.querySelector('[data-picture-crop]')`;
const layer = text => `[...document.querySelectorAll('[role="treeitem"]')].find(el => el.textContent.includes(${JSON.stringify(text)}))`;
const steps = `[...document.querySelectorAll('[data-step]')]`;
const stepTexts = `${steps}.map(el => el.value).join('|')`;
const typing = `document.querySelector('[data-open-artifacts-editing]')`;
const toasts = `[...document.querySelectorAll('[data-toast]')].map(el => el.textContent).join('|')`;
const notes = `document.querySelector('[data-speaker-notes]')`;
const selectedCount = `[...(document.querySelector('[data-open-artifacts-overlay]')?.children ?? [])].filter(el => el.classList.contains('border-accent')).length`;
const focused = `(() => { const el = document.activeElement; return el.tagName + ' ' + (el.getAttribute('aria-label') ?? el.getAttribute('data-step') ?? el.textContent.trim().slice(0, 40)); })()`;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const near = (a, b, by = 1.5) => a.length === b.length && a.every((n, i) => Math.abs(n - b[i]) <= by);

const box = (left, top, width, height, color = '#ccddee', more = '') =>
  `<div style="position:absolute;left:${left}px;top:${top}px;width:${width}px;height:${height}px;background:${color}${more}"></div>`;
const words = (left, top, width, text, more = '') =>
  `<p style="position:absolute;left:${left}px;top:${top}px;width:${width}px;font-size:40px;margin:0${more}">${text}</p>`;
const heading = text => `<h1 style="position:absolute;left:100px;top:100px;width:700px">${text}</h1>`;

describe('slides objects on the stage', { skip: skipFor('slides') || browserOff || !findChrome() }, () => {
  let browser, run, mac;
  before(async () => {
    const home = tmpDir('slides-objects-home');
    run = cli(install(typePath('slides')).dir, { HOME: home, OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('slides-objects-state') });
    browser = await launch();
  });
  after(async () => {
    await browser?.close();
    removeTmp();
  });

  /**
   * A deck of `slides` (the body of each, or a function of `upload` that answers them) in a tab of its own; `t` closes
   * it. `index` is added to deck.json, `phone` is the size of a touch screen to open it on.
   */
  async function deck(t, slides, { index = {}, phone } = {}) {
    const root = tmpDir('slides-objects');
    const project = path.join(root, 'project');
    fs.mkdirSync(path.join(project, 'slides'), { recursive: true });
    fs.mkdirSync(path.join(root, '_blobs'));
    const upload = (rgb, size) => {
      const bytes = png(rgb, size);
      const id = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
      fs.writeFileSync(path.join(root, '_blobs', id + '.png'), bytes);
      return '/_blob/' + id;
    };
    if (typeof slides === 'function') slides = slides(upload);
    const deckFile = path.join(project, 'deck.json');
    const first = Object.keys(slides)[0];
    fs.writeFileSync(deckFile, JSON.stringify({
      v: 5, lists: 'css', title: 'Example', order: Object.keys(slides), cover: first, createdOnFiles: { v: 1, at: '2026-12-19T00:00:00Z' },
      sections: {}, faces: {}, designSystems: [], ...index,
    }));
    const file = id => path.join(project, 'slides', id + '.html');
    for (const [id, body] of Object.entries(slides)) fs.writeFileSync(file(id), `<section id="${id}">${body}</section>`);
    const { url } = await run.json(['open', root, '--type', 'slides', '--json']);
    const ready = `!!document.querySelector('${EDIT}[data-open-artifacts-slide="${first}"]')`;
    const page = await browser.load(new URL(`index.html?lang=en#slide-~${first}`, url).href, { ready });
    t.after(async () => {
      await page.close();
      await run.run(['stop', root]);
    });
    mac ??= await page.evaluate("navigator.platform.includes('Mac')");
    const MOD = mac ? { meta: true } : { ctrl: true };

    const rect = el => page.evaluate(`(() => { const r = (${el}).getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })()`);
    const middle = async el => { const [x, y, width, height] = await rect(el); return [x + width / 2, y + height / 2]; };
    const stage = () => rect(`document.querySelector('${EDIT}')`);
    const slideWidth = index.size === '9:16' ? 1080 : 1920;
    /** Where a point of the slide is in the window. */
    const at = async (x, y) => { const [left, top, width] = await stage(); return [left + x * width / slideWidth, top + y * width / slideWidth]; };
    /** The box of an element in pixels of the slide. */
    const boxOf = async spot => {
      const [left, top, width] = await stage();
      const [x, y, w, h] = await rect(node(spot));
      return [x - left, y - top, w, h].map(n => n * slideWidth / width);
    };
    const click = async (el, options) => page.click(...await middle(el), options);
    const command = (key, options = {}) => page.press(key, { ...MOD, ...options });
    const read = id => fs.readFileSync(file(id), 'utf8');
    const saved = async (id, test) => assert.ok(await until(() => test(read(id)), 6000), read(id));
    const sees = async (expr, message, ms = 5000) => assert.ok(await page.waitFor(expr, ms), message ?? expr);
    const select = async (...spots) => {
      for (const [n, spot] of spots.entries()) {
        await click(node(spot), n ? { shift: true } : {});
        await sees(`${selectedCount} === ${n + 1}`, 'not selected: ' + spot);
      }
      // A press this soon would count as the second of a double click.
      await pause(600);
    };
    const clear = async () => {
      await page.evaluate('document.activeElement?.blur()');
      for (let n = 0; n < 2; n++) await page.press('Escape');
      await sees(`window === top && ${selectedCount} === 0`);
    };
    const go = async id => {
      await page.evaluate(`location.hash = '#slide-~${id}'`);
      await sees(`document.querySelector('${EDIT}')?.dataset.openArtifactsSlide === '${id}'`);
      await pause(200);
    };
    const current = () => page.evaluate(`document.querySelector('${EDIT}')?.dataset.openArtifactsSlide`);
    const menuOf = async el => {
      await page.rightClick(...await middle(el));
      await sees(`!!document.querySelector('[role="menu"]')`, 'no menu');
      await pause(200);
      return page.evaluate(menuRows);
    };
    const choose = async (...labels) => {
      for (const label of labels) {
        await sees(`!!${menuItem(label)}`, 'no row ' + label);
        await click(menuItem(label));
      }
    };
    const view = async label => {
      await click(button('View'));
      await choose(label);
      await page.press('Escape');
      await sees(menuGone);
    };
    const pressed = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
    let spot = [0, 0], down = false;
    const send = (type, [x, y], keys) => page.cdp('Input.dispatchMouseEvent', {
      type, x, y, button: down || type !== 'mouseMoved' ? 'left' : 'none', buttons: down ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1,
      modifiers: Object.keys(pressed).reduce((sum, key) => sum | (keys?.[key] ? pressed[key] : 0), 0),
    });
    const mouse = {
      async down(point, keys) {
        await send('mouseMoved', point, keys);
        down = true;
        spot = point;
        await send('mousePressed', point, keys);
      },
      async to(point, keys) {
        for (let n = 1; n <= 8; n++) {
          await send('mouseMoved', spot.map((v, i) => v + (point[i] - v) * n / 8), keys);
          await pause(12);
        }
        spot = point;
      },
      async up(keys) {
        down = false;
        await send('mouseReleased', spot, keys);
      },
      /** Presses at `from` and lets go `dx`, `dy` further on, lined up with nothing. */
      async drag(from, dx, dy, keys = {}) {
        await mouse.down(from, keys);
        await mouse.to([from[0] + dx, from[1] + dy], { ...MOD, ...keys });
        await mouse.up({ ...MOD, ...keys });
      },
    };
    const touch = (type, ...points) => page.cdp('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
    const tap = async point => { await touch('touchStart', point); await pause(30); await touch('touchEnd'); };
    /** Two fingers put down at `a` and `b` and spread to `a2` and `b2`, still down. */
    const spread = async (a, b, a2, b2) => {
      for (let n = 1; n <= 8; n++) {
        await touch('touchMove', ...[[a, a2], [b, b2]].map(([from, to]) => from.map((v, i) => v + (to[i] - v) * n / 8)));
        await pause(16);
      }
    };
    if (phone) {
      const [width, height] = phone;
      await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      await page.cdp('Emulation.setDeviceMetricsOverride', { width, height, screenWidth: width, screenHeight: height, deviceScaleFactor: 2, mobile: true });
      await page.evaluate('window.beforeReload = true');
      await page.cdp('Page.reload');
      await sees(`window === top && !window.beforeReload && ${ready}`);
      await pause(500);
    }
    return {
      page, root, read, saved, sees, rect, middle, at, boxOf, stage, click, command, select, clear, go, current, menuOf, choose, view, mouse, touch, tap, spread, MOD,
      order: () => JSON.parse(fs.readFileSync(deckFile, 'utf8')).order.join(' '), deckFile,
      zoom: async () => (await stage())[2] / slideWidth * 100,
      /** Copy, cut or paste as the browser sends it to what has focus; a copy answers what went to the clipboard. */
      clipboard: (kind, data = {}) => page.evaluate(`(() => {
        const data = new DataTransfer();
        for (const [type, text] of Object.entries(${JSON.stringify(data)})) data.setData(type, text);
        (document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent('${kind}', { bubbles: true, cancelable: true, clipboardData: data }));
        return Object.fromEntries([...data.types].map(type => [type, data.getData(type)]));
      })()`),
    };
  }

  // Selecting and dragging

  it('moves a painted card past the others in its row and leaves the lines between them where they were', async t => {
    const card = name => `<div style="flex:1;height:200px;background:#ccddee;padding:20px"><p style="font-size:32px">Card ${name}</p></div>`;
    const rule = '<hr style="width:3px;height:160px;background:#999">';
    const d = await deck(t, { start: `<div style="position:absolute;left:100px;top:200px;width:1700px;display:flex;gap:30px;align-items:center">${card('A')}${rule}${card('B')}${rule}${card('C')}</div>` });
    const lines = async () => [...await d.rect(node('0.1')), ...await d.rect(node('0.3'))];
    const before = await lines();
    const [x, y, , height] = await d.rect(node('0.0'));
    const [last] = await d.rect(node('0.4'));
    await d.page.click(x + 20, y + height - 10);
    await d.sees(`${selectedCount} === 1`);
    await pause(600);
    await d.mouse.down([x + 20, y + height - 10]);
    await d.mouse.to([last + 40, y + height - 10]);
    await d.mouse.up();
    await d.saved('start', html => html.match(/Card \w|<hr/g).join(' ') === 'Card B <hr Card C <hr Card A');
    assert.ok(near(await lines(), before), String([before, await lines()]));
    await d.command('z');
    await d.saved('start', html => html.match(/Card \w/g).join(' ') === 'Card A Card B Card C');
    assert.deepEqual(await crashes(d.page), []);
  });

  it('turns a drag into a copy when Alt goes down half way, and one undo takes the copy back', async t => {
    const d = await deck(t, { start: box(300, 300, 200, 200) });
    await d.select('0');
    const from = await d.middle(node('0'));
    await d.mouse.down(from);
    await d.mouse.to([from[0] + 120, from[1] + 90]);
    await d.page.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: 1 });
    await d.mouse.to([from[0] + 200, from[1] + 150], { alt: true });
    await d.mouse.up({ alt: true });
    await d.page.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18 });
    await d.saved('start', html => html.match(/<div/g).length === 2);
    assert.ok(near(await d.boxOf('0'), [300, 300, 200, 200]), String(await d.boxOf('0')));
    await d.command('z');
    await d.saved('start', html => html.match(/<div/g).length === 1);
    assert.ok(near(await d.boxOf('0'), [300, 300, 200, 200]), String(await d.boxOf('0')));
    assert.deepEqual(await crashes(d.page), []);
  });

  // Regression: the press went to what lay on top, or started a new selection, and the selected element stayed.
  it('drags what is selected from under something that lies on it', async t => {
    const d = await deck(t, { start: box(300, 300, 900, 500) + box(500, 400, 200, 200, '#996633') });
    await d.page.click(...await d.at(400, 700));
    await d.sees(`${selectedCount} === 1`);
    await pause(600);
    await d.mouse.drag(await d.middle(node('1')), 0, 60);
    await d.saved('start', html => !html.includes('top:300px') && html.includes('top:400px'));
    await d.command('z');
    await d.saved('start', html => html.includes('top:300px'));
    await d.select('1');
    await d.mouse.drag(await d.middle(node('1')), 0, 60);
    await d.saved('start', html => html.includes('top:300px') && !html.includes('top:400px'));
    assert.deepEqual(await crashes(d.page), []);
  });

  // Regression: the others stayed selected after the click, and a drag with Shift held moved nothing.
  it('leaves one of several elements selected after a click on it, and moves them all when dragged with Shift', async t => {
    const d = await deck(t, { start: box(300, 300, 300, 200) + box(900, 300, 300, 200, '#eeddcc') });
    await d.select('0', '1');
    await d.click(node('0'));
    await d.sees(`${selectedCount} === 1`, 'the other element is still selected');
    await d.clear();
    await d.select('0', '1');
    await d.mouse.drag(await d.middle(node('0')), 0, 60, { shift: true });
    await d.saved('start', html => !html.includes('top:300px'));
    assert.deepEqual(new Set(d.read('start').match(/top:[\d.]+px/g)).size, 1, d.read('start'));
    assert.equal(await d.page.evaluate(selectedCount), 2);
    assert.deepEqual(await crashes(d.page), []);
  });

  it('selects the title through an empty text box that lies over it', async t => {
    const d = await deck(t, { start: '<h1 style="position:absolute;left:200px;top:200px;width:900px;font-size:90px">The headline</h1>' + words(150, 150, 1000, '', ';height:300px') });
    const [x, , , height] = await d.rect(node('0'));
    await d.page.click(x + 30, (await d.middle(node('0')))[1]);
    await d.sees(`${selectedCount} === 1`);
    await d.page.press('Delete');
    await d.saved('start', html => !html.includes('The headline') && html.includes('<p'));
    assert.ok(height > 0);
    assert.deepEqual(await crashes(d.page), []);
  });

  it('opens the words of a drawing for typing and keeps the rest of it drawn', async t => {
    const d = await deck(t, { start: '<svg style="position:absolute;left:300px;top:200px;width:900px;height:500px" viewBox="0 0 900 500"><rect width="300" height="200" fill="#ffcc99"/><circle cx="600" cy="120" r="100" fill="#99ccff"/><text x="40" y="400" font-size="60" fill="#222222">Drawn words</text></svg>' });
    const [x, y, width] = await d.rect(node('0'));
    await d.page.clickTimes(x + 100 * width / 900, y + 385 * width / 900, 2);
    await d.sees(`${typing}?.textContent === 'Drawn words'`, 'the words did not open');
    await d.page.press('End');
    await d.page.type('!');
    await d.page.press('Escape');
    await d.saved('start', html => /<p[^>]*>Drawn words!<\/p>/.test(html));
    assert.match(d.read('start'), /<rect[^>]*fill="#ffcc99"[\s\S]*<circle[^>]*fill="#99ccff"/);
    assert.doesNotMatch(d.read('start'), /<text/);
    assert.deepEqual(await crashes(d.page), []);
  });

  it('straightens a connector with a bend and brings the bend back in one undo', async t => {
    const d = await deck(t, { start: '<x-connector x1="200" y1="200" x2="900" y2="600" route="elbow" turn="h 30" style="border-width:4px"></x-connector>' });
    await d.page.click(...await d.at(300, 200));
    const route = `[...${PANEL}.querySelectorAll('[role="combobox"]')].find(el => el.getAttribute('aria-label')?.startsWith('Route'))`;
    await d.sees(`!!${route}`, 'no Route in the panel');
    await d.click(route);
    const straight = `[...document.querySelectorAll('[role="option"]')].find(el => el.textContent.trim() === 'Straight')`;
    await d.sees(`!!${straight}`);
    await d.click(straight);
    await d.saved('start', html => !/route=|turn=/.test(html));
    await d.command('z');
    await d.saved('start', html => html.includes('route="elbow"') && html.includes('turn="h 30"'));
    assert.deepEqual(await crashes(d.page), []);
  });

  it('animates two faded elements as one while they are grouped', async t => {
    const fade = left => `<div data-build-in="fade" style="position:absolute;left:${left}px;top:300px;width:300px;height:200px;background:#ccddee"></div>`;
    const d = await deck(t, { start: fade(300) + fade(800) });
    await d.select('0', '1');
    await d.click(button('Animate'));
    await d.sees(`${PANEL}.innerText.includes('Click 2')`);
    await d.command('g');
    await d.saved('start', html => /<div data-build-in="fade" data-group/.test(html) && html.match(/data-build-in/g).length === 1);
    await d.sees(`${PANEL}.innerText.includes('Group, 2 objects') && !${PANEL}.innerText.includes('Click 2')`);
    await d.command('g', { shift: true });
    await d.saved('start', html => !html.includes('data-group') && html.match(/effect:fade|data-build-in="fade"/g)?.length === 2);
    assert.deepEqual(await crashes(d.page), []);
  });

  // Sizing

  for (const [size, keys] of [['at the fitted size', []], ['on a smaller slide', ['-', '-', '-']], ['on a larger slide', ['=', '=', '=']]]) {
    it(`keeps the element and the pointer together ${size}: by a corner, from the middle and as a whole`, async t => {
      // Well inside the larger slide's view: a corner held near its edge scrolls the stage, and sizes on, for as long as the drag lasts.
      const d = await deck(t, { start: box(300, 440, 300, 200) });
      for (const key of keys) { await d.command(key); await pause(80); }
      await pause(250);
      const scale = await d.zoom() / 100;
      await d.select('0');
      await d.mouse.drag(await d.middle(handle('se')), 30, 20);
      await d.saved('start', html => !html.includes('width:300px'));
      assert.ok(near(await d.boxOf('0'), [300, 440, 300 + 30 / scale, 200 + 20 / scale], 2), `${scale}: ${await d.boxOf('0')}`);
      await d.command('z');
      await d.saved('start', html => html.includes('width:300px'));
      await d.mouse.drag(await d.middle(handle('se')), 30, 20, { alt: true });
      await d.saved('start', html => !html.includes('width:300px'));
      const [x, y, width, height] = await d.boxOf('0');
      assert.ok(near([x + width / 2, y + height / 2, width, height], [450, 540, 300 + 60 / scale, 200 + 40 / scale], 2), `${scale}: ${[x, y, width, height]}`);
      await d.command('z');
      await d.saved('start', html => html.includes('width:300px'));
      const from = await d.middle(node('0'));
      await d.mouse.drag([from[0] - 10, from[1]], 40, 30);
      await d.saved('start', html => !html.includes('left:300px'));
      assert.ok(near((await d.boxOf('0')).slice(0, 2), [300 + 40 / scale, 440 + 30 / scale], 2), `${scale}: ${await d.boxOf('0')}`);
      assert.deepEqual(await crashes(d.page), []);
    });
  }

  it('scales two elements in proportion by one corner after K, and Escape puts them back', async t => {
    const d = await deck(t, { start: box(300, 300, 300, 200) + box(900, 300, 300, 200, '#eeddcc') });
    await d.select('0', '1');
    await d.page.press('k');
    await d.sees(`[...document.querySelectorAll('[data-multi-resize-handle]')].map(el => el.dataset.multiResizeHandle).sort().join() === 'ne,nw,se,sw'`, 'more than the corners');
    const from = await d.middle(corner('se'));
    const pull = async () => {
      await d.mouse.down(from);
      await d.mouse.to([from[0] + 60, from[1] + 20]);
      await d.mouse.up();
      await d.sees(`${node('0')}.getBoundingClientRect().width > ${(await d.stage())[2] * 310 / 1920}`, 'nothing was scaled');
    };
    await pull();
    await d.page.press('Escape');
    await d.sees(`${node('0')}.getBoundingClientRect().width < ${(await d.stage())[2] * 302 / 1920}`, 'Escape kept the new size');
    assert.ok(near(await d.boxOf('1'), [900, 300, 300, 200]), String(await d.boxOf('1')));
    assert.equal(await d.page.evaluate(selectedCount), 2);
    await d.page.press('k');
    await pause(400);
    await pull();
    await d.page.press('Enter');
    await d.saved('start', html => !html.includes('width:300px'));
    const [a, b] = [await d.boxOf('0'), await d.boxOf('1')];
    assert.ok(a[2] > 310 && near([a[2], a[3]], [b[2], b[3]]) && near([a[2] / a[3]], [1.5], 0.02), String([a, b]));
    assert.ok(near([(b[0] - a[0]) / a[2]], [2], 0.02), String([a, b]));
    assert.equal(await d.page.evaluate(selectedCount), 2);
    assert.deepEqual(await crashes(d.page), []);
  });

  // Regression: the edge of the frame lay over the small element, and pressing it sized both.
  it('moves two elements by the small one at the edge of their frame', async t => {
    const d = await deck(t, { start: box(300, 300, 30, 30, '#cc3333') + box(900, 500, 300, 200) });
    await d.select('0', '1');
    const [x, y, width] = await d.rect(node('0'));
    await d.mouse.drag([x + width / 2 + 3, y + 1], 0, -40);
    await d.saved('start', html => !html.includes('top:300px'));
    assert.match(d.read('start'), /width:30px;height:30px/);
    assert.match(d.read('start'), /width:300px;height:200px/);
    assert.doesNotMatch(d.read('start'), /top:500px/);
    assert.deepEqual(await crashes(d.page), []);
  });

  it('keeps the offsets of a picture in percent when it is sized inside its box', async t => {
    const d = await deck(t, upload => ({ start: `<div style="position:absolute;left:300px;top:200px;width:800px;height:500px;background:#eeeeee"><img src="${upload([200, 40, 40], 64)}" alt="Red" style="position:absolute;left:10%;top:20%;width:240px;height:160px"></div>` }));
    await d.select('0.0');
    await d.mouse.drag(await d.middle(handle('e')), 40, 0);
    await d.saved('start', html => !html.includes('width:240px'));
    assert.match(d.read('start'), /<img[^>]*left:10%;top:[\d.]+%/);
    assert.deepEqual(await crashes(d.page), []);
  });

  it('crops a contained picture from the part that shows and draws it in the same place when opened again', async t => {
    const d = await deck(t, upload => ({ start: `<img src="${upload([186, 23, 35], { width: 400, height: 200 })}" alt="Red" style="position:absolute;left:300px;top:300px;width:400px;height:400px;object-fit:contain">` }));
    await d.select('0');
    await d.page.clickTimes(...await d.middle(node('0')), 2);
    await d.sees(`!!${cropping}`, 'no crop');
    const shown = await d.at(300, 400);
    const edge = `document.querySelector('[data-crop-edge="e"]') ?? [...document.querySelectorAll('[data-crop-edge]')].find(el => el.dataset.cropEdge === 'e')`;
    await d.mouse.drag(await d.middle(edge), -60, 0);
    await d.page.press('Enter');
    await d.saved('start', html => html.includes('data-crop='));
    const [x, y, width, height] = await d.boxOf('0');
    assert.ok(near([x, y, height], [300, 400, 200]) && width < 300, String([x, y, width, height]));
    assert.ok(near((await d.rect(node('0'))).slice(0, 2), shown));
    await d.page.evaluate('window.beforeReload = true');
    await d.page.cdp('Page.reload');
    await d.sees(`window === top && !window.beforeReload && !!${node('0')}`);
    await pause(300);
    assert.ok(near(await d.boxOf('0'), [x, y, width, height]), String(await d.boxOf('0')));
    assert.deepEqual(await crashes(d.page), []);
  });

  it('goes on typing where it was after the words are aligned from the bar over them', async t => {
    const d = await deck(t, { start: words(300, 300, 700, 'Words to align', ';height:300px') });
    await d.click(button('Properties'));
    const [x, y] = await d.rect(node('0'));
    await d.page.clickTimes(x + 40, y + 12, 2);
    await d.sees(`!!${typing}`);
    await d.page.press('End');
    for (const [open, row, text] of [['Alignment: Left', 'Center', ' in'], ['Align to slide', 'Align vertical centers', ' place']]) {
      const opener = `[...(${FORMAT}?.querySelectorAll('button') ?? [])].find(el => el.getAttribute('aria-label') === '${open}')`;
      await d.sees(`!!${opener}`, 'no button ' + open);
      await d.click(opener);
      await d.choose(row);
      await d.sees(menuGone);
      await d.sees(`${typing}?.contains(document.activeElement)`, 'the words lost the keyboard');
      await d.page.type(text);
    }
    await d.page.press('Escape');
    await d.saved('start', html => />Words to align in place</.test(html) && html.includes('text-align:center') && html.includes('top:390px'));
    assert.deepEqual(await crashes(d.page), []);
  });

  // Zoom and touch

  it('zooms out past a quarter of the size and stops at the fitted size on the way back', async t => {
    const d = await deck(t, { start: box(300, 300, 300, 200) });
    const fit = await d.zoom();
    const steps = async (key, times) => {
      const seen = [];
      for (let n = 0; n < times; n++) {
        await d.command(key);
        await pause(150);
        seen.push(await d.zoom());
      }
      return seen;
    };
    const out = await steps('-', 6);
    assert.ok(out.at(-1) < 15, String(out));
    const back = await steps('=', 8);
    assert.ok(back.some(zoom => near([zoom], [fit], 0.2)) && back.some(zoom => near([zoom], [25], 0.2)) && back.at(-1) > fit, String([fit, back]));
    assert.deepEqual(await crashes(d.page), []);
  });

  it('makes small words readable while they are typed on a phone and then shows the whole slide again', async t => {
    const d = await deck(t, { start: words(200, 300, 700, 'Small words') }, { phone: [375, 812] });
    const fit = await d.zoom();
    const at = await d.middle(node('0'));
    await d.tap(at);
    await pause(90);
    await d.tap(at);
    await d.sees(`!!${typing}`, 'the words did not open');
    await d.sees(`${typing}?.getBoundingClientRect().height > ${(await d.rect(node('0')))[3] * 0.9}`);
    assert.ok(await until(async () => await d.zoom() > fit * 2), String([fit, await d.zoom()]));
    await d.page.press('Escape');
    assert.ok(await until(async () => near([await d.zoom()], [fit], 0.2)), String([fit, await d.zoom()]));
    assert.deepEqual(await crashes(d.page), []);
  });

  it('puts a half sized element back when a second finger comes down, and zooms with the two', async t => {
    const d = await deck(t, { start: box(900, 300, 500, 400) }, { phone: [375, 812] });
    const fit = await d.zoom();
    const before = d.read('start');
    await d.tap(await d.middle(node('0')));
    await d.sees(`!!${handle('se')}`);
    await pause(600);
    const from = await d.middle(handle('se'));
    await d.touch('touchStart', from);
    for (let n = 1; n <= 6; n++) { await d.touch('touchMove', [from[0] + n * 3, from[1] + n * 3]); await pause(20); }
    assert.ok((await d.boxOf('0'))[2] > 540, String(await d.boxOf('0')));
    const a = [from[0] + 18, from[1] + 18], b = [a[0] - 90, a[1] + 60];
    await d.touch('touchStart', a, b);
    await d.spread(a, b, [a[0] + 10, a[1]], [b[0] - 50, b[1] + 30]);
    await d.touch('touchEnd');
    assert.ok(await until(async () => near(await d.boxOf('0'), [900, 300, 500, 400], 2)), String(await d.boxOf('0')));
    assert.ok(await d.zoom() > fit * 1.2, String([fit, await d.zoom()]));
    await pause(1500);
    assert.equal(d.read('start'), before);
    assert.deepEqual(await crashes(d.page), []);
  });

  // Regression: the browser enlarged the whole page.
  it('leaves the size of the page alone when two fingers spread over an open menu', async t => {
    const d = await deck(t, { start: box(300, 300, 300, 200) }, { phone: [375, 812] });
    await d.click(button('Download'));
    await d.sees(`!!document.querySelector('[role="menu"]')`);
    await pause(300);
    await d.touch('touchStart', [60, 100]);
    await pause(30);
    await d.touch('touchStart', [60, 100], [300, 150]);
    await d.spread([60, 100], [300, 150], [20, 60], [360, 200]);
    await d.touch('touchEnd');
    await pause(200);
    assert.equal(await d.page.evaluate('visualViewport.scale'), 1);
    assert.deepEqual(await crashes(d.page), []);
  });

  // Regression: the edges of the frame took the tap, and nothing opened.
  it('opens the words of one of two selected text boxes on a tap by the edge of the frame', async t => {
    const d = await deck(t, { start: words(300, 300, 400, 'Tap the words', ';height:60px') + box(900, 400, 300, 200) });
    await d.select('0', '1');
    const [x, y] = await d.rect(node('0'));
    await d.tap([x + 60, y + 3]);
    await d.sees(`${typing}?.textContent === 'Tap the words'`, 'the words did not open');
    assert.deepEqual(await crashes(d.page), []);
  });

  it('goes back to the words selected in the notes when Find closes', async t => {
    const d = await deck(t, { start: heading('Title') });
    await d.view('Speaker notes');
    await d.click(notes);
    await d.page.type('Some notes to look in');
    await d.page.evaluate(`(() => { const selection = getSelection(); selection.modify('move', 'backward', 'word'); selection.modify('extend', 'backward', 'word'); })()`);
    assert.equal((await d.page.evaluate('String(getSelection())')).trim(), 'look');
    await d.command('f');
    await d.sees(`window === top && !${notes}.contains(document.activeElement)`);
    await d.page.press('Escape');
    await d.sees(`${notes}?.contains(document.activeElement)`, 'the notes lost the keyboard');
    assert.equal((await d.page.evaluate('String(getSelection())')).trim(), 'look');
    assert.deepEqual(await crashes(d.page), []);
  });

  // Diagrams

  const step = (n, left, text) => `<x-shape id="s${n}" kind="rounded" data-item="${n}" style="position:absolute;left:${left}px;top:0;width:320px;height:160px;background:#ccddee"><p style="font-size:32px">${text}</p></x-shape>`;
  const arrow = (n, x) => `<x-connector data-item="${n}~" from="s${n}" to="s${n + 1}" x1="${x}" y1="80" x2="${x + 120}" y2="80" head="end" style="border-color:#333333;border-width:4px"></x-connector>`;
  const row = `<div data-group data-diagram="steps" style="position:absolute;left:200px;top:200px;width:1200px;height:160px">${step(1, 0, 'Plan')}${step(2, 440, 'Build')}${step(3, 880, 'Ship')}${arrow(1, 320)}${arrow(2, 760)}</div>`;
  const outside = '<div id="note" style="position:absolute;left:640px;top:700px;width:320px;height:120px;background:#ffeecc"><p style="font-size:28px">Note</p></div>' +
    '<x-connector id="wire" from="note" to="s2" x1="800" y1="700" x2="800" y2="360" style="border-color:#cc0000;border-width:4px"></x-connector>';
  /** Selects one step of the diagram, by its edge so that its words stay closed. */
  const pickStep = async (d, n) => {
    await d.clear();
    const [x, y] = await d.rect(node('0.' + n));
    await d.page.clickTimes(x + 14, y + 14, 2);
    await d.sees(`!!document.querySelector('[data-fold-keep][aria-label="Step options"]')`, 'the step is not selected');
    await pause(300);
  };

  it('adds a step on Enter in the list of steps, but not while a word is being composed', async t => {
    const d = await deck(t, { start: row });
    await d.click(node('0'));
    await d.sees(`${stepTexts} === 'Plan|Build|Ship'`);
    await d.click(`${steps}[1]`);
    await d.page.cdp('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
    await d.page.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229 });
    await d.page.cdp('Input.insertText', { text: '你' });
    await pause(300);
    assert.equal((await d.page.evaluate(stepTexts)).split('|').length, 3);
    await d.page.press('Enter');
    await d.sees(`${steps}.length === 4`);
    await d.sees(`document.activeElement === ${steps}[2] && document.activeElement.value === ''`, 'the new step has no keyboard');
    await d.page.type('Check');
    await d.page.evaluate('document.activeElement.blur()');
    await d.saved('start', html => /data-item="3"[^>]*>(?:(?!data-item).)*Check/s.test(html) && html.match(/<x-connector/g).length === 3);
    await d.click(`${steps}[2]`);
    for (let n = 0; n < 5; n++) await d.page.press('Backspace');
    await d.page.press('Backspace');
    await d.sees(`${steps}.length === 3 && document.activeElement === ${steps}[1]`, 'the keyboard is not in the step before');
    assert.deepEqual(await crashes(d.page), []);
  });

  // Regression: Tab in the panel selected the next element on the slide.
  it('walks the panel with Tab after Escape in a step', async t => {
    const d = await deck(t, { start: row + box(300, 700, 200, 200) });
    await d.click(node('0'));
    await d.sees(`${steps}.length === 3`);
    await d.click(`${steps}[1]`);
    await d.page.press('Escape');
    await pause(200);
    for (let n = 0; n < 2; n++) {
      const was = await d.page.evaluate(focused);
      await d.page.press('Tab');
      await pause(150);
      assert.notEqual(await d.page.evaluate(focused), was);
      assert.equal(await d.page.evaluate(`!!document.activeElement.closest('[data-open-artifacts-properties]')`), true, await d.page.evaluate(focused));
    }
    assert.equal(await d.page.evaluate(`${steps}.length`), 3);
    assert.deepEqual(await crashes(d.page), []);
  });

  it('closes the gap and joins the steps on either side when the middle one is deleted, and one undo restores all', async t => {
    const d = await deck(t, { start: row + outside });
    await pickStep(d, 1);
    await d.page.press('Delete');
    await d.saved('start', html => !html.includes('Build') && html.match(/<x-connector/g)?.length === 1);
    assert.match(d.read('start'), /<x-connector[^>]*from="s1"[^>]*to="s3"/);
    const [a, b] = [await d.boxOf('0.0'), await d.boxOf('0.1')];
    assert.ok(b[0] - a[0] - a[2] < 440 && near([(a[0] + b[0] + b[2]) / 2], [800], 3), String([a, b]));
    await d.command('z');
    await d.saved('start', html => html.includes('Build') && html.match(/<x-connector/g).length === 3 && html.includes('id="wire"'));
    assert.ok(near(await d.boxOf('0.1'), [640, 200, 320, 160]), String(await d.boxOf('0.1')));
    assert.deepEqual(await crashes(d.page), []);
  });

  it('keeps Add step and the menu of a step on the bar while the panel is open', async t => {
    const d = await deck(t, { start: row });
    await pickStep(d, 1);
    const [options, add] = ['Step options', 'Add step'].map(name => named('[data-fold-keep]', name));
    assert.equal(await d.page.evaluate(`!!${PANEL} && !!${add}`), true);
    await d.page.evaluate(`${options}.focus()`);
    await d.page.press('Enter');
    await d.sees(`document.activeElement?.getAttribute('role')?.startsWith('menuitem')`);
    const first = await d.page.evaluate('document.activeElement.textContent');
    await d.page.press('End');
    await d.sees(`document.activeElement.textContent !== ${JSON.stringify(first)}`);
    await d.page.press('Home');
    await d.sees(`document.activeElement.textContent === ${JSON.stringify(first)}`);
    await d.page.press('Escape');
    await d.sees(`window === top && document.activeElement === ${options}`, 'the keyboard is not back on the button');
    await d.click(add);
    await d.saved('start', html => html.match(/<x-shape/g).length === 4);
    assert.deepEqual(await crashes(d.page), []);
  });

  // Copying

  it('pastes a copied slide after the one whose menu is open, and shows it', async t => {
    const d = await deck(t, { start: heading('One'), two: heading('Two'), three: heading('Three') });
    await d.click(thumbPicture('two'));
    await d.sees(`document.querySelector('${EDIT}')?.dataset.openArtifactsSlide === 'two'`);
    const copied = await d.clipboard('copy');
    await d.click(thumbPicture('start'));
    await d.sees(`document.querySelector('${EDIT}')?.dataset.openArtifactsSlide === 'start'`);
    await d.menuOf(thumbPicture('two'));
    await d.clipboard('paste', copied);
    await d.sees(menuGone, 'the menu is still open');
    assert.ok(await until(() => d.order().split(' ').length === 4), d.order());
    const order = d.order().split(' ');
    assert.deepEqual([order[0], order[1], order[3]], ['start', 'two', 'three']);
    await d.sees(`document.querySelector('${EDIT}')?.dataset.openArtifactsSlide === '${order[2]}'`, 'the copy is not on the stage');
    await d.command('z');
    assert.ok(await until(() => d.order() === 'start two three'), d.order());
    assert.deepEqual(await crashes(d.page), []);
  });

  it('puts what was copied in the place of two selected elements, in one undo', async t => {
    const d = await deck(t, { start: box(100, 100, 300, 200, '#cc3333') + box(600, 100, 300, 200, '#3355cc') + box(1100, 100, 300, 200, '#33cc55') });
    await d.select('0');
    const copied = await d.clipboard('copy');
    assert.match(copied['text/html'], /data-open-artifacts-clipboard/);
    await d.clear();
    await d.select('1', '2');
    await d.command('r', { shift: true });
    await d.saved('start', html => html.match(/#cc3333/g).length === 3 && !/#3355cc|#33cc55/.test(html));
    assert.deepEqual([...d.read('start').matchAll(/left:(\d+)px/g)].map(match => +match[1]), [100, 600, 1100]);
    await d.command('z');
    await d.saved('start', html => html.match(/#cc3333/g).length === 1 && /#3355cc.*#33cc55/s.test(html));
    assert.deepEqual(await crashes(d.page), []);
  });

  // Layers

  it('opens the menu of a layer with the keyboard and goes back to its row', async t => {
    const label = (left, text) => `<div style="position:absolute;left:${left}px;top:300px;width:300px;height:200px;background:#ccddee"><p>${text}</p></div>`;
    const d = await deck(t, { start: label(100, 'First') + label(600, 'Second') + label(1100, 'Third') });
    await d.click(button('Layers'));
    await d.sees(`!!${layer('Second')}`);
    await d.page.evaluate(`${layer('Second')}.focus()`);
    await d.page.press('Enter');
    await d.sees(`${layer('Second')}.getAttribute('aria-selected') === 'true'`);
    await d.page.evaluate(`${layer('Second')}.focus()`);
    await d.page.press('F10', { shift: true });
    await d.sees(`!!document.querySelector('[role="menu"]')`, 'no menu');
    assert.ok((await d.page.evaluate(menuRows)).some(text => text.startsWith('Bring to front')));
    await d.page.press('Escape');
    await d.sees(`window === top && document.activeElement === ${layer('Second')}`, 'the keyboard is not back in the row');
    await d.command('ArrowUp');
    await d.saved('start', html => html.match(/First|Second|Third/g).join(' ') === 'First Third Second');
    await d.page.hover(...await d.middle(layer('Second')));
    await d.click(`${layer('Second')}.querySelector('button[aria-label*="ock"]')`);
    await d.saved('start', html => html.match(/data-locked/g)?.length === 1);
    assert.deepEqual(await crashes(d.page), []);
  });

  // Slides in the rail and the grid

  const TITLES = { start: heading('One'), two: heading('Two'), three: heading('Three'), four: heading('Four') };
  const MOVE = `document.querySelector('[role="menu"] [aria-haspopup="menu"]')`;

  it('lists what can be done with a slide, and says why it cannot be pasted yet', async t => {
    const d = await deck(t, TITLES);
    const rows = await d.menuOf(thumbPicture('three'));
    assert.deepEqual(rows.map(plain), [
      'Duplicate slide', 'Cut slide', 'Copy slide', 'Paste slide after', '-',
      'Skip slide', 'Set as thumbnail', 'Move to a new section', 'Start a section here', 'Add slide after', '-', 'Move', '-', 'Delete slide',
    ]);
    assert.equal(await d.page.evaluate(`${menuItem('Paste slide after')}.getAttribute('aria-disabled')`), 'true');
    assert.match(await d.page.evaluate(`${menuItem('Paste slide after')}.title`), /right after you copy or cut/);
    assert.equal(await d.current(), 'start', 'the menu changed the slide on the stage');
    await d.choose('Copy slide');
    await d.sees(menuGone);
    await d.menuOf(thumbPicture('four'));
    assert.notEqual(await d.page.evaluate(`${menuItem('Paste slide after')}.getAttribute('aria-disabled')`), 'true');
    assert.deepEqual(await crashes(d.page), []);
  });

  it('counts the slides in the menu when several are selected', async t => {
    const d = await deck(t, TITLES);
    await d.click(thumbPicture('two'));
    await d.click(thumbPicture('three'), { shift: true });
    const rows = await d.menuOf(thumbPicture('three'));
    for (const text of ['Duplicate 2 slides', 'Cut 2 slides', 'Copy 2 slides', 'Skip 2 slides', 'Move 2 slides to a new section', 'Delete 2 slides']) assert.ok(rows.some(row => row.startsWith(text)), text + ': ' + rows);
    assert.equal(await d.page.evaluate(`!!${MOVE}`), false);
    await d.choose('Duplicate 2 slides');
    assert.ok(await until(() => d.order().split(' ').length === 6), d.order());
    assert.match(d.order(), /^start two three \S+ \S+ four$/);
    assert.deepEqual(await crashes(d.page), []);
  });

  it('moves a slide up and down from its menu, and left and right when the thumbnails are at the bottom', async t => {
    const d = await deck(t, TITLES);
    const moves = async id => {
      await d.menuOf(thumbPicture(id));
      await d.click(MOVE);
      await d.sees(`document.querySelectorAll('[role="menu"]').length === 2`);
      return (await d.page.evaluate(menuRows)).map(plain);
    };
    assert.deepEqual((await moves('three')).filter(text => text !== '-'), ['Move up', 'Move down', 'Move to beginning', 'Move to end']);
    await d.choose('Move to beginning');
    assert.ok(await until(() => d.order() === 'three start two four'), d.order());
    await d.sees(menuGone);
    await d.view('Thumbnails at the bottom');
    assert.deepEqual((await moves('two')).filter(text => text !== '-'), ['Move left', 'Move right', 'Move to beginning', 'Move to end']);
    await d.choose('Move right');
    assert.ok(await until(() => d.order() === 'three start four two'), d.order());
    assert.deepEqual(await crashes(d.page), []);
  });

  it('offers only a copy of the slide while the deck cannot be changed', async t => {
    const d = await deck(t, TITLES);
    fs.writeFileSync(d.deckFile, '{ "order": [');
    await d.sees(`document.querySelector('[data-open-artifacts-banners]')?.innerText.includes('Saving is paused')`, 'no notice', 8000);
    assert.deepEqual((await d.menuOf(thumbPicture('two'))).map(plain), ['Copy slide']);
    assert.deepEqual(await crashes(d.page), []);
  });

  // Regression: the thumbnails were laid out as if every slide were 16:9.
  it('keeps the thumbnails of tall slides within the row at the bottom', async t => {
    const d = await deck(t, TITLES, { index: { size: '9:16' } });
    await d.view('Thumbnails at the bottom');
    const size = async () => { const [, , width, height] = await d.rect(thumbPicture('start')); return [width, height]; };
    await d.sees(`document.querySelector('[data-rail-position]')?.dataset.railPosition === 'bottom'`);
    const [width, height] = await size();
    assert.ok(near([width / height], [9 / 16], 0.02) && height < 130, String([width, height]));
    const grip = await d.middle(`document.querySelector('[role="separator"][aria-label="Resize slide thumbnails"]')`);
    await d.mouse.drag(grip, 0, -400);
    await pause(300);
    const tall = await size();
    assert.ok(tall[1] > height && tall[1] < await d.page.evaluate('innerHeight * 0.4'), String(tall));
    assert.deepEqual(await crashes(d.page), []);
  });

  // Regression: the titles and numbers on the way turned blue.
  it('drags a thumbnail to another place without selecting text on the way', async t => {
    const d = await deck(t, TITLES);
    const [x, y, width, height] = await d.rect(thumbPicture('three'));
    await d.mouse.down(await d.middle(thumbPicture('start')));
    await d.mouse.to([x + width / 2, y + height + 4]);
    await d.sees(`!!document.querySelector('[data-drop-gap]')`);
    assert.equal(await d.page.evaluate('String(getSelection())'), '');
    await d.mouse.up();
    assert.ok(await until(() => d.order() === 'two three start four'), d.order());
    assert.deepEqual(await crashes(d.page), []);
  });

  // Regression: the menu was for one slide while another looked selected.
  it('selects the slide whose menu is opened in the grid', async t => {
    const d = await deck(t, TITLES);
    await d.view('Grid');
    const tile = id => `document.querySelector('[data-slide-index][data-slide-id="${id}"]')`;
    await d.sees(`!!${tile('three')}`);
    await d.menuOf(tile('three'));
    assert.deepEqual(await d.page.evaluate(`[...document.querySelectorAll('[data-slide-index][aria-selected="true"]')].map(el => el.dataset.slideId)`), ['three']);
    assert.deepEqual(await crashes(d.page), []);
  });

  // Regression: the keyboard went to a button used some time before.
  it('gives the keyboard back to where it was when a menu closes', async t => {
    const d = await deck(t, { ...TITLES, start: box(300, 300, 300, 200) });
    await d.view('Rulers');
    await d.select('0');
    const was = await d.page.evaluate(focused);
    await d.menuOf(thumbPicture('three'));
    await d.page.press('Escape');
    await d.sees(menuGone);
    await pause(200);
    assert.equal(await d.page.evaluate(focused), was);
    await d.page.press('Delete');
    await d.saved('start', html => !html.includes('<div'));
    assert.equal(d.order(), 'start two three four');
    assert.deepEqual(await crashes(d.page), []);
  });

  it('deletes the slide, not the row of the table selected on it, when the keyboard is in the thumbnails', async t => {
    const cells = [1, 2, 3].map(n => `<tr><td>${n}a</td><td>${n}b</td></tr>`).join('');
    const d = await deck(t, { start: `<table style="position:absolute;left:200px;top:200px;width:800px"><tbody>${cells}</tbody></table>`, two: heading('Two') });
    await d.click(node('0'));
    await d.page.hover(...await d.middle(`document.querySelector('${EDIT} [data-open-artifacts-cell="0:0"]')`));
    const line = `document.querySelector('[data-open-artifacts-table-line="row"]')`;
    await d.sees(`!!${line}`);
    await d.click(line);
    const there = `document.activeElement?.hasAttribute('data-open-artifacts-thumbs')`;
    for (let n = 0; n < 9 && !(await d.page.evaluate(there)); n++) { await d.page.press('F6'); await pause(120); }
    assert.equal(await d.page.evaluate(there), true, await d.page.evaluate(focused));
    await d.page.press('Delete');
    assert.ok(await until(() => d.order() === 'two'), d.order());
    await d.command('z');
    assert.ok(await until(() => d.order() === 'start two'), d.order());
    assert.equal(d.read('start').match(/<tr/g).length, 3);
    assert.deepEqual(await crashes(d.page), []);
  });

  // Regression: Delete took the whole slide.
  it('keeps the slide on Delete while a shape waits to be drawn, and removes the shape once it is drawn', async t => {
    const d = await deck(t, TITLES);
    await d.click(thumbPicture('two'));
    await d.sees(`!!document.querySelector('${EDIT}[data-open-artifacts-slide="two"]')`);
    await d.click(button('Shapes'));
    await d.choose('Rectangle');
    await d.sees(`${menuGone} && getComputedStyle(document.querySelector('${EDIT}')).cursor === 'crosshair'`, 'no shape to draw');
    await d.page.press('Delete');
    await pause(300);
    assert.ok(await d.page.evaluate(`!!${thumb('two')}`), 'the slide went');
    await d.mouse.drag(await d.at(800, 600), 120, 80);
    await d.saved('two', html => html.includes('<x-shape'));
    await d.sees(`${selectedCount} === 1`);
    await d.page.press('Delete');
    await d.saved('two', html => !html.includes('<x-shape'));
    assert.equal(d.order(), 'start two three four');
    assert.deepEqual(await crashes(d.page), []);
  });

  it('puts a number of the panel back on Escape, closes the panel on the next, and Delete then removes the element', async t => {
    const d = await deck(t, { start: box(300, 300, 300, 200) });
    await d.select('0');
    const width = `[...${PANEL}.querySelectorAll('input')].find(el => el.getAttribute('aria-label') === 'Width')`;
    await d.click(width);
    await d.page.type('77');
    assert.notEqual(await d.page.evaluate(`${width}.value`), '300');
    await d.page.press('Escape');
    await d.sees(`${width}.value === '300' && document.activeElement === ${width}`, 'the number did not come back');
    await d.page.press('Escape');
    await d.sees(`!${PANEL}`, 'the panel is still open');
    assert.deepEqual(await d.page.evaluate(`[${selectedCount}, !!document.activeElement?.closest('[data-open-artifacts-stage]')]`), [1, true]);
    assert.match(d.read('start'), /width:300px/);
    await d.page.press('Delete');
    await d.saved('start', html => !html.includes('<div'));
    assert.deepEqual(await crashes(d.page), []);
  });

  it('finds an icon with the arrow keys and places it on the slide', async t => {
    const d = await deck(t, { start: heading('Title') });
    await d.page.evaluate(`document.querySelector('[data-open-artifacts-toolbar] :is([aria-label="Shapes"], [aria-label^="Insert shape"], [aria-label^="More shapes"])').focus()`);
    await d.page.press('Enter');
    await d.sees(`document.activeElement?.getAttribute('role')?.startsWith('menuitem')`);
    const at = `document.activeElement.getAttribute('aria-label') ?? document.activeElement.textContent.trim()`;
    const inGrid = `!!document.activeElement.closest('[role="group"]') && !!document.activeElement.getAttribute('aria-label')`;
    for (let n = 0; n < 16 && !(await d.page.evaluate(inGrid)); n++) await d.page.press('ArrowDown');
    const first = await d.page.evaluate(at);
    await d.page.press('ArrowRight');
    const second = await d.page.evaluate(at);
    assert.notEqual(second, first);
    await d.page.press('Enter');
    await d.saved('start', html => html.includes(`<x-icon name="${second}"`) || /<x-icon/.test(html));
    await d.sees(`${selectedCount} === 1`);
    assert.deepEqual(await crashes(d.page), []);
  });

  // Menus, dialogs and notices

  it('makes one copy when Duplicate is clicked twice', async t => {
    const d = await deck(t, { start: box(300, 300, 300, 200) });
    await d.menuOf(node('0'));
    await d.page.clickTimes(...await d.middle(menuItem('Duplicate')), 2);
    await d.saved('start', html => html.match(/<div/g).length === 2);
    await pause(1500);
    assert.equal(d.read('start').match(/<div/g).length, 2);
    assert.deepEqual(await crashes(d.page), []);
  });

  // Regression: Delete removed the element behind the dialog, and Tab went on through the page.
  it('leaves the slide alone while a dialog is open, and Tab goes back into the dialog', async t => {
    const d = await deck(t, { start: box(300, 300, 300, 200) + box(900, 300, 300, 200) });
    await d.select('0');
    await d.command('/');
    await d.sees(`!!document.querySelector('[data-modal-dialog][data-open]')`);
    await pause(300);
    await d.page.evaluate('document.activeElement.blur()');
    for (const key of ['Delete', 'ArrowRight']) await d.page.press(key);
    await d.command('d');
    await pause(1500);
    assert.equal(d.read('start'), `<section id="start">${box(300, 300, 300, 200) + box(900, 300, 300, 200)}</section>`);
    await d.page.press('Tab');
    await d.sees(`!!document.activeElement.closest('[role="dialog"]')`, 'the keyboard is behind the dialog');
    await d.page.press('Escape');
    await d.sees(`window === top && !document.querySelector('[data-modal-dialog][data-open]')`);
    assert.deepEqual(await crashes(d.page), []);
  });

  it('closes only the menu, Find, a dialog or the list of shortcuts when Android goes back', async t => {
    const d = await deck(t, { start: box(300, 300, 300, 200) });
    await d.page.evaluate(`(() => {
      Object.defineProperty(navigator, 'userAgentData', { value: { platform: 'Android' } });
      const watchers = new Set();
      window.CloseWatcher = class { constructor() { watchers.add(this); } destroy() { watchers.delete(this); } close() { this.destroy(); this.onclose?.(); } };
      window.backTargets = watchers;
    })()`);
    const find = `document.querySelector('input[aria-label^="Find"]')`;
    const dialog = `document.querySelector('[data-modal-dialog][data-open]')`;
    for (const [name, open, shown] of [
      ['menu', () => d.menuOf(node('0')), `document.querySelector('[role="menu"]')`],
      ['find', () => d.command('f'), find],
      ['table', () => d.click(button('Table')), dialog],
      ['shortcuts', () => d.command('/'), dialog],
    ]) {
      await open();
      await d.sees(`!!${shown} && window.backTargets.size === 1`, name + ' has no way back');
      await d.page.evaluate('[...window.backTargets].at(-1).close()');
      await d.sees(`window === top && !${shown} && window.backTargets.size === 0`, name + ' is still open');
    }
    assert.deepEqual(await crashes(d.page), []);
  });

  it('goes to the slide a picture links to from the card over it', async t => {
    const d = await deck(t, upload => ({ start: `<img data-href="#three" src="${upload([186, 23, 35], { width: 400, height: 200 })}" alt="Go" style="position:absolute;left:300px;top:400px;width:400px;height:200px">`, two: heading('Two'), three: heading('Three') }));
    await d.click(node('0'));
    const jump = button('Slide 3 of 3: Three');
    await d.sees(`!!${jump}`, 'no card');
    await d.click(jump);
    await d.sees(`document.querySelector('${EDIT}')?.dataset.openArtifactsSlide === 'three'`);
    assert.deepEqual(await crashes(d.page), []);
  });

  it('takes a change back on every slide from the notice about it, and gives the keyboard back', async t => {
    const foot = title => `<p id="foot" style="position:absolute;left:100px;top:900px;width:400px;font-size:24px">Example footer</p>${heading(title)}`;
    const d = await deck(t, { start: foot('One'), two: foot('Two'), three: foot('Three') });
    await d.select('0');
    await d.page.press('ArrowRight', { shift: true });
    await d.saved('start', html => /id="foot"[^>]*left:110px/.test(html));
    await d.menuOf(node('0'));
    await d.choose('Update on other slides');
    await d.sees(`${toasts}.includes('Updated 2 slides')`);
    await d.saved('two', html => html.includes('left:110px'));
    const was = await d.page.evaluate(focused);
    const undo = `[...document.querySelectorAll('[data-toast] button')].find(el => /^Undo/.test(el.getAttribute('aria-label') ?? el.textContent.trim()))`;
    for (let n = 0; n < 12 && !(await d.page.evaluate(`!!document.activeElement.closest('[data-toast-viewport]')`)); n++) { await d.page.press('F6'); await pause(120); }
    assert.equal(await d.page.evaluate(`!!document.activeElement.closest('[data-toast-viewport]')`), true, 'F6 does not reach the notice');
    await d.page.evaluate(`${undo}.focus()`);
    await d.page.press('Enter');
    for (const id of ['two', 'three']) await d.saved(id, html => /id="foot"[^>]*left:100px/.test(html));
    await d.sees(`window === top && !${toasts}.includes('Updated 2 slides')`, 'the notice stayed');
    assert.equal(await d.page.evaluate(focused), was);
    assert.deepEqual(await crashes(d.page), []);
  });
});
