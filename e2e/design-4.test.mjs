import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launch, useBrowserPool } from './lib/browser.mjs';
import { chromeSkip, clickOn, typeInto } from './lib/editor.mjs';
import { copyFixture, removeTmp, skipFor, tmpDir, typePath } from './lib/target.mjs';
import { png, until } from './lib/http.mjs';
import { createTypeServer } from '../packages/type-server/src/server.ts';

useBrowserPool();
const mod = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
const frame = name => `document.querySelector('iframe[data-board="${name}.dc.html"]')`;
const title = name => `document.querySelector('[data-board-title="${name}.dc.html"]')`;
const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const menu = query('[role=menu]');
const loaded = name => `${frame(name)}?.contentWindow?.__dc?.pickAll(80, 90).length > 0`;

function project(label, entries, options = {}) {
  const root = tmpDir(label);
  copyFixture('design', root);
  const dir = path.join(root, 'project');
  const file = path.join(dir, 'canvas.json');
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const boards = {};
  for (const [name, props] of Object.entries(entries)) {
    const index = Object.keys(boards).length;
    const fileName = name + '.dc.html';
    boards[fileName] = { x: index * 510, y: 0, w: 440, h: 360, ...props };
    fs.writeFileSync(path.join(dir, fileName), `<x-dc><helmet><style>body{margin:0}section{box-sizing:border-box;width:440px;height:360px;padding:30px;background:#ffe}h1,p{margin:0;line-height:100px}</style></helmet><section><h1>${name} rides</h1><p>Afternoon trains</p><h2 data-locked="true">Platform 6</h2></section></x-dc>`);
  }
  fs.writeFileSync(file, JSON.stringify({ ...read(), boards, order: Object.keys(boards), ...options }));
  return { root, read };
}

const at = (page, name, selector = 'h1') => page.evaluate(`(() => {
  const f = ${frame(name)}, box = f.getBoundingClientRect();
  const r = f.contentDocument.querySelector('${selector}').getBoundingClientRect();
  const k = box.width / f.offsetWidth;
  return [box.left + k * (r.left + 36), box.top + k * (r.top + r.height * 0.6)];
})()`);
const startOf = (page, element) => page.evaluate(`(() => {
  const r = ${element}.getBoundingClientRect();
  return [r.left + 15, r.top + r.height / 2];
})()`);

async function menuAt(page, point) {
  await page.rightClick(...point);
  assert.ok(await until(() => page.evaluate(`!!${menu}?.matches('[data-open]')`), 4000), 'menu opened');
  const names = await page.evaluate(`[...${menu}.querySelectorAll('[role=menuitem]')].map(item => item.textContent.trim().split(/[\\u2318\\u21e7\\u2325\\u232b]/)[0].trim())`);
  await page.press('Escape');
  assert.ok(await until(() => page.evaluate(`!${menu}`), 4000), 'menu closed');
  return names;
}

