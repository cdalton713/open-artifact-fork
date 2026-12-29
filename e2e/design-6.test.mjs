import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import { buttonNamed, chromeSkip, clickOn, middleOf, textIn } from './lib/editor.mjs';
import { launch, useBrowserPool } from './lib/browser.mjs';
import { copyFixture, install, skipFor, tmpDir, typePath } from './lib/target.mjs';
import { cli } from './lib/cli.mjs';
import { png, until } from './lib/http.mjs';
import { filesIn, nextDownload } from './lib/downloads.mjs';
import { readZip } from '../packages/server-sdk/src/zip.ts';

useBrowserPool();

const iframe = `document.querySelector('iframe[data-board="Main.dc.html"]')`;
const sheet = `${iframe}?.contentDocument`;
const find = selector => `${sheet}?.querySelector(${JSON.stringify(selector)})`;
const menu = name => `[...document.querySelectorAll('[role="menuitem"]')].find(row => row.textContent.trim().startsWith(${JSON.stringify(name)}) && row.getAttribute('aria-disabled') !== 'true')`;
const timeout = { timeout: 60_000 };

describe('Design artwork, live crop controls and rendering', { skip: skipFor('design') || chromeSkip() }, () => {
  let browser, server, downloads;
  before(async () => {
    const home = tmpDir('design-artwork');
    const { dir } = install(typePath('design'), 'design-artwork');
    server = cli(dir, { HOME: home, OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(home, 'state'), OPEN_ARTIFACTS_USER: 'E2E' });
    browser = await launch();
    downloads = path.join(home, 'Downloads');
    fs.mkdirSync(downloads, { recursive: true });
    await browser.downloadsTo(downloads);
  });
  after(async () => {
    await browser?.close();
    await server?.run(['stop']).catch(() => {});
  });

  async function check(content, run, prepare, anonymous = false) {
    const folder = path.join(tmpDir('design-artwork-case'), 'work');
    fs.mkdirSync(folder);
    copyFixture('design', folder);
    const file = path.join(folder, 'project', 'Main.dc.html');
    const read = () => fs.readFileSync(file, 'utf8');
    const template = `<x-dc><helmet><style>body{margin:0}</style></helmet>
      <main style="width:880px;height:560px;background:#fafafa;padding:50px;box-sizing:border-box">${content}</main></x-dc>`;
    fs.writeFileSync(file, read().replace(/<x-dc>[\s\S]*?<\/x-dc>/, () => template)
      .replace('return { accent:', "return { stops: [{name:'West'}, {name:'East'}], invalid: [NaN], accent:"));
    prepare?.(folder);
    const { url } = await server.json(['open', folder, '--json']);
    const editor = new URL('index.html', url);
    if (anonymous) editor.searchParams.set('pasteNames', 'anonymous');
    const page = await browser.load(editor.href, { ready: find('main'), settle: 700 });
    const point = (selector, fraction = 0.5) => page.evaluate(`(() => {
      const frame = ${iframe}, bounds = frame.getBoundingClientRect();
      const box = ${find(selector)}.getBoundingClientRect();
      const zoom = bounds.width / frame.offsetWidth;
      return [bounds.x + zoom * (box.x + box.width * ${fraction}), bounds.y + zoom * (box.y + box.height * ${fraction})];
    })()`);
    try {
      await page.cdp('Browser.grantPermissions', { origin: editor.origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
      await run({ page, point, read, folder });
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  }

  async function copy(page, at, format) {
    await page.click(...at);
    await page.rightClick(...at);
    await clickOn(page, menu('Copy as'));
    await clickOn(page, menu(format));
    assert.ok(await page.waitFor(textIn('Copied as ' + format), 12_000), format);
    if (format !== 'PNG') return page.evaluate('navigator.clipboard.readText()');
  }

  it('copies the authored SVG size and gives the animation sheet back after drawing', timeout, () =>
    check('<div id="banner" style="width:185px;height:48px;box-sizing:content-box;padding:8px;background:#c30"></div>', async ({ page, point, read }) => {
      const source = read();
      const width = `${find('#banner')}.offsetWidth`;
      assert.equal(await page.evaluate(width), 201);
      await page.evaluate(`${find('style[data-reduced-motion]')}.replaceChildren('#banner{width:10px!important}')`);
      assert.equal(await page.evaluate(width), 26);
      const svg = await copy(page, await point('#banner'), 'SVG');
      assert.match(svg, /^<svg[^>]*\bwidth="201"/);
      assert.doesNotMatch(svg, /@font-face|<style/);
      assert.equal(await page.evaluate(width), 26);
      assert.equal(read(), source);
    }));

  it('retains origins, line colors and explicit zero widths inside copied HTML', timeout, () =>
    check(`<div id="art" style="width:310px;height:160px;background:#cdf;padding:25px">
      <div style="transform:rotate(15deg);transform-origin:10px 15px;perspective:500px;perspective-origin:12px 7px;
        border:0 solid black;color:red;width:90px;height:42px">Rotation</div></div>`, async ({ page, point }) => {
      const html = await copy(page, await point('#art', 0.04), 'HTML');
      assert.match(html, /transform-origin: 10px 15px/);
      assert.match(html, /perspective-origin: 12px 7px/);
      assert.match(html, /border-left-width: 0px/);
      assert.match(html, /border-left-color: rgb\(0, 0, 0\)/);
    }));

  it('reads plain component lists, clips a comment area and hides only the rear face in print', timeout, () =>
    check(`<section><sc-for list="{{stops}}" as="stop"><p>{{stop.name}}</p></sc-for>
      <div id="front" style="backface-visibility:hidden;rotate:y 0deg">Front</div>
      <div id="back" style="backface-visibility:hidden;rotate:y 180deg">Back</div></section>`, async ({ page }) => {
      const api = `${iframe}.contentWindow.__dc`;
      assert.deepEqual(await page.evaluate(`${api}.copyValues(['stops', 'invalid', 'constructor'])`), { stops: [{ name: 'West' }, { name: 'East' }] });
      const picked = await page.evaluate(`${api}.pickCommentArea({x:-60,y:10,width:120,height:80})`);
      assert.equal(picked.windowShare, 0.5);
      assert.equal(picked.page.width, 880);
      const opacity = id => `getComputedStyle(${find(id)}).opacity`;
      await page.cdp('Emulation.setEmulatedMedia', { media: 'print' });
      assert.ok(await page.waitFor(`${opacity('#back')} === '0'`, 3000));
      assert.equal(await page.evaluate(opacity('#front')), '1');
      await page.cdp('Emulation.setEmulatedMedia', { media: 'screen' });
      assert.ok(await page.waitFor(`${opacity('#back')} === '1'`, 3000), JSON.stringify(await page.evaluate(`[matchMedia('print').matches, ${iframe}.contentWindow.matchMedia('print').matches, ${find('#back')}.getAnimations().map(a=>a.playState), ${opacity('#back')}]`)));
    }));

  it('a mirrored PNG preserves the two colored halves drawn by nested selectors and a range input', timeout, () =>
    check(`<div id="paint" title="north,west" style="width:160px;height:80px;position:relative;scale:-1 1;background:#fff">
      <input type="range" value="20" style="position:absolute;left:60px;top:55px;width:40px"></div>`, async ({ page, point }) => {
      await page.evaluate(`(() => {
        const doc = ${sheet};
        const css = doc.createElement('style');
        css.textContent = '@media (min-width: 100px) { #paint[title="north,west"] { &:is(div,main)::before, &::after { content:""; position:absolute; width:80px; height:48px; backface-visibility:hidden } &::before { background:red } &::after { left:80px; background:blue } } }';
        doc.head.append(css);
      })()`);
      await copy(page, await point('#paint', 0.2), 'PNG');
      const pixels = await page.evaluate(`(async () => {
        const [data] = await navigator.clipboard.read();
        const image = await createImageBitmap(await data.getType('image/png'));
        const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
        context.drawImage(image, 0, 0);
        const sample = x => [...context.getImageData(x, 40, 1, 1).data];
        return [image.width, image.height, sample(40), sample(260)];
      })()`);
      assert.deepEqual(pixels, [320, 160, [0, 0, 255, 255], [255, 0, 0, 255]]);
    }));

  it('print follows 3D ancestors through contents and stops at flattened groups', timeout, () => {
    const flatten = ['opacity:.7', 'overflow:hidden', 'filter:blur(2px)', 'clip-path:inset(1px)',
      'mask-image:linear-gradient(red,blue)', 'mix-blend-mode:screen', 'isolation:isolate'];
    const sequence = [...flatten, ''].map((style, i) => `<div style="transform-style:preserve-3d;transform:rotateY(180deg);${style}">
      <div style="display:contents;transform:rotateY(180deg)"><p id="leaf${i}" style="backface-visibility:hidden;margin:0">Leaf</p></div>
    </div>`).join('');
    return check(`${sequence}<span id="inline" style="backface-visibility:hidden;rotate:y 180deg">Label</span>
      <svg width="32" height="30"><rect id="patch" style="backface-visibility:hidden;rotate:y 180deg" width="12" height="12"/></svg>`, async ({ page }) => {
      const values = `[...${sheet}.querySelectorAll('p, #inline, #patch')].map(item => getComputedStyle(item).opacity)`;
      const normal = Array(flatten.length + 3).fill('1');
      assert.deepEqual(await page.evaluate(values), normal);
      await page.cdp('Emulation.setEmulatedMedia', { media: 'print' });
      const expected = normal.with(flatten.length, '0');
      await page.waitFor(`${values}.includes('0')`, 1500);
      assert.deepEqual(await page.evaluate(values), expected);
      await page.cdp('Emulation.setEmulatedMedia', { media: 'screen' });
      assert.ok(await page.waitFor(`!${values}.includes('0')`, 2000));
    });
  });

  it('a PNG draws native part colors and mixed checkboxes at their actual sizes', timeout, () =>
    check(`<section id="widgets" style="position:relative;background:white;width:300px;height:160px">
      <input title="a,b" type="range" min="2" max="8" value="5" />
      <progress value="0.5" max="1"></progress>
      <meter value="0.5" max="1"></meter>
      <input id="tint" type="checkbox" style="accent-color:#447722" />
      <input id="off" type="checkbox" disabled style="accent-color:#447722" />
      <input id="default" type="checkbox" />
      <div id="scroll"><div style="height:320px"></div></div></section>`, async ({ page, point }) => {
      await page.evaluate(`(() => {
        const doc = ${sheet};
        for (const box of doc.querySelectorAll('[type=checkbox]')) box.checked = box.indeterminate = true;
        const css = doc.createElement('style');
        css.textContent = [
          'html {font-size:20px} #widgets { --mark:#13579b }',
          '#widgets>* {position:absolute;margin:0;left:20px;width:160px;height:20px;appearance:none}',
          '#widgets [type=range] {top:10px}',
          '#widgets [title="a,b"] { &::-webkit-slider-runnable-track { background:#208030;height:1rem }',
          '&::-webkit-slider-thumb {appearance:none;width:20px;height:20px;background:var(--mark)} }',
          '@media (max-width:1px){input::-webkit-slider-thumb {background:red}}',
          '#widgets progress {top:50px}',
          'progress::-webkit-progress-bar {background:#af153e}',
          'progress::-webkit-progress-value {background:#812acc}',
          '#widgets meter {top:90px}',
          'meter::-webkit-meter-bar {background:#4178ce;border:0}',
          'meter::-webkit-meter-optimum-value {background:#cc5522}',
          '#widgets [type=checkbox] {appearance:auto;top:120px;width:24px;height:24px}',
          '#widgets #off {left:70px} #widgets #default {left:120px}',
          '#widgets #scroll {left:200px;top:15px;width:70px;height:120px;overflow-y:scroll}',
          '#scroll::-webkit-scrollbar {width:14px}',
          '#scroll::-webkit-scrollbar-thumb {background:#dd8822}',
          '#scroll::-webkit-scrollbar-track {background:#113355}'
        ].join(' ');
        doc.head.append(css);
      })()`);
      await copy(page, await point('#widgets', 0.03), 'PNG');
      const colors = await page.evaluate(`(async () => {
        const [item] = await navigator.clipboard.read();
        const image = await createImageBitmap(await item.getType('image/png'));
        const ctx = new OffscreenCanvas(image.width, image.height).getContext('2d');
        ctx.drawImage(image, 0, 0);
        const sample = (x, y) => [...ctx.getImageData(x * 2, y * 2, 1, 1).data].slice(0, 3)
          .map(n => n.toString(16).padStart(2, '0')).join('');
        return [[40,20],[100,20],[40,60],[150,60],[40,100],[150,100],[32,125],[32,132],[82,125],[132,125],
          [262,26],[262,100]].map(([x,y]) => sample(x,y));
      })()`);
      assert.deepEqual(colors, ['208030','13579b','812acc','af153e','cc5522','4178ce','447722','ffffff','d1d1d1','0075ff','dd8822','113355']);
    }));

  for (const bound of [true, false]) {
    it('moving a list to an artboard ' + (bound ? 'with a binding keeps the loop' : 'without its data keeps visible rows'), timeout, () =>
      check(`<div id="travel" style="width:230px;height:116px;background:#bec">
        <sc-for list="{{stops}}" as="station"><p style="margin:0"><input type="checkbox" readonly checked="{{$index == 1}}">{{station.name}}</p></sc-for></div>`,
      async ({ page, point, folder }) => {
        const dest = `document.querySelector('iframe[data-board="Box.dc.html"]')`;
        assert.ok(await page.waitFor(`${dest}?.contentDocument?.querySelector('h1')`, 8000));
        const [x, y] = await point('#travel', 0.7);
        const goal = await middleOf(page, dest);
        await page.click(x, y);
        const mouse = (type, u) => page.cdp('Input.dispatchMouseEvent', {
          type, x: x + u * (goal.x - x), y: y + u * (goal.y - y), button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1,
        });
        await mouse('mousePressed', 0);
        for (let i = 1; i <= 10; i++) await mouse('mouseMoved', i / 10);
        await mouse('mouseReleased', 1);
        const read = () => fs.readFileSync(path.join(folder, 'project/Box.dc.html'), 'utf8');
        assert.ok(await until(() => read().includes('travel'), 6000), read());
        assert.equal(read().includes('<sc-for'), bound);
        if (!bound) {
          assert.match(read(), /West[\s\S]*East/);
          const checked = `[...${dest}.contentDocument.querySelectorAll('#travel input')].map(input => input.checked)`;
          assert.ok(await page.waitFor(`${checked}.length === 2`, 4000));
          assert.deepEqual(await page.evaluate(checked), [false, true]);
        }
      }, folder => {
        const file = path.join(folder, 'project/canvas.json');
        const canvas = JSON.parse(fs.readFileSync(file, 'utf8'));
        canvas.boards['Box.dc.html'] = { x: 932, y: 0, w: 330, h: 300 };
        canvas.order.push('Box.dc.html');
        fs.writeFileSync(file, JSON.stringify(canvas));
        const page = fs.readFileSync(path.join(folder, 'project/Main.dc.html'), 'utf8');
        fs.writeFileSync(path.join(folder, 'project/Box.dc.html'), page
          .replace(/<x-dc>[\s\S]*?<\/x-dc>/, '<x-dc><div style="width:320px;height:280px"><h1 class="stops">Destination</h1></div></x-dc>')
          .replace(/stops: \[.*?\],/, bound ? 'stops: [],' : ''));
      }));
  }

  it('a property panel upload waits for the pending edit before writing the replacement', timeout, () =>
    check('<img src="hero.png" style="display:block;width:240px;height:140px">', async ({ page, point, read }) => {
      await page.click(...await point('img'));
      const replace = buttonNamed('Replace\u2026');
      if (!await page.evaluate(`Boolean(${replace})`)) await clickOn(page, buttonNamed('Properties'));
      assert.ok(await page.waitFor(replace, 4000));
      const src = `${find('img')}?.getAttribute('src')`;
      const original = await page.evaluate(src);
      await page.evaluate(`(() => {
        const send = window.fetch.bind(window);
        window.fetch = async (input, options) => {
          const url = new URL(input.url ?? input, location.href);
          if (url.pathname.endsWith('/_api/publish') && !window.resumeEdit) await new Promise(resolve => window.resumeEdit = resolve);
          const response = await send(input, options);
          if (url.pathname.endsWith('/_api/assets')) window.imageStored = response.ok;
          return response;
        };
      })()`);
      await page.type('6');
      assert.ok(await page.waitFor('Boolean(window.resumeEdit)', 5000), 'the opacity save is still pending');
      try {
        await page.evaluate(`(async () => {
          const input = document.querySelector('[data-properties-panel] input[type=file][accept="image/*"]');
          const canvas = new OffscreenCanvas(60, 40);
          canvas.getContext('2d').fillRect(0, 0, 60, 40);
          const image = await canvas.convertToBlob();
          const files = new DataTransfer();
          files.items.add(new File([image], 'swap.png', {type:'image/png'}));
          input.files = files.files;
          input.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        assert.ok(await page.waitFor('window.imageStored', 5000), 'the upload finished');
        await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
        assert.equal(await page.evaluate(src), original);
        assert.match(read(), /hero\.png/);
      } finally {
        await page.evaluate('window.resumeEdit()');
      }
      assert.ok(await until(() => /<img [^>]*src="(?!hero\.png)/.test(read()), 6000), read());
      assert.match(read(), /opacity:\s*0?\.6/);
    }, root => fs.writeFileSync(path.join(root, 'project/hero.png'), png([40, 120, 210]))));

  for (const tag of ['img', 'video']) {
    it(`cropping a rotated ${tag} on the artboard follows the local edges and preserves Alt symmetry`, timeout, async () => {
      const url = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"><rect width="240" height="120" fill="lime"/></svg>');
      const media = tag === 'img' ? `<img src="${url}"` : `<video poster="${url}"`;
      const rotate = tag === 'img' ? 'transform:rotate(90deg)' : 'rotate:90deg';
      await check(`${media} style="display:block;width:240px;height:120px;margin:96px;${rotate}">${tag === 'video' ? '</video>' : ''}`, async ({ page, point, read }) => {
        const center = await point(tag);
        const mod = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
        await page.click(...center, mod);
        const crop = `document.querySelector('[data-selection-bar] button[aria-label="Crop"]')`;
        await clickOn(page, crop);
        const handle = side => `document.querySelector('[data-crop-overlay="${tag}"] [aria-label="Crop ${side}"]')`;
        assert.ok(await page.waitFor(handle('e'), 3000));
        const east = await middleOf(page, handle('e'));
        const west = await middleOf(page, handle('w'));
        assert.ok(Math.abs(east.x - west.x) < 1 && east.y > west.y + 30, JSON.stringify({ east, west }));
        const drag = (type, y) => page.cdp('Input.dispatchMouseEvent', {
          type, x: east.x, y, button: 'left', modifiers: 1, buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1,
        });
        await drag('mousePressed', east.y);
        const to = east.y - (east.y - west.y) / 8;
        await drag('mouseMoved', to);
        await drag('mouseReleased', to);
        assert.ok(await until(() => /clip-path:\s*inset\(0px (?:29|30|31)px 0px (?:29|30|31)px\)/.test(read()), 5000), read());
        await page.press('Enter');
        await page.press('z', mod);
        assert.ok(await until(() => !read().includes('clip-path'), 5000));
      });
    });
  }

  it('changing Alt without moving the pointer changes the opposite crop edge', timeout, () =>
    check('<p>Picture</p>', async ({ page }) => {
      const at = await middleOf(page, `document.querySelector('[data-note="photo"]')`);
      await page.clickTimes(at.x, at.y, 2);
      const edge = side => `document.querySelector('[data-note-crop="photo"] [data-crop-edge="${side}"]')`;
      assert.ok(await page.waitFor(edge('e'), 5000));
      const east = await middleOf(page, edge('e'));
      const west = await middleOf(page, edge('w'));
      const drag = (type, x) => page.cdp('Input.dispatchMouseEvent', { type, x, y: east.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
      const key = (type, modifiers) => page.cdp('Input.dispatchKeyEvent', { type, key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers });
      await drag('mousePressed', east.x);
      await drag('mouseMoved', east.x - 18);
      await key('keyDown', 1);
      const now = `${edge('w')}.getBoundingClientRect().left + ${edge('w')}.offsetWidth / 2`;
      assert.ok(await page.waitFor(`${now} > ${west.x + 10}`, 3000));
      await key('keyUp', 0);
      assert.ok(await page.waitFor(`Math.abs(${now} - ${west.x}) < 1`, 3000));
      await drag('mouseReleased', east.x - 18);
      await page.press('Escape');
    }, root => {
      const file = path.join(root, 'project/canvas.json');
      const canvas = JSON.parse(fs.readFileSync(file, 'utf8'));
      const src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="140"><rect width="240" height="140" fill="#669"/></svg>');
      canvas.notes = { photo: { kind: 'image', src, x: 120, y: 620, w: 240, h: 140 } };
      fs.writeFileSync(file, JSON.stringify(canvas));
    }));

  it('a PNG keeps the width of a monospace label and the position of an SVG shape', timeout, () =>
    check(`<div style="font:16px sans-serif;height:40px">
      <span id="code" style="font:16px monospace;background:#264ac2;color:#264ac2">A1B2C3D4E5</span>
    </div><svg width="180" height="30" style="display:block">
      <rect class="shift" width="20" height="20" fill="red"/>
    </svg>`, async ({ page }) => {
      const live = await page.evaluate(`${find('#code')}.getBoundingClientRect().width`);
      await clickOn(page, `document.querySelector('[data-board-title="Main.dc.html"] [data-board-action="export"]')`, 'Export');
      await clickOn(page, menu('PNG 1\u00d7'), 'Save PNG');
      const png = () => fs.readdirSync(downloads).find(name => name.endsWith('.png'));
      assert.ok(await until(png, 30_000), 'a PNG reached the download folder');
      const encoded = fs.readFileSync(path.join(downloads, png())).toString('base64');
      const [width, marker] = await page.evaluate(`(async () => {
        const image = new Image();
        image.src = 'data:image/png;base64,${encoded}';
        await image.decode();
        const ctx = new OffscreenCanvas(image.width, image.height).getContext('2d');
        ctx.drawImage(image, 0, 0);
        const scan = ctx.getImageData(0, 60, image.width, 1).data;
        let count = 0;
        for (let i = 0; i < scan.length; i += 4) if (scan[i] < 80 && scan[i + 2] > 160) count++;
        return [count, [...ctx.getImageData(150, 100, 1, 1).data]];
      })()`);
      assert.ok(Math.abs(width - live) <= 1, `label is ${live}px on the page and ${width}px in the PNG`);
      assert.deepEqual(marker, [255, 0, 0, 255], 'shape moved 90 pixels to the right');
    }, root => {
      const file = path.join(root, 'project/Main.dc.html');
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('</style>', '.shift{transform:translateX(90px)}</style>'));
    }));

  it('opens the extracted HTML artboard and its imported component directly from disk', timeout, () =>
    check('<h1>Ticket</h1><dc-import name="Pass" hint-size="300px,60px"></dc-import>',
      async ({ page, read }) => {
        const seen = filesIn(downloads);
        await clickOn(page, `document.querySelector('[data-board-title="Main.dc.html"] [data-board-action="export"]')`, 'Export');
        await clickOn(page, menu('HTML'), 'HTML (.zip)');
        const file = await nextDownload(downloads, seen, 25_000);
        assert.ok(file?.name.endsWith('.zip'), 'the artboard ZIP arrived');
        const files = readZip(file.bytes, 16 * 1024 * 1024);
        assert.ok(!files.has('Other.dc.html'));
        const dir = tmpDir('unpacked-artboard');
        for (const name of ['Main.dc.html', 'Pass.dc.html', 'support.js']) {
          assert.ok(files.has(name), name);
          fs.writeFileSync(path.join(dir, name), files.get(name)());
        }
        assert.ok(!fs.readFileSync(path.join(dir, 'support.js'), 'utf8').includes('Not in this export'));
        assert.equal(files.get('Main.dc.html')().toString('utf8'), read());
        const opened = await browser.load(pathToFileURL(path.join(dir, 'Main.dc.html')).href, { ready: 'document.readyState === "complete"' });
        try {
          assert.ok(await opened.waitFor('document.querySelector("main h1")?.textContent === "Ticket" && document.body.innerText.includes("Seat 12")', 6000), 'both the page and its component rendered');
          assert.deepEqual([...opened.urls].filter(url => /^https?:/.test(url)), []);
          assert.deepEqual(opened.problems, []);
        } finally {
          await opened.close();
        }
      }, folder => {
        const project = path.join(folder, 'project');
        const source = fs.readFileSync(path.join(project, 'Main.dc.html'), 'utf8');
        const component = source.replace(/<x-dc>[\s\S]*?<\/x-dc>/, '<x-dc><p>Seat 12</p></x-dc>');
        fs.writeFileSync(path.join(project, 'Pass.dc.html'), component);
        fs.writeFileSync(path.join(project, 'Other.dc.html'), component.replace('Seat 12', 'Not in this export'));
      }));

  it('a saved PDF reads exponent digits as superscripts and chemical formulas as ordinary text', timeout, () =>
    check([
      '<section style="font:24px Arial">',
      '<p>x<sup>2</sup></p>',
      '<p>10<sup>\u22122</sup></p>',
      '<p>H<sub>2</sub>O</p>',
      '<p>n<br><sup>3</sup></p>',
      '<p>v<span style="vertical-align:super;font-size:smaller"><i>7</i></span></p>',
      '<p>9<span style="vertical-align:sub;font-size:smaller">6</span></p>',
      '<p>z<sup style="display:inline-block">8</sup></p>',
      '<p>x<sup style="margin-left:8px">9</sup></p>',
      '<p><b>p</b> <sup>5</sup></p>',
      '</section>',
    ].join(''),
      async ({ page }) => {
        const action = `document.querySelector('[data-board-title="Main.dc.html"] [data-board-action="export"]')`;
        await clickOn(page, action, 'Export');
        await clickOn(page, menu('PDF'), 'Selected artboard as PDF');
        const pdf = () => fs.readdirSync(downloads).find(name => name.endsWith('.pdf'));
        assert.ok(await until(pdf, 30_000), 'a PDF reached the download folder');
        const bytes = fs.readFileSync(path.join(downloads, pdf()));
        const text = bytes.toString('latin1');
        assert.doesNotMatch(text, /\/Outlines\b/, 'a single artboard opens without a bookmarks sidebar');
        assert.match(text, /\/Subtype \/Image \/Width 2640 \/Height 1680\b/, 'the 880 by 560 artboard has three picture pixels per CSS pixel');
        let mappings = '';
        for (const header of text.matchAll(/\/Filter \/FlateDecode[^>]*>>\nstream\n/g)) {
          const start = header.index + header[0].length;
          const size = Number(/\/Length (\d+)/.exec(header[0])?.[1]);
          if (!size) continue;
          const data = inflateSync(bytes.subarray(start, start + size)).toString('latin1');
          if (data.includes('beginbfchar')) mappings += data;
        }
        assert.match(mappings, /<00B2>/);
        assert.match(mappings, /<207B>/);
        assert.match(mappings, /<0032>/);
        assert.match(mappings, /<2077>/, 'vertical-align: super applies to the nested digit');
        assert.match(mappings, /<2086>/, 'vertical-align: sub on a digit after a number');
        assert.match(mappings, /<2079>/, 'a margin does not insert a space before the exponent');
        assert.doesNotMatch(mappings, /<2082>|<00B3>|<2078>|<2075>/, 'chemical, detached and inline-block digits are ordinary text');
      }));

  it('keeps a useful label from the clipboard instead of the camera filename', timeout, () => {
    const source = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="#999"/></svg>');
    return check(`<img id="postcard" width="200" height="100" src="${source}" alt="Image">`, async ({ page, point, read }) => {
      const at = await point('#postcard');
      await page.click(...at);
      await page.rightClick(...at);
      await clickOn(page, menu('Paste to replace'));
      assert.ok(await page.waitFor(textIn('to replace what\u2019s selected.'), 3500));
      assert.ok(await page.waitFor('!document.querySelector("[role=menu]")'));
      await page.evaluate(`(async () => {
        const canvas = document.createElement('canvas');
        canvas.getContext('2d').fillRect(20, 20, 100, 50);
        const blob = await new Promise(resolve => canvas.toBlob(resolve));
        const clipboardData = new DataTransfer();
        clipboardData.items.add(new File([blob], 'IMG_4321.png', { type: 'image/png' }));
        clipboardData.setData('text/plain', 'Copper bridge');
        clipboardData.setData('text/html', '<img alt="IMG_4321.png" src="photo.png">');
        document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
      })()`);
      assert.ok(await until(() => read().includes('Copper bridge'), 8000), read());
      assert.doesNotMatch(read(), /IMG_4321/);
    });
  });

  it('an anonymous paste changes the filename of an artboard and an encoded link to it together', timeout, () =>
    check('<p>Paste here</p>', async ({ page, folder, read }) => {
      const names = ['Tickets', 'Week one'];
      const boards = names.map((name, index) => ({
        path: 'Private/' + name + '.dc.html',
        source: read().replace('<p>Paste here</p>', index ? '<p>Next</p>' : '<a href="Week%20one.dc.html#events">Visit</a>'),
        entry: { x: 1000 + index * 390, y: 0, w: 320, h: 240 },
      }));
      boards[0].source += '<script>const place="Private/"; const next="Private/Week%20one.dc.html#news";</script>';
      const marker = Buffer.from(JSON.stringify({ kind: 'objects', boards, notes: [] })).toString('base64');
      await page.evaluate(`(() => {
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/html', '<meta data-open-artifacts-design="${marker}">');
        document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
      })()`);
      await clickOn(page, buttonNamed('Paste with code'));
      const canvas = path.join(folder, 'project/canvas.json');
      const added = () => Object.keys(JSON.parse(fs.readFileSync(canvas, 'utf8')).boards).filter(file => file !== 'Main.dc.html');
      assert.ok(await until(() => added().length === 2, 10_000), added().join(','));
      for (const file of added()) assert.match(file, /^folder1\/Artboard-[a-z]\d[a-z]\d\.dc\.html$/);
      const files = added().map(file => path.join(folder, 'project', file));
      assert.ok(await until(() => files.every(file => fs.existsSync(file)), 8000));
      const contents = files.map(file => fs.readFileSync(file, 'utf8'));
      const link = contents.findIndex(text => text.includes('Visit'));
      assert.ok(link >= 0);
      assert.ok(contents[link].includes('place="folder1/"'));
      assert.ok(contents[link].includes('next="folder1/' + path.basename(files[1 - link]) + '#news"'));
      assert.ok(!contents[link].includes('Private/'));
      assert.ok(contents[link].includes(path.basename(files[1 - link]) + '#events'), contents[link]);
    }, undefined, true));

  for (const archived of [false, true]) {
    it(archived ? 'pasting over an archived row makes every new row visible and undo restores it' :
      'pastes new rows into a selected table and can undo the whole replacement', timeout, () =>
      check(`<table style="border-spacing:20px;background:#bed;width:360px">
        <thead><tr><th class="heading">Station</th><th>Time</th></tr></thead>
        <tbody><tr${archived ? ' class="closed"' : ''}><td>Park</td><td>10:30</td></tr></tbody></table>`, async ({ page, point, read }) => {
        const visible = `[...${sheet}.querySelectorAll('table tr')].filter(row => row.offsetHeight > 0).map(row => row.innerText.trim())`;
        if (archived) assert.equal(await page.evaluate(`${visible}.length`), 1);
        const at = await point('table', 0.025);
        await page.click(...at);
        await page.rightClick(...at);
        await clickOn(page, menu('Paste to replace'));
        assert.ok(await page.waitFor(textIn('to replace what\u2019s selected.'), 3500));
        assert.ok(await page.waitFor('!document.querySelector("[role=menu]")'));
        await page.evaluate(`(() => {
          const data = new DataTransfer();
          data.setData('text/html', '<table><tr><td>Stops</td></tr><tr><td>Harbor</td></tr><tr><td>Hill</td></tr></table>');
          document.body.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
        })()`);
        assert.ok(await until(() => read().includes('Hill'), 8000), read());
        if (!archived) assert.match(read(), /<th class="heading">Stops<\/th>/);
        assert.deepEqual(await page.evaluate(visible), ['Stops', 'Harbor', 'Hill']);
        assert.doesNotMatch(read(), /10:30/);
        await page.press('z', { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin' });
        assert.ok(await until(() => read().includes('10:30'), 8000));
        if (archived) assert.equal(await page.evaluate(`${visible}.length`), 1);
      }, folder => {
        if (!archived) return;
        const source = path.join(folder, 'project/Main.dc.html');
        fs.writeFileSync(source, fs.readFileSync(source, 'utf8').replace('body{margin:0}', 'body{margin:0}.closed{display:none}'));
      }));
  }
});
