import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { boardShown, clickOn, settledMiddleOf } from './lib/editor.mjs';
import { until } from './lib/http.mjs';
import { browserOff, install, removeTmp, skipFor, tmpDir, typePath } from './lib/target.mjs';

const shot = screenshots();
const ready = boardShown('document.querySelector(\'[aria-label="Board tools"]\')');
const query = css => `document.querySelector(${JSON.stringify(css)})`;
const menu = label => `[...document.querySelectorAll('[role^="menuitem"]')].find(row => row.textContent.trim().startsWith(${JSON.stringify(label)}))`;
const picture = svg => 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
const artwork = (svg, x, y) => ({ type: 'image', x, y, w: 280, h: 220, src: picture(svg), by: 'agent' });
const mouse = (page, type, x, y) => page.cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });

function savedSvg(src) {
  const payload = src.substring(src.indexOf(',') + 1);
  return src.includes(';base64,') ? Buffer.from(payload, 'base64').toString() : decodeURIComponent(payload);
}

describe('whiteboard illustrations', { skip: skipFor('whiteboard') || browserOff || !findChrome() }, () => {
  let browser, server;
  before(async () => {
    server = cli(install(typePath('whiteboard')).dir, {
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('art-state'), HOME: tmpDir('art-home'),
    });
    browser = await launch({ width: 1280, height: 900 });
    await browser.downloadsTo(tmpDir('art-downloads'));
  });
  after(async () => {
    await browser?.close();
    await server?.run(['stop']);
    removeTmp();
  });

  async function board(t, objects, options = {}) {
    const root = tmpDir('art-board');
    const file = key => path.join(root, 'db', key + '.json');
    function write(key, data) {
      fs.mkdirSync(path.dirname(file(key)), { recursive: true });
      fs.writeFileSync(file(key), JSON.stringify(data));
    }
    for (const [id, value] of Object.entries(objects)) write('elements/' + id, value);
    for (const [id, value] of Object.entries(options.paint ?? {})) write('paint/' + id, value);
    write('board/meta', { v: 1, title: 'Workshop', order: Object.keys(objects) });
    const { url } = await server.json(['open', root, '--type', 'whiteboard', '--json']);
    const open = async (query = '') => {
      const tab = await browser.load(url + '?open_artifacts_bench=1' + query, { ready });
      t.after(() => tab.close());
      return tab;
    };
    const page = await open(options.query);
    const read = id => JSON.parse(fs.readFileSync(file('elements/' + id), 'utf8'));
    return { page, read, open, root };
  }

  it('saves editable figures on either side of a workbench and leaves locked and personal art alone', async t => {
    const scene = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 280 220">' +
      '<g id="joiner" data-person="floor 152 201; who Gil; wear apron; near raise; over arms"/>' +
      '<g id="bench"><rect x="60" y="126" width="159" height="75" fill="#b09667"/></g>' +
      '<g id="joiner-front"/></svg>';
    const { page, read } = await board(t, {
      scene: artwork(scene, -140, -110),
      held: { ...artwork(scene, 160, -110), locked: true },
      own: { ...artwork(scene, -440, -110), by: undefined },
    });
    const markup = (id = 'scene') => savedSvg(read(id).src);
    assert.ok(await until(() => markup().includes('data-drawn=')), 'the generated layers are saved');
    const result = markup();
    const [behind, inFront] = result.split('id="bench"');
    assert.match(behind, /id="joiner".*<path/);
    assert.match(inFront, /id="joiner-front".*<path/);
    assert.equal(markup('held'), scene);
    assert.equal(markup('own'), scene);
    await shot(page, 'art-figures.png');
    await page.reload({ ready });
    assert.equal(markup(), result);
    assert.deepEqual(page.problems, []);
  });

  it('preserves a saved silhouette while drawing another person on the same board', async t => {
    const saved = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 240">' +
      '<g id="host" data-person="floor 200 228; who Jae; over arms" data-drawn="xjcxhb.192">' +
      '<g><circle cx="200" cy="50" r="18"/><path d="M172 80H228V228H172Z"/></g></g>' +
      '<g id="desk"><rect x="120" y="120" width="160" height="110" fill="#e8c697"/></g>' +
      '<g id="host-front" data-drawn="xjcxhb.192"><g><path d="M160 90H240V135H220V102H180V135H160Z"/></g></g></svg>';
    const fresh = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 240">' +
      '<g id="guest" data-person="floor 240 225; who Kit; near wave; "/></svg>';
    const { page, read } = await board(t, {
      host: { ...artwork(saved, -482, -120), w: 480, h: 240 },
      guest: { ...artwork(fresh, 2, -120), w: 480, h: 240 },
    });
    const svg = id => savedSvg(read(id).src);
    assert.ok(await until(() => svg('guest').includes('yfw1h8.192')), 'the empty group was filled');
    assert.equal(svg('host'), saved);
    await page.reload({ ready });
    assert.equal(svg('host'), saved);
    assert.deepEqual(page.problems, []);
  });

  it('shows two crossing erasures while drawing and keeps the exposed color in a saved picture', async t => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="50 -12 280 220" stroke="none">' +
      '<g id="base"><rect x="50" y="-12" width="280" height="220" fill="#078749"/></g>' +
      '<g id="panel"><rect x="92" y="8" width="200" height="186" fill="#df553e"/></g>' +
      '<g id="tile"><rect x="126" y="38" width="135" height="102" fill="#2159e4"/></g></svg>';
    const { page, read, root } = await board(t, { panes: { ...artwork(svg, -140, -110), style: 'comic' } });
    const item = '#wb-panes';
    const px = (u, v) => page.evaluate(`(() => {
      const { x, y, width, height } = ${query(item)}.getBoundingClientRect();
      return [x + width * ${u} / 280, y + height * ${v} / 220];
    })()`);
    const marks = () => {
      const dir = path.join(root, 'db', 'paint');
      return fs.existsSync(dir) ? fs.readdirSync(dir).filter(file => file.startsWith('panes~')).flatMap(file =>
        Object.values(JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')).brushed ?? {})) : [];
    };
    const drag = async (a, b, during) => {
      const [x, y] = await px(...a);
      const [tx, ty] = await px(...b);
      await mouse(page, 'mousePressed', x, y);
      for (let i = 1; i <= 8; i++) await mouse(page, 'mouseMoved', x + (tx - x) * i / 8, y + (ty - y) * i / 8);
      await during?.();
      await mouse(page, 'mouseReleased', tx, ty);
    };
    const draw = query('[data-testid="wb-brush"]');
    const slot = name => query(`.wb-brush-tray [data-slot="${name}"]`);
    await page.click(...await px(105, 71));
    assert.ok(await page.waitFor(draw, 3000));
    await clickOn(page, draw);
    assert.ok(await page.waitFor(slot('away')));
    await clickOn(page, slot('away'));
    const hover = async (u, v) => {
      const [x, y] = await px(u, v);
      await page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
    };
    const loaded = layer => `[...document.querySelectorAll('#wb-panes .wb-under')].some(n =>
      n.dataset.wbLayerUnder === ${JSON.stringify(layer)} && n.querySelector('img')?.naturalWidth > 0)`;
    const sampleCrossing = async () => {
      const [x, y] = await px(144, 100);
      const clip = { x: Math.floor(x) - 3, y: Math.floor(y) - 3, width: 6, height: 6, scale: 1 };
      const capture = await page.cdp('Page.captureScreenshot', { format: 'png', clip });
      return page.evaluate(`(async () => {
        const image = new Image();
        image.src = 'data:image/png;base64,${capture.data}';
        await image.decode();
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0, 6, 6);
        return [...ctx.getImageData(3, 3, 1, 1).data];
      })()`);
    };
    await hover(90, 100);
    assert.ok(await page.waitFor(loaded('tile'), 4000), 'hovering loads the picture below the first layer');
    await drag([90, 100], [194, 100]);
    assert.ok(await until(() => marks().length === 1), 'the first cut is saved');
    const masks = `[...document.querySelectorAll('${item} .wb-under:not([data-wb-preparing])')]`;
    await hover(144, 100);
    assert.ok(await page.waitFor(loaded('panel'), 4000), 'the eraser can now reach the panel');
    assert.ok(await page.waitFor(loaded('panel\ntile'), 4000), 'hovering an erasure loads the doubly exposed image');
    const [r, g, b] = await sampleCrossing();
    assert.ok(r > g && r > b, 'the hovered cut still shows the panel');
    await drag([144, 188], [144, 39], async () => {
      assert.ok(await page.waitFor(`${masks}.length === 3`), 'crossing mask appears before release');
      assert.ok(await page.evaluate(`${masks}.some(el => decodeURIComponent(el.style.maskImage).includes('id="i1"'))`));
      const [red, green, blue] = await sampleCrossing();
      assert.ok(green > red && green > blue, 'the crossing reveals the base while drawing');
      await shot(page, 'art-crossing.png');
    });
    const [red, green, blue] = await sampleCrossing();
    assert.ok(green > red && green > blue, 'the base stays visible after release');
    assert.ok(await until(() => marks().length === 2));
    assert.deepEqual(marks().map(mark => [mark.layer, mark.from]).sort(), [['panel', '50,-12'], ['tile', '50,-12']]);
    await clickOn(page, slot('line'));
    await drag([46, 37], [96, 37]);
    assert.ok(await until(() => marks().length === 3));
    const savedInk = marks().find(stroke => stroke.tool === 'line');
    assert.equal(savedInk.from, '50,-12');
    const sampleColors = async () => page.evaluate(`(async () => {
      const doc = JSON.parse(await window.__openArtifactsWhiteboard.boardFile());
      const picture = doc.items.find(item => item.src);
      const photo = new Image();
      photo.src = picture.src;
      await photo.decode();
      const ctx = Object.assign(document.createElement('canvas'), { width: 280, height: 220 }).getContext('2d');
      ctx.drawImage(photo, 0, 0, 280, 220);
      return [[144,100],[111,100],[144,76],[98,68]].map(([x,y]) => [...ctx.getImageData(x,y,1,1).data]);
    })()`, { timeout: 30000 });
    const colors = await sampleColors();
    const primary = colors.map(([r,g,b,a]) => a ? [r,g,b].indexOf(Math.max(r,g,b)) : -1);
    assert.deepEqual(primary, [1, 0, 2, 2], JSON.stringify(colors));
    await page.press('Escape');
    const layers = query('[data-wb-layers]');
    assert.ok(await page.waitFor(layers));
    await clickOn(page, layers);
    assert.ok(await page.waitFor(query('[role="menu"] .wb-brushed')), 'layer thumbnails include the saved stroke');
    await shot(page, 'art-layer-menu.png');
    await page.press('Escape');
    await page.clickTimes(...await px(99, 68), 2);
    assert.ok(await page.waitFor(query('[data-wb-layer-frame]')));
    await drag([99, 68], [259, 68], async () => {
      assert.ok(await page.waitFor(query(item + '[data-wb-layer-preview]')), 'preview moves the cut with the tile');
      assert.equal(read('panes').w, 280);
      await shot(page, 'art-layer-drag.png');
    });
    assert.ok(await until(() => read('panes').w > 300), 'moving beyond the right edge grows the viewport');
    const expanded = read('panes');
    const mod = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
    await page.press('z', mod);
    assert.ok(await until(() => read('panes').w === 280), 'undo restores the starting frame');
    assert.ok(await page.waitFor(`${masks}.length === 3`));
    await page.press('z', { ...mod, shift: true });
    assert.ok(await until(() => read('panes').w === expanded.w), 'redo restores the expanded frame');
    assert.equal(read('panes').src, expanded.src);
    await page.reload({ ready });
    assert.ok(await page.waitFor(query(item + ' .wb-brushed')));
    assert.deepEqual(marks().find(mark => mark.tool === 'line'), savedInk);
    assert.ok(await page.waitFor(`${masks}.length === 2`), 'the erasures cease to cross after the move');
    await shot(page, 'art-layer-reopen.png');
    assert.deepEqual(page.problems, []);
  });

  it('positions both older and translated strokes inside a crop on opening and export', async t => {
    const glass = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-40 -20 280 220" class="of 10 20 220 180" stroke="none">' +
      '<g id="green"><rect x="10" y="20" width="220" height="180" fill="#258c4d"/></g>' +
      '<g id="edge"><circle cx="210" cy="35" r="10" fill="#d4d078"/></g></svg>';
    const line = (x, y, color) => {
      const x0 = (x * 20).toString(36), y0 = (y * 20).toString(36);
      const points = [x0 + ',' + y0 + ',0,0', (60 * 20).toString(36) + ',0,0,k'].join(' ');
      return { tool: 'line', style: 'comic', size: 2, unit: 0.55, zoom: 1, seed: 47, points, color, layer: 'green' };
    };
    const brushed = {
      '000000000017': { ...line(40, 30, '#dc182a'), from: '30,40' },
      '000000000018': line(60, 80, '#325dd1'),
    };
    const base = { ...artwork(glass, -140, -110), style: 'comic', crop: { zoom: 2, x: 0.5, y: 0.5 }, paint: { ink: true } };
    const { page, root } = await board(t, { label: base }, { paint: { 'label~ink': { brushed } } });
    const saved = () => JSON.parse(fs.readFileSync(path.join(root, 'db/paint/label~ink.json'), 'utf8')).brushed;
    for (let pass = 0; pass < 2; pass++) {
      if (pass) await page.reload({ ready });
      const lines = 'document.querySelectorAll("#wb-label .wb-edit-line")';
      assert.ok(await page.waitFor(`${lines}.length === 2`));
      const positions = await page.evaluate(`(() => {
        const frame = document.getElementById('wb-label').getBoundingClientRect();
        return [...${lines}].map(node => {
          const box = node.getBoundingClientRect();
          return [Math.round((box.left - frame.left) * 280 / frame.width), Math.round((box.top - frame.top) * 220 / frame.height)];
        });
      })()`);
      assert.deepEqual(positions, [[80,70], [80,130]]);
      const colors = await page.evaluate(`(async () => {
        const file = JSON.parse(await window.__openArtifactsWhiteboard.boardFile());
        const image = new Image();
        image.src = file.items[0].src;
        await image.decode();
        const ctx = Object.assign(document.createElement('canvas'), { width: 280, height: 220 }).getContext('2d');
        ctx.drawImage(image, 0, 0, 280, 220);
        return [70,100,130].map(y => [...ctx.getImageData(140, y, 1, 1).data]);
      })()`, { timeout: 18000 });
      assert.deepEqual(colors.map(([r,g,b,a]) => a ? [r,g,b].indexOf(Math.max(r,g,b)) : -1), [0,1,2], JSON.stringify(colors));
    }
    await shot(page, 'art-crop.png');
    assert.deepEqual(saved(), brushed);
    const box = await page.evaluate(`(() => { const {x, y, width, height} = ${query('#wb-label')}.getBoundingClientRect(); return {x, y, width, height}; })()`);
    const point = (u, v) => [box.x + (u / 280) * box.width, box.y + (v / 220) * box.height];
    await page.click(...point(120, 95));
    const edit = query('[data-testid="wb-brush"]');
    assert.ok(await page.waitFor(edit));
    await clickOn(page, edit);
    const pen = query('.wb-brush-tray [data-slot="line"]');
    assert.ok(await page.waitFor(pen));
    await clickOn(page, pen);
    await mouse(page, 'mousePressed', ...point(35, 169));
    await mouse(page, 'mouseMoved', ...point(104, 173));
    await mouse(page, 'mouseReleased', ...point(104, 173));
    assert.ok(await until(() => Object.keys(saved()).length === 3));
    const after = saved();
    assert.deepEqual(after['000000000017'], brushed['000000000017']);
    assert.deepEqual(after['000000000018'], { ...brushed['000000000018'], from: '10,20' });
    const mod = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
    await page.press('z', mod);
    assert.ok(await until(() => Object.keys(saved()).length === 2));
    assert.deepEqual(saved()['000000000018'], after['000000000018']);
    await page.press('z', { ...mod, shift: true });
    assert.ok(await until(() => Object.keys(saved()).length === 3));
    assert.deepEqual(saved(), after);
    await page.press('Escape');
    const shifted = { ...base, id: 'label', paint: undefined, brushed: after, src: picture(glass.replace('of 10 20 220 180', 'of 16 26 214 174')) };
    const paths = 'document.querySelectorAll("#wb-label .wb-edit-line")';
    const positions = () => page.evaluate(`[...${paths}].map(path => {
      const frame = document.getElementById('wb-label').getBoundingClientRect();
      const box = path.getBoundingClientRect();
      return [Math.round((box.x - frame.x) * 280 / frame.width), Math.round((box.y - frame.y) * 220 / frame.height)];
    })`);
    const beforeMove = await positions();
    assert.equal(beforeMove.length, 3);
    assert.equal(await page.evaluate(`window.__openArtifactsWhiteboard.show([${JSON.stringify(shifted)}])`), 1);
    assert.ok(await page.waitFor(`[...${paths}].some(node => node.getAttribute("d").startsWith("M54.00 74.00"))`), 'the earlier stroke was rebased');
    assert.deepEqual(await positions(), beforeMove);
    assert.deepEqual(page.problems, []);
  });

  it('finishes a wet brush stroke beyond the temporary canvas and keeps both endpoints on reload', async t => {
    const { page } = await board(t, {
      card: { type: 'shape', x: -80, y: -100, w: 160, h: 70, kind: 'rect', color: 'mint' },
    });
    const marker = query('.wb-case [data-slot="marker"]');
    await clickOn(page, query('[aria-label="Board tools"] button[aria-label="Draw"]'));
    assert.ok(await page.waitFor(marker));
    await clickOn(page, marker);
    assert.ok(await page.waitFor(`${marker}.getAttribute('aria-pressed') === 'true'`));
    const wet = query('.wb-wet-ink canvas');
    const image = query('image.wb-wet');
    await mouse(page, 'mousePressed', 345, 510);
    await mouse(page, 'mouseMoved', 410, 524);
    assert.ok(await page.waitFor(wet));
    const edge = Math.ceil(await page.evaluate(`${wet}.getBoundingClientRect().right`));
    const end = edge + 180;
    for (let x = 445; x <= end; x += 52) await mouse(page, 'mouseMoved', x, 510);
    await mouse(page, 'mouseMoved', end, 510);
    await mouse(page, 'mouseReleased', end, 510);
    assert.ok(await page.waitFor(`!${wet} && ${image}`, 10000), 'a complete stroke replaces the live canvas');
    const extent = await page.evaluate(`(() => { const box = ${image}.getBoundingClientRect(); return [box.left, box.right]; })()`);
    assert.ok(extent[0] < 360 && extent[1] > edge + 120, JSON.stringify({ extent, edge }));
    const readPixels = () => page.evaluate(`(async () => {
      const painted = new Image();
      painted.src = ${image}.getAttribute('href');
      await painted.decode();
      const w = painted.width, h = painted.height;
      const ctx = Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d');
      ctx.drawImage(painted, 0, 0);
      const band = Math.ceil(w / 12);
      return [0, w - band].map(x => ctx.getImageData(x, 0, band, h).data.some((value, index) => index % 4 === 3 && value > 50));
    })()`);
    assert.deepEqual(await readPixels(), [true, true]);
    await page.reload({ ready });
    assert.ok(await page.waitFor(image, 10000));
    assert.deepEqual(await readPixels(), [true, true]);
    await shot(page, 'art-wet.png');
    assert.deepEqual(page.problems, []);
  });

  it('paints the four textured looks in workers and saves the rendered image', async t => {
    const looks = ['draft', 'marker', 'watercolor', 'paper'];
    const drawing = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="15 9 280 220" stroke="currentColor" stroke-width="2.3">' +
      '<g id="sheet"><rect x="53" y="52" width="160" height="126" fill="#ecc161"/></g>' +
      '<g id="form" transform="translate(24 -8)"><path d="M54 140L150 42L222 154Z" fill="#257791"/></g></svg>';
    const { page } = await board(t, Object.fromEntries(looks.map((style, index) => [
      style, { ...artwork(drawing, index % 2 ? 8 : -288, index > 1 ? 7 : -227), style },
    ])));
    const textured = looks.map(name => `${query('#wb-' + name + ' .wb-image-clip > img')}?.src.startsWith('blob:')`).join(' && ');
    assert.ok(await page.waitFor(textured, 12000), 'all looks have painted bitmaps');
    const png = await page.evaluate('window.__openArtifactsWhiteboard.picture("png")', { timeout: 30000 });
    assert.ok(png?.length > 3500);
    await shot(page, 'art-media.png');
    assert.deepEqual(page.problems, []);
  });

  it('remembers Sticker peel only in previews and restores it with Reset all', async t => {
    const { page, open } = await board(t, {
      sample: { type: 'shape', x: -80, y: -40, w: 160, h: 80, kind: 'rect', color: 'mint' },
    }, { query: '&tweaks=1' });
    const zoom = query('button[aria-label^="Zoom "][aria-haspopup="menu"]');
    const peel = menu('Sticker peel');
    const showFlags = async tab => {
      await clickOn(tab, zoom);
      assert.ok(await tab.waitFor(menu('Flags'), 1500));
      await clickOn(tab, menu('Flags'));
      assert.ok(await tab.waitFor(peel));
    };
    const drag = async (tab, peels) => {
      await clickOn(tab, query('[aria-label="Board tools"] button[aria-label="Stickers"]'));
      const sticker = query('button[data-sticker-drag]');
      const { x, y } = await settledMiddleOf(tab, sticker);
      await mouse(tab, 'mousePressed', x, y);
      await mouse(tab, 'mouseMoved', x + 15, y - 5);
      await mouse(tab, 'mouseMoved', 820, 380);
      assert.ok(await tab.waitFor(query('.wb-flyer')));
      assert.equal(await tab.evaluate(`Boolean(${sticker}.querySelector('[style*="opacity: 0.22"]') || ${sticker}.style.opacity === '0.22')`), peels);
      await shot(tab, peels ? 'art-peel.png' : 'art-flyer.png');
      await mouse(tab, 'mouseReleased', 820, 380);
      assert.ok(await tab.waitFor('window === top && !document.querySelector(".wb-flyer")'));
    };
    await showFlags(page);
    assert.equal(await page.evaluate(`${peel}.getAttribute('aria-checked')`), 'true');
    assert.equal(await page.evaluate(`[...document.querySelectorAll('[role^="menuitem"][aria-disabled="true"]')].filter(r => r.textContent.includes("Off switch")).length`), 4);
    await clickOn(page, peel);
    assert.ok(await page.waitFor(`${menu('Flags')}?.textContent.includes('1 changed')`));
    await shot(page, 'art-flags.png');
    await page.reload({ ready });
    await drag(page, false);
    assert.deepEqual(page.problems, []);
    const regular = await open();
    await clickOn(regular, zoom);
    assert.equal(await regular.evaluate(`Boolean(${menu('Flags')})`), false);
    await regular.press('Escape');
    await drag(regular, true);
    assert.deepEqual(regular.problems, []);
    const preview = await open('&tweaks=1');
    await showFlags(preview);
    assert.equal(await preview.evaluate(`${peel}.getAttribute('aria-checked')`), 'false');
    await clickOn(preview, menu('Reset all'));
    assert.ok(await preview.waitFor(`${peel}?.getAttribute('aria-checked') === 'true'`));
    assert.ok(await preview.waitFor(`${menu('Flags')}?.textContent.includes('None changed')`));
    assert.deepEqual(preview.problems, []);
  });
});