describe('design canvas interactions', { skip: skipFor('design') || chromeSkip(), timeout: 180_000 }, () => {
  let browser;
  const assetsDir = path.join(typePath('design'), 'scripts');
  const server = createTypeServer({ assetsDir, idleMs: 0 });
  before(async () => {
    await server.listen();
    browser = await launch();
    await browser.downloadsTo(tmpDir('canvas-downloads'));
  });
  after(async () => {
    await browser?.close();
    await server.stop();
    removeTmp();
  });
  async function editor(t, sample, options = {}) {
    const { url } = await server.open({ root: sample.root, type: 'design' });
    const page = await browser.load(new URL('index.html', url).href, {
      ready: Object.keys(sample.read().boards).map(file => loaded(file.split('.')[0])).join(' && '),
      settle: 600, ...options,
    });
    t.after(async () => {
      await page.close();
      assert.deepEqual(page.problems, []);
    });
    return page;
  }

  it('a modified click keeps a loose piece whole until a double click enters it', async t => {
    const page = await editor(t, project('piece', { Main: {}, Map: { frameless: true } }));
    const spot = await at(page, 'Map');
    await page.click(...spot, mod);
    const whole = await menuAt(page, spot);
    assert.ok(whole.includes('Open full window'), whole.join(', '));
    await page.clickTimes(...spot, 2);
    assert.ok(await page.waitFor(query('button[aria-label="Bold"]'), 4000));
    assert.ok(!(await menuAt(page, spot)).includes('Open full window'));
  });

  it('a layer and another entire artboard offer just their joint actions', async t => {
    const page = await editor(t, project('joint', { Main: {}, East: {} }));
    await page.click(...await at(page, 'Main'));
    await page.click(...await startOf(page, title('East')), { shift: true });
    assert.deepEqual(await menuAt(page, await at(page, 'East')), [
      'Duplicate', 'Lock', 'Flip horizontal', 'Flip vertical', 'Swap fill and border', 'Delete',
    ]);
  });

  it('Android Back closes each editor popup through its own Escape path', async t => {
    const base = project('android', { Main: {} }, {
      designSystems: [{ title: 'Rail', namespace: 'rail', artifact: 'catalog/rail', version: null, copiedAt: '2026-12-02T09:00:00Z' }],
    });
    const system = path.join(base.root, 'project', 'ds', 'rail');
    fs.mkdirSync(system, { recursive: true });
    fs.writeFileSync(path.join(system, 'README.md'), '# Rail');
    fs.writeFileSync(path.join(system, 'tokens.css'), ':root{--bg:#ffffee;--ink:#000;--primary:#466688;--font-sans:system-ui,sans-serif}');
    fs.writeFileSync(path.join(system, 'tokens.json'), JSON.stringify({
      color: {
        themes: [{ id: 'light', name: 'Day' }, { id: 'dark', name: 'Night' }],
        tokens: [
          { name: 'bg', value: { light: '#ffffee', dark: '#000033' } },
          { name: 'ink', value: { light: '#000000', dark: '#dddddd' } },
          { name: 'primary', value: { light: '#466688', dark: '#88bbdd' } },
        ],
      },
    }));
    const page = await editor(t, base, {
      userAgent: 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/132.0.0.0 Mobile Safari/537.36',
      beforeLoad: `window.CloseWatcher = class {
        constructor() { window.lastWatcher = this; }
        destroy() { if (this === window.lastWatcher) window.lastWatcher = undefined; }
      };`,
    });
    const close = async popup => {
      assert.ok(await until(() => page.evaluate(`!!(${popup} && window.lastWatcher?.onclose)`), 3000), popup);
      await page.evaluate('window.lastWatcher.onclose()');
      assert.ok(await until(() => page.evaluate(`!${popup}`), 3000));
    };
    await page.rightClick(...await at(page, 'Main'));
    await close(menu);
    await clickOn(page, query('[data-focus-landing][aria-description]'), 'page picker');
    await close(query('input[aria-label="Design title"]'));

    const press = async (selector, action) => {
      const opener = query(selector);
      assert.ok(await page.waitFor(opener, 3000), action);
      await clickOn(page, opener, action);
    };
    await page.click(...await at(page, 'Main'));
    await press('[data-selection-bar] button[aria-label="Text style"]', 'text controls');
    await close(query('[role=dialog][aria-label="Text style"],[role=dialog][aria-label="Font size"]'));
    await page.clickTimes(...await at(page, 'Main'), 2);
    await press('[data-selection-bar] button[aria-label="Link"]', 'link picker');
    await close(query('[role=dialog][aria-label="Link"]'));
    await page.press('Escape');
    await page.evaluate(`${query('[aria-label="Show the properties panel"]')}?.click()`);
    await press('button[role=combobox][aria-label="Position"]', 'layout field');
    await close(query('[aria-label="Position"][aria-expanded=true]'));
    const themes = `[...document.querySelectorAll('[role=tab]')].find(tab => tab.textContent.trim() === 'Theme')`;
    assert.ok(await page.waitFor(themes, 3000), 'theme panel');
    await clickOn(page, themes, 'theme panel');
    await press('button[aria-label^="Design system:"]:not(:disabled)', 'installed design systems');
    await close(query('[role=dialog][aria-label="Design system"]'));
  });

  it('an unfinished drop follows undo and redo, including when it finishes while undone', async t => {
    const sample = project('pending', { Main: {} });
    const page = await editor(t, sample, { beforeLoad: `
      const send = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        if (String(input.url ?? input).includes('_api/assets')) {
          window.uploadName = new URL(input.url ?? input, location.href).searchParams.get('name');
          await new Promise(resolve => window.finishUpload = resolve);
          const response = await send(input, init);
          window.receivedUpload = response.ok;
          return response;
        }
        return send(input, init);
      };
    ` });
    const box = query('[data-upload-box]');
    const notes = () => Object.values(sample.read().notes || {});
    await page.evaluate(`(async () => {
      const bytes = await fetch('data:image/png;base64,${png().toString('base64')}').then(res => res.blob());
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([bytes], 'Arrow.png', { type: 'image/png' }));
      ${query('[data-canvas-surface]')}.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: 90, clientY: 230, dataTransfer }));
    })()`);
    assert.ok(await page.waitFor(`${box} && window.finishUpload`, 5000), 'placeholder before upload');
    const undo = () => page.press('z', mod);
    const redo = () => page.press('z', { ...mod, shift: true });
    await undo();
    assert.ok(await page.waitFor('!' + box), 'first undo hides');
    await redo();
    assert.ok(await page.waitFor(box), 'pending redo shows');
    await undo();
    assert.ok(await page.waitFor('!' + box));
    await page.evaluate('window.finishUpload()');
    assert.ok(await page.waitFor('window.receivedUpload'));
    await pause(400);
    assert.equal(notes().length, 0);
    await redo();
    assert.ok(await until(() => notes().length === 1, 6000), 'redo adds exactly one picture');
    const saved = notes()[0];
    assert.equal(saved.alt, undefined, 'a bare drop carries no description from its filename');
    assert.ok(saved.src);
    assert.match(await page.evaluate('window.uploadName'), /^[\da-f]{16}\.png$/);
    await undo();
    assert.ok(await until(() => notes().length === 0, 6000));
  });

  it('a keyboard title can select its layers and deletion chooses a neighbor without stealing a later focus', async t => {
    const page = await editor(t, project('titles', { Main: {}, East: {}, West: {} }));
    const focus = async file => {
      await page.click(...await startOf(page, title(file)));
      await page.evaluate(`${query('[data-canvas-surface]')}.focus(); ${title(file)}.focus()`);
    };
    await focus('East');
    await page.press('x', mod);
    assert.ok(await page.waitFor(`document.body.textContent.includes('can\u2019t be cut')`, 4000));
    assert.ok(await page.evaluate(`!!${title('East')}`));
    await page.press('a', mod);
    const layerMenu = await menuAt(page, await at(page, 'East'));
    assert.ok(!layerMenu.includes('Open full window'), layerMenu.join(', '));
    await focus('East');
    await page.press('Delete');
    const landed = name => `document.activeElement === ${title(name)}`;
    assert.ok(await page.waitFor(landed('West'), 3000), 'next');
    await page.press('z', mod);
    assert.ok(await page.waitFor(title('East')));
    await page.evaluate(`${title('East')}.focus()`);
    await page.press('z', { ...mod, shift: true });
    assert.ok(await page.waitFor(landed('West'), 5000), 'next after redo');
    await focus('West');
    await page.press('Delete');
    assert.ok(await page.waitFor(landed('Main'), 5000), 'previous');
    await page.press('F6');
    await page.press('F6', { shift: true });
    assert.ok(await page.waitFor(landed('Main'), 3000), 'return to the last title');
  });

  it('a second finger hands an unfinished pencil stroke to pinch zoom', async t => {
    const sample = project('ink', { Main: {} });
    const page = await editor(t, sample);
    await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await page.press('p');
    const stroke = (type, ...points) => page.cdp('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
    const boardSize = () => page.evaluate(`${frame('Main')}.getBoundingClientRect().width`);
    const width = await boardSize();
    const a = [120, 300], b = [170, 350];
    await stroke('touchStart', a);
    await stroke('touchMove', b);
    await stroke('touchStart', b, [280, 350]);
    await stroke('touchMove', b, [360, 350]);
    await stroke('touchEnd');
    assert.ok(await until(async () => (await boardSize()) > width * 1.2, 5000), 'pinch changed camera');
    assert.equal(Object.keys(sample.read().notes || {}).length, 0);
    const path = [70, 240];
    await stroke('touchStart', path);
    await stroke('touchMove', [120, 260]);
    await stroke('touchMove', [160, 295]);
    await stroke('touchEnd');
    assert.ok(await until(() => Object.values(sample.read().notes || {}).some(note => note.kind === 'pen'), 6000), 'single-finger drawing remains armed');
  });

  it('shows a floating percentage up to 599 pixels and resets it with a double click', async t => {
    const page = await editor(t, project('zoom', { Main: {} }));
    const resize = width => page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
    const readout = query('[data-zoom-readout]');
    await resize(600);
    await page.press('=', mod);
    await pause(300);
    assert.equal(await page.evaluate(`!!${readout}`), false);
    await resize(599);
    await pause(300);
    await page.press('-', mod);
    assert.ok(await page.waitFor(readout, 3000));
    await page.clickTimes(...await startOf(page, readout), 2);
    assert.ok(await page.waitFor(`${readout}?.textContent === '100%'`, 3000));
    await page.press('f', mod);
    assert.ok(await page.waitFor('!' + readout, 3000));
  });

  it('a still screen in a running prototype reopens in Play, even without interactive metadata', async t => {
    const page = await editor(t, project('reopen', { Main: {}, South: {} }));
    await page.click(...await startOf(page, title('Main')));
    await page.press('Enter', mod);
    const runs = `${query('[data-play-control="back"]')} && ${frame('Main')} && location.hash.startsWith('#play-')`;
    assert.ok(await page.waitFor(runs, 5000), 'prototype starts');
    await page.reload({ ready: loaded('Main') });
    assert.ok(await page.waitFor(runs, 5000), 'prototype starts after reload');
  });

  it('a compact cover skips pieces and shows the top of a tall card within its pixel budget', async t => {
    const page = await editor(t, project('portrait', { Main: { frameless: true }, South: { w: 1000, h: 4800 } }));
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 590, height: 800, deviceScaleFactor: 1, mobile: false });
    await page.evaluate('document.dispatchEvent(new CustomEvent("showthumbnailframe"))');
    const captured = query('[data-design-cover="ready"] iframe');
    assert.ok(await page.waitFor(captured, 6000));
    assert.deepEqual(await page.evaluate(`[${captured}.title, ${captured}.offsetHeight]`), ['South.dc.html', 1500]);
  });

  it('uses the whole board menu for an inactive layer row, including a locked row', async t => {
    const page = await editor(t, project('outline', { Main: {}, South: {} }));
    await page.click(...await at(page, 'Main'));
    await page.press('\\', mod);
    const tree = query('[role=tree][aria-label="Layers"]');
    assert.ok(await page.waitFor(tree));
    const row = word => `[...${tree}.querySelectorAll('[data-outline-row="South.dc.html"]')].findLast(item => item.textContent.includes(${JSON.stringify(word)}))`;
    const reach = async word => {
      for (let depth = 0; depth < 3; ++depth) {
        if (await page.evaluate(`!!${row(word)}`)) break;
        const selector = '[data-outline-board="South.dc.html"][aria-expanded="false"],[data-outline-row="South.dc.html"][aria-expanded="false"]';
        await page.evaluate(`${query(selector)}?.querySelector('[aria-label="Expand"]')?.click()`);
        await pause(250);
      }
      assert.ok(await page.waitFor(row(word), 3000), await page.evaluate(tree + '.innerText'));
      return page.evaluate(`(() => {
        const item = ${row(word)};
        item.scrollIntoView({ block: 'center' });
        const r = item.getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2];
      })()`);
    };
    const whole = names => names.includes('Open full window');
    assert.ok(whole(await menuAt(page, await reach('South rides'))));
    assert.ok(whole(await menuAt(page, await reach('Platform 6'))));
    await page.click(...await reach('South rides'));
    assert.ok(!whole(await menuAt(page, await reach('South rides'))));
    assert.ok((await menuAt(page, await reach('Platform 6'))).includes('Unlock'));
    await page.evaluate(`${row('South rides')}.focus()`);
    await page.press('a', mod);
    assert.ok(await page.waitFor(`${row('Afternoon trains')}?.getAttribute('aria-selected') === 'true'`, 1300));
  });

  it('viewer menus are usable on the pointed item and exclude editing actions', async t => {
    const sample = project('menus', { Main: {}, East: {} }, {
      notes: { lunch: { kind: 'sticky', text: 'Platform change', x: 20, y: 410, w: 170, h: 110 } },
    });
    const local = 'local-owner';
    const sharing = createTypeServer({
      assetsDir, idleMs: 0, secret: local, lanAddresses: () => [], isLocal: req => !!req.headers['x-test-owner'],
    });
    await sharing.listen();
    t.after(() => sharing.stop());
    const { url, id } = await sharing.open({ root: sample.root, type: 'design' });
    const response = await fetch(new URL('/__open-artifacts/share', url), {
      method: 'POST', headers: { authorization: 'Bearer ' + local, 'x-test-owner': 'yes', 'content-type': 'application/json' },
      body: JSON.stringify({ id, lan: true }),
    });
    const { links } = await response.json();
    const login = query('input[name=name]');
    const page = await browser.load(links.viewer.url, { ready: login });
    t.after(() => page.close());
    await typeInto(page, login, 'Remy');
    await page.press('Enter');
    const shell = query('iframe[name="open-artifacts-shell"]');
    const doc = shell + '?.contentDocument';
    const inEditor = expr => expr.replaceAll('document.', doc + '?.');
    assert.ok(await page.waitFor(inEditor(loaded('Main') + ' && ' + loaded('East')), 12000));
    await pause(650);
    const spot = name => page.evaluate(`(() => {
      const host = ${shell}.getBoundingClientRect();
      const box = ${inEditor(frame(name))}.getBoundingClientRect();
      return [host.x + box.x + box.width / 3, host.y + box.y + box.height / 4];
    })()`);
    const menus = async point => {
      const active = inEditor(menu);
      await page.rightClick(...point);
      assert.ok(await page.waitFor(active));
      const labels = await page.evaluate(`[...${active}.querySelectorAll('[role=menuitem]')].map(row => row.textContent.split(/[\\u2318\\u21e7\\u2325]/)[0].trim())`);
      await page.press('Escape');
      assert.ok(await page.waitFor('!' + active));
      return labels;
    };
    const one = ['Copy', 'Copy link to artboard'];
    const whole = [...one, 'Open full window'];
    const onPage = ['Select all', 'Copy link to page', 'Fit artboards'];
    assert.deepEqual(await menus(await spot('Main')), one);
    assert.deepEqual(await menus(await spot('East')), whole);
    await page.click(...await spot('Main'));
    await page.click(...await spot('East'), { shift: true });
    assert.deepEqual(await menus(await spot('East')), whole);
    assert.deepEqual(await menus(await spot('Main')), one);
    const empty = await page.evaluate(`(() => {
      const shell = ${shell}.getBoundingClientRect();
      const f = ${inEditor(frame('East'))}.getBoundingClientRect();
      return [shell.x + shell.width / 2, shell.y + f.bottom + 22];
    })()`);
    await page.click(...empty);
    assert.deepEqual(await menus(empty), onPage);
    const sticky = await page.evaluate(`(() => {
      const shell = ${shell}.getBoundingClientRect(), bounds = ${inEditor(frame('Main'))}.getBoundingClientRect();
      const zoom = bounds.width / 440;
      return [shell.left + bounds.left + 80 * zoom, shell.top + bounds.top + 465 * zoom];
    })()`);
    assert.deepEqual(await menus(sticky), onPage);
    assert.deepEqual(page.problems, []);
  });

  it('keeps the play bars clear of interactive content and unrelated points between the corner buttons', async t => {
    const page = await editor(t, project('play-hover', { Main: { is_interactive: true, expand: 'fill' } }));
    await clickOn(page, query('[aria-label="Play"]'), 'play button');
    const inFill = query('[data-testid="dc-screen-fill"] iframe');
    assert.ok(await page.waitFor(inFill + '?.contentDocument?.querySelector("h1")', 3000));
    await page.evaluate(`(() => {
      const doc = ${inFill}.contentDocument;
      const control = doc.createElement('button');
      control.style.cssText = 'position:fixed;left:20px;top:8px;width:100px;height:48px;z-index:100';
      control.textContent = 'Map';
      doc.body.append(control);
    })()`);
    const away = query('[data-bars-resting]');
    const move = (x, y) => page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await move(400, 380);
    assert.ok(await page.waitFor(away, 4500));
    await move(65, 30);
    await pause(220);
    assert.ok(await page.evaluate('!!' + away), 'control underneath stays usable');
    await move(700, 30);
    await pause(220);
    assert.ok(await page.evaluate('!!' + away), 'a gap between buttons');
    const button = query('[data-play-control="panel"]');
    const [left, top] = await startOf(page, button);
    await move(left, top);
    assert.ok(await page.waitFor('!' + away, 2500), 'right corner controls');
  });

  it('keeps a comment on the same text when a full-window preview scrolls', async t => {
    const sample = project('comment-watch', { Main: {} });
    const { url } = await server.open({ root: sample.root, type: 'design' });
    const shell = query('iframe[name="open-artifacts-shell"]');
    const doc = shell + '?.contentDocument';
    const inside = s => doc + '?.querySelector(' + JSON.stringify(s) + ')';
    const main = inside('iframe[data-board="Main.dc.html"]');
    const page = await browser.load(new URL('#play-main', url).href, { ready: main + '?.contentDocument?.querySelector("p")', settle: 600 });
    t.after(() => page.close());
    const pinned = inside('[data-comment-layer]') + '?.shadowRoot?.querySelector("[data-comment-draft]")';
    const onBoard = inside('[data-comment-view]');
    assert.ok(await page.waitFor(onBoard, 2500));
    await page.evaluate(`(() => {
      const frame = ${main};
      frame.contentDocument.body.style.height = '2800px';
      frame.contentWindow.scrollTo(0, 24);
    })()`);
    await page.evaluate(`${query('[data-comments-button] button')}.click()`);
    assert.ok(await page.waitFor(inside('[data-comment-capture]'), 3000));
    await page.click(...await page.evaluate(`(() => {
      const target = ${main};
      const origin = ${shell}.getBoundingClientRect(), rect = target.getBoundingClientRect();
      const scale = rect.width / target.offsetWidth;
      const p = target.contentDocument.querySelector('p').getBoundingClientRect();
      return [origin.x + rect.x + (p.left + 30) * scale, origin.y + rect.y + (p.top + 25) * scale];
    })()`));
    assert.ok(await page.waitFor(pinned, 3000));
    const y = `${pinned}.getBoundingClientRect().y`;
    const before = await page.evaluate(y);
    await page.evaluate(`${main}.contentWindow.scrollBy(0, 42)`);
    assert.ok(await until(async () => (await page.evaluate(y)) < before - 15, 2500), 'draft moved with the preview');
    assert.deepEqual(page.problems, []);
  });

  it('returns the insertion point or selected words when a request is dismissed or sent', async t => {
    const page = await editor(t, project('return-field', { Main: {} }));
    const ask = query('[data-agent-request] textarea');
    const original = query('#draft-origin');
    const launch = async () => {
      await page.evaluate(`(() => {
        const field = ${original} || document.body.appendChild(document.createElement('input'));
        field.id = 'draft-origin';
        field.value = 'Afternoon';
        field.focus();
        field.setSelectionRange(2, 7);
      })()`);
      await clickOn(page, `[...document.querySelectorAll('button')].find(item => item.textContent.trim() === 'Ask agent')`, 'open request');
      assert.ok(await page.waitFor(`${ask} && document.activeElement === ${ask}`, 2500), 'request area');
    };
    const restored = async start => assert.ok(await page.waitFor(`document.activeElement === ${original} && ${original}.selectionStart === ${start} && ${original}.selectionEnd === 7`, 2500), 'text selection');
    await launch();
    await page.press('Escape');
    await restored(2);
    await launch();
    await page.type('Adjust the spacing');
    await page.press('Enter', mod);
    await restored(7);
  });


  it('shows a visible progress icon and delayed hints without repeating the icon in the status text', async t => {
    const sample = project('waiting', { Main: { page: 'later' } }, {
      pages: [{ id: 'here', name: 'Opening' }, { id: 'later', name: 'Detail' }],
      launch: { page: 'here', view: 'canvas' },
    });
    const page = await editor(t, sample, { ready: query('[data-canvas-surface]') });
    const file = path.join(sample.root, 'project', 'Main.dc.html');
    const write = name => fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/<h1>[^<>]*<\/h1>/, '<h1>' + name + '</h1>'));
    write('Morning');
    const mark = query('[role="status"] svg[aria-hidden="true"].opacity-100');
    assert.ok(await page.waitFor(mark, 5000), 'progress visible while the agent writes a different page');
    assert.deepEqual(await page.evaluate(`(() => {
      const svg = ${mark}, style = getComputedStyle(svg);
      return [style.display, style.visibility, style.opacity, svg.parentElement.textContent.includes('working')];
    })()`), ['block', 'visible', '1', true]);
    const hint = query('[data-creation-tip]');
    assert.equal(await page.evaluate('!!' + hint), false);
    await pause(2500);
    write('Evening');
    assert.ok(await page.waitFor(`${hint}?.textContent.length > 0`, 8000));
  });


  it('reads the deleted piece by its sole layer and falls back to its title for several roots', async t => {
    const sample = project('piece-delete', { Solo: { frameless: true }, Pair: { frameless: true } });
    const file = name => path.join(sample.root, 'project', name + '.dc.html');
    const one = fs.readFileSync(file('Solo'), 'utf8').replace('<section>', '<section data-label="Rail schedule">');
    fs.writeFileSync(file('Solo'), one);
    fs.writeFileSync(file('Pair'), one.replace('</x-dc>', '<p>Return journey</p></x-dc>'));
    const page = await editor(t, sample);
    const remove = async (name, words) => {
      await page.click(...await at(page, name));
      await page.press('Delete');
      assert.ok(await page.waitFor('!' + frame(name), 2500), name + ' removed');
      assert.ok(await page.waitFor(`document.body.textContent.includes(${JSON.stringify(words)})`, 2500), 'read ' + words);
    };
    await remove('Solo', 'Section, Rail schedule deleted');
    await remove('Pair', 'Pair deleted');
  });


  it('undoing a duplicate returns to the original title even with another board next to the copy', async t => {
    const page = await editor(t, project('undo-neighbor', { Main: {}, East: { x: 1100 } }));
    await page.click(...await startOf(page, title('Main')));
    await page.press('d', mod);
    const focused = 'document.activeElement?.dataset.boardTitle';
    assert.ok(await page.waitFor(`${focused} && !['Main.dc.html', 'East.dc.html'].includes(${focused})`, 2500), 'copied title');
    await page.press('z', mod);
    assert.ok(await page.waitFor(`document.activeElement === ${title('Main')}`, 2500), 'original title');
  });
});
