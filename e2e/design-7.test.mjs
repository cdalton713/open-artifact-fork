// Artboards while a file is arriving, and searching across the editor and its frames.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createTypeServer } from '../packages/type-server/src/server.ts';
import { launch, screenshots, useBrowserPool } from './lib/browser.mjs';
import { until } from './lib/http.mjs';
import { buttonNamed, chromeSkip, clickOn } from './lib/editor.mjs';
import { blockFont } from './lib/font.mjs';
import { copyFixture, removeTmp, skipFor, tmpDir, typePath } from './lib/target.mjs';

useBrowserPool();
const shots = screenshots();
const mod = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
const waiting = 'document.querySelector("iframe[data-writing-board]")';
const board = 'document.querySelector("iframe[data-board]")';
const live = board + '?.contentDocument';
const fileName = 'project/Main.dc.html';

describe('design writing and search', { skip: skipFor('design') || chromeSkip(), timeout: 120_000 }, () => {
  const downloads = tmpDir('element-images');
  const server = createTypeServer({ downloadsDir: downloads, assetsDir: path.join(typePath('design'), 'scripts'), idleMs: 0 });
  let browser;
  before(async () => {
    await server.listen();
    browser = await launch();
  });
  after(async () => {
    await browser?.close();
    await server.stop();
    removeTmp();
  });

  async function sample(t, label, content, options = {}) {
    const root = tmpDir(label);
    copyFixture('design', root);
    const file = path.join(root, fileName);
    const saved = fs.readFileSync(file, 'utf8');
    if (content) fs.writeFileSync(file, content);
    const { url } = await server.open({ root, type: 'design' });
    const { search = '', prepare, ...load } = options;
    prepare?.(file, saved);
    const page = await browser.load(new URL('index.html' + search, url).href, {
      ready: content ? waiting : live + '?.querySelector("h1")',
      ...load,
    });
    t.after(async () => {
      await page.close();
      assert.deepEqual(page.problems, []);
    });
    return { page, file, saved, root };
  }

  it('saves just the selected element with transparent PNG corners and a white JPEG background', async t => {
    await browser.downloadsTo(downloads);
    const { page, file } = await sample(t, 'element-export', undefined, {
      prepare: (file, source) => fs.writeFileSync(file, source.replace('<h1 ',
        '<div id="sample" style="width:140px;height:80px;background:#c30;border-radius:40px"></div>' +
        '<svg id="crest" width="140" height="80" style="display:block"><g><circle cx="70" cy="40" r="30" fill="#c30"/></g></svg><h1 ')),
    });
    const original = fs.readFileSync(file, 'utf8');
    async function choose(id) {
      await page.click(...await page.evaluate(`(() => {
        const frame = ${board}, bounds = frame.getBoundingClientRect();
        const rect = frame.contentDocument.getElementById('${id}').getBoundingClientRect();
        const zoom = bounds.width / frame.offsetWidth;
        return [bounds.x + zoom * (rect.x + 70), bounds.y + zoom * (rect.y + 40)];
      })()`));
    }
    await choose('sample');
    await page.evaluate(buttonNamed('Show the properties panel') + '?.click()');
    const show = buttonNamed('Show Export');
    assert.ok(await page.waitFor('!!' + show, 4500), 'the element has expandable export controls');
    async function press(name) {
      const control = buttonNamed(name);
      await page.evaluate(control + '.scrollIntoView({ block:"center" })');
      await clickOn(page, control, name);
    }
    await press('Show Export');
    const select = async (name, label) => {
      const field = 'document.querySelector(\'[role=tabpanel] [aria-label="' + name + '"][role=combobox]\')';
      await page.evaluate(field + '.scrollIntoView({ block:"center" })');
      await clickOn(page, field, name);
      await clickOn(page, '[...document.querySelectorAll("[role=option]")].find(n=>n.textContent.trim()===' + JSON.stringify(label) + ')', label);
    };
    const check = async (ext, factor, id = 'sample') => {
      const png = ext === 'png';
      await press(png ? 'Export PNG' : 'Export JPEG');
      const saved = path.join(downloads, 'Main-selection.' + ext);
      assert.ok(await until(() => fs.existsSync(saved), 10_000), fs.readdirSync(downloads).join(', '));
      const bytes = fs.readFileSync(saved);
      fs.renameSync(saved, saved + '.' + id + '.' + factor);
      const close = 'document.querySelector("[data-toast] button")';
      if (await page.waitFor('!!' + close, 1500)) await clickOn(page, close, 'dismiss the export notice');
      assert.equal(bytes[0], png ? 0x89 : 0xff);
      const pixels = await page.evaluate(`(async () => {
        const image = await createImageBitmap(new Blob([Uint8Array.fromBase64('${bytes.toString('base64')}')]));
        const canvas = document.createElement('canvas');
        canvas.width = image.width; canvas.height = image.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        const at = (x, y) => Array.from(ctx.getImageData(x,y,1,1).data);
        return [image.width, image.height, at(0,0), at(image.width/2,image.height/2)];
      })()`);
      assert.deepEqual(pixels.slice(0, 2), [140 * factor, 80 * factor]);
      if (png) assert.equal(pixels[2][3], 0);
      else assert.ok(pixels[2].every(channel => channel >= 240), JSON.stringify(pixels));
      assert.ok(pixels[3][0] >= 190 && pixels[3][1] < 70 && pixels[3][2] < 30, JSON.stringify(pixels));
    };
    await page.evaluate(buttonNamed('Export PNG') + '.scrollIntoView({ block:"center" })');
    await shots(page, 'element-export.png');
    await check('png', 2);
    await select('Format', 'JPEG');
    await select('Scale', '0.5\u00d7');
    await check('jpg', 0.5);
    await select('Scale', '4\u00d7');
    await check('jpg', 4);
    await select('Scale', '1\u00d7');
    await select('Format', 'PNG');
    await check('png', 1);
    await choose('crest');
    assert.ok(await page.waitFor('!!' + buttonNamed('Export PNG')), 'the element settings stay open across layers');
    await check('png', 1, 'crest');
    assert.equal(fs.readFileSync(file, 'utf8'), original);
  });

  for (const fileWorker of [false, true]) {
    it('probes and compresses a video using ' + (fileWorker ? 'a local worker file' : 'the embedded worker'), async t => {
      const { page, root } = await sample(t, 'video-worker', undefined, {
        beforeLoad: `window.videoJobs = [];
          const get = window.fetch;
          window.fetch = async (request, init) => {
            const res = await get(request, init);
            if (!new URL(request.url ?? request, location.href).pathname.endsWith('/_api/session')) return res;
            return Response.json({ ...await res.json(), uploadMaxBytes: 1_000_000 });
          };
          window.Worker = class extends Worker {
            constructor(url, options) {
              super(url, options);
              if (options?.name === 'video-shrink') this.mode = new URL(url, location.href).protocol;
            }
            postMessage(job, ...options) {
              if (this.mode) window.videoJobs.push([this.mode, job.kind]);
              return super.postMessage(job, ...options);
            }
          };`,
      });
      assert.ok(await page.evaluate('typeof VideoEncoder === "function"'), 'the browser has a video encoder');
      const video = fs.readFileSync(new URL('./fixtures/whiteboard/blue.webm', import.meta.url)).toString('base64');
      await page.evaluate(`(() => {
        if (${fileWorker}) {
          document.documentElement.dataset.workerFiles = '';
          const script = document.createElement('script');
          script.type = 'application/json';
          script.setAttribute('nonce', 'local');
          document.head.prepend(script);
        }
        const clip = Uint8Array.fromBase64('${video}');
        const padding = new Uint8Array([0xec, 0x30, 0, 0]);
        const file = new File([clip, padding, new Uint8Array(1 << 20)], 'Blue.webm', { type:'video/webm' });
        const data = new DataTransfer();
        data.items.add(file);
        document.querySelector('[data-canvas-surface]').dispatchEvent(new DragEvent('drop', {
          dataTransfer:data, clientX:60, clientY:100, bubbles:true, cancelable:true
        }));
      })()`);
      if (fileWorker) assert.ok(await page.evaluate('!!document.querySelector("script[nonce]")?.nonce'));
      const note = () => Object.values(JSON.parse(fs.readFileSync(path.join(root, 'project/canvas.json'))).notes).find(item => item.video);
      assert.ok(await until(note, 18_000),
        JSON.stringify(await page.evaluate('[window.videoJobs, document.body.innerText.slice(-400)]')));
      assert.match(note().video, /^\/_blob\/[a-f0-9]{32}$/);
      assert.equal(note().w, note().h, 'the square video keeps its aspect ratio');
      const mode = fileWorker ? 'http:' : 'blob:';
      assert.deepEqual(await page.evaluate('window.videoJobs'), [[mode, 'probe'], [mode, 'encode']]);
    });
  }

  it('waits for a temporary file access refusal and retries only the failed artboard', async t => {
    const { page } = await sample(t, 'delayed-file', undefined, {
      beforeLoad: `window.boardReads = [];
        const request = window.fetch;
        window.fetch = async function(input, init) {
          const url = new URL(input instanceof Request ? input.url : input, location.href);
          if (url.pathname.endsWith('/_api/file') && url.searchParams.get('path') === 'project/Main.dc.html') {
            window.boardReads.push(init?.redirect);
            if (window.boardReads.length < 3) return Response.json({ code: 'not_granted', message: 'Opening' }, { status: 403 });
          }
          return request.apply(this, arguments);
        };`,
    });
    const reads = await page.evaluate('window.boardReads');
    assert.deepEqual(reads.slice(0, 3), ['error', 'error', 'error']);
    assert.ok(reads.length <= 4);
  });

  for (const option of ['canvas', 'local', '']) {
    it('keeps the artboard controls and respects toolbar=' + (option || 'default') + ' on the canvas and in the window', async t => {
      const { page, file, saved, root } = await sample(t, 'display-' + (option || 'standard'), undefined, { search: '?lang=en' + (option ? '&toolbar=' + option : '') });
      const index = path.join(root, 'project/canvas.json');
      const initial = fs.readFileSync(index, 'utf8');
      const button = (name) => 'document.querySelector(' + JSON.stringify('button[aria-label="' + name + '"]') + ')';
      const local = option !== 'canvas';
      assert.ok(await page.waitFor('document.querySelector(\'[data-board-action="export"]\')'));
      if (local) assert.ok(await page.waitFor(button('Version history'), 5000));
      assert.equal(await page.evaluate('!!' + button('Version history')), local);
      assert.equal(await page.evaluate('!!' + button('Comment')), local);
      assert.ok(await page.evaluate('!!' + button('Show the properties panel') + ' || !!' + button('Hide the properties panel')));
      await page.evaluate(button('Play an artboard') + '.click()');
      const entry = 'document.querySelector(\'[role="menuitem"]\')';
      assert.ok(await page.waitFor(entry));
      await page.evaluate(entry + '.click()');
      assert.ok(await page.waitFor(button('Back to canvas')));
      const sizes = 'document.querySelectorAll(\'[role="radiogroup"][aria-label="Artboard size"] [role="radio"]\')';
      assert.ok(await page.waitFor(sizes + '.length === 2'));
      for (const fit of [false, true]) {
        await page.evaluate(sizes + '[' + Number(fit) + '].click()');
        assert.ok(await page.waitFor(sizes + '[' + Number(fit) + '].getAttribute("aria-checked") === "true"'));
        assert.equal(await page.evaluate('!!' + button('Export')), local);
        assert.equal(await page.evaluate('!!' + button('Preview width')), local && !fit);
      }
      await page.press('Escape');
      assert.ok(await page.waitFor('!(' + button('Back to canvas') + ')'));
      assert.equal(fs.readFileSync(index, 'utf8'), initial);
      assert.equal(fs.readFileSync(file, 'utf8'), saved);
    });
  }

  it('keeps the tools reachable beside the inspector and above the phone sheet', async t => {
    const { page } = await sample(t, 'toolbar-space', undefined, { search: '?lang=en' });
    const dock = 'document.querySelector(\'[data-focus-region="tools"]\')';
    const panel = 'document.querySelector("[data-properties-panel]")';
    const resize = async width => {
      await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: false });
      const fits = await page.waitFor(`(() => {
        const tools = ${dock}, inspector = ${panel};
        if (!tools || !inspector || inspector.hasAttribute('data-sheet') !== ${width < 600}) return false;
        const corners = [...document.querySelectorAll('[data-play-bar=top]')].map(el => el.getBoundingClientRect());
        if (corners.length !== 2 || corners[0].right > corners[1].left) return false;
        const { left, right } = tools.getBoundingClientRect();
        const edge = ${width < 600} ? innerWidth : inspector.getBoundingClientRect().left;
        return left >= 0 && right <= edge && tools.scrollWidth <= tools.clientWidth &&
          tools.querySelector('button[aria-label="Comment"]') && tools.textContent.includes('Ask agent');
      })()`, 2500);
      assert.ok(fits, 'all toolbar actions fit at ' + width);
    };
    await page.evaluate('if (!' + panel + ') document.querySelector("[data-play-control=panel]").click()');
    for (const width of [1440, 768, 599, 390, 320, 600]) await resize(width);
    const more = dock + '.querySelector(\'button[aria-label="More tools"]\')';
    assert.ok(await page.waitFor(more));
    await page.evaluate(more + '.focus()');
    await page.press('Enter');
    const pen = '[...document.querySelectorAll("[role^=menuitem]")].find(row => row.innerText.includes("Pencil"))';
    assert.ok(await page.waitFor(pen));
    await clickOn(page, pen, 'choose pencil from the compact toolbar');
    const options = dock + '.querySelector(\'[role=toolbar][aria-label="Pencil options"]\')';
    assert.ok(await page.waitFor(options + '?.getBoundingClientRect().left >= 0'));
    await page.press('v');
    assert.ok(await page.waitFor('!(' + options + ')'));
    await resize(1440);
    assert.ok(await page.waitFor(dock + '.querySelector(\'button[aria-label="Pencil"]\')'));
    assert.equal(await page.evaluate('!!(' + more + ')'), false);
    await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    assert.ok(await page.waitFor(buttonNamed('Undo or redo')));
    for (const width of [390, 320, 600]) await resize(width);
  });

  it('makes a visible draft available to the library as a cover', async t => {
    const { page, file, saved } = await sample(t, 'cover-preview', '<x-dc><h2>Window seat</h2>', {
      beforeLoad: `window.coverMessages = [];
        const post = MessagePort.prototype.postMessage;
        MessagePort.prototype.postMessage = function (data, ...args) {
          if (data?.whole && typeof data.text === 'string') window.coverMessages.push(data.text);
          return post.call(this, data, ...args);
        };`,
    });
    assert.ok(await page.waitFor(waiting + '?.hasAttribute("data-ready")'));
    await page.evaluate('document.dispatchEvent(new CustomEvent("showthumbnailframe"))');
    const cover = 'document.querySelector(\'[data-design-cover="ready"] iframe[data-writing-board][data-ready]\')';
    assert.ok(await page.waitFor(cover + '?.getBoundingClientRect().width > 0'));
    assert.ok(await page.waitFor('document.querySelector("h2")?.textContent === "Window seat"'));
    fs.writeFileSync(file, saved);
    assert.ok(await page.waitFor('window.coverMessages?.length === 1', 5000), 'the draft receives the saved file');
    assert.deepEqual(await page.evaluate('window.coverMessages'), [saved]);
    assert.ok(await page.waitFor(live + '?.querySelector("h1") && !' + waiting));
    assert.ok(await page.waitFor('document.querySelector(\'[data-design-cover="ready"] iframe[data-board]\')'));
  });

  it('retires a preview if its frame navigates again', async t => {
    const { page } = await sample(t, 'cover-reload', '<x-dc><h2>One channel</h2>');
    assert.ok(await page.waitFor(waiting + '?.hasAttribute("data-ready")'));
    await page.evaluate(waiting + '.srcdoc = "<p>Reloaded</p>"');
    assert.ok(await page.waitFor('!' + waiting, 4000), 'a new page cannot inherit the channel');
  });

  it('paints the same isolated artboard through partial writes and opens a saved file for editing', async t => {
    const first = '<x-dc><helmet><style media="screen">#content{padding:64px;font:28px sans-serif}a{display:block;margin-bottom:20px}</style></helmet><form id="content"><a href="/next">Sessions</a><img src="never-get-this.png" alt="pending"><b id="line">Oak &amp';
    const { page, file, saved } = await sample(t, 'design-typing', first);
    assert.ok(await page.waitFor(waiting + '?.hasAttribute("data-ready")', 8000), 'a draft is drawn');
    assert.equal(await page.evaluate(waiting + '.contentDocument'), null);
    assert.ok(await page.waitFor('window.origin === "null" && document.querySelector("#line")?.textContent === "Oak "'));
    assert.ok(await page.waitFor('document.getElementById("content") && getComputedStyle(document.getElementById("content")).padding === "64px"'));
    const preview = await page.evaluateAll(`document.querySelector("#line") && [
      !!window.__dc, document.querySelector("a").hasAttribute("href"),
      document.querySelector("img").hasAttribute("src"), !!document.querySelector("form"), document.scripts.length]`);
    assert.deepEqual(preview.filter(Boolean), [[false, false, false, false, 0]]);
    await page.evaluate('window.firstBoard = ' + waiting + '.contentWindow; true');
    fs.writeFileSync(file, first + '; cedar</b></form></x-dc><script data-dc-script>throw Error("unfinished")');
    assert.ok(await page.waitFor('document.querySelector("#line")?.textContent === "Oak & cedar"', 12_000));
    assert.ok(await page.evaluate('window.firstBoard === ' + waiting + '.contentWindow'));
    assert.ok(![...page.urls].some(url => url.includes('never-get-this.png')));
    assert.ok(await page.waitFor(`(() => {
      const frame = ${waiting}, title = document.querySelector('[data-board-title="Main.dc.html"]');
      if (!title || !frame || getComputedStyle(frame).visibility !== 'visible') return false;
      const rect = frame.getBoundingClientRect(), bar = title.getBoundingClientRect();
      return rect.left > 0 && Math.abs(rect.left - bar.left) < 12 && Math.abs(rect.top - bar.bottom) < 20;
    })()`));
    await shots(page, 'design-writing.png');
    fs.writeFileSync(file, saved.replace('>Smoke canvas</h1>', '>Complete card</h1>'));
    assert.ok(await page.waitFor(live + '?.querySelector("h1")?.textContent === "Complete card"', 12_000));
    assert.ok(!await page.evaluate('!!' + waiting));
    assert.ok(await page.evaluate('!!' + board + '.contentWindow.__dc'));
  });

  it('accepts one preview channel, waits for missing data and uses a transferred font', async t => {
    const { page } = await sample(t, 'design-preview-channel', '<x-dc><p>Waiting');
    assert.ok(await page.waitFor(waiting + '?.hasAttribute("data-ready")', 8000));
    await page.evaluate(`(async () => {
      const frame = document.createElement("iframe");
      frame.sandbox = "allow-scripts";
      frame.srcdoc = ${waiting}.srcdoc;
      const loaded = new Promise(resolve => frame.onload = resolve);
      document.body.append(frame);
      await loaded;
      window.answers = [];
      for (const [message, name] of [['unknown','ignored'], ['__dc_draft_port','accepted'], ['__dc_draft_port','again']]) {
        const pair = new MessageChannel();
        window[name] = pair.port1;
        pair.port1.onmessage = e => window.answers.push(name + ':' + e.data);
        frame.contentWindow.postMessage(message, '*', [pair.port2]);
      }
      for (const port of [ignored, again]) port.postMessage({ text: '<x-dc><p id="wrong">Other</p></x-dc>' });
    })()`);
    const send = (text, faces = []) => page.evaluate('accepted.postMessage(' + JSON.stringify({ text, whole: true, faces }) + ')');
    const paragraph = '<x-dc><helmet><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Card+Family:wght@500"></helmet><p style="font-family:Card Family" id="final">Green</p></x-dc>';
    await send('<x-dc><p>Title');
    assert.ok(await page.waitFor('window.answers?.length === 1'));
    await send('<x-dc><p>{{title}}</p></x-dc>');
    assert.ok(await page.waitFor('window.answers?.length === 2'));
    await send(paragraph);
    assert.ok(await page.waitFor('window.answers?.length === 3'));
    const encoded = blockFont('Card Family').toString('base64');
    await page.evaluate(`(() => {
      const bytes = Uint8Array.from(atob('${encoded}'), c => c.charCodeAt(0)).buffer;
      accepted.postMessage({ bytes, family: 'Card Family', weight: 500 }, [bytes]);
    })()`);
    await send(paragraph + '\n', ['Card Family']);
    assert.ok(await page.waitFor('window.answers?.length === 4'));
    assert.ok(await page.waitFor('document.querySelector("#final") && [...document.fonts].some(f => f.weight === "500" && f.status === "loaded")'));
    await send('<x-dc><section id="arrived">Late</section></x-dc>');
    assert.ok(await page.waitFor('document.getElementById("arrived")?.textContent === "Late"'));
    assert.deepEqual(await page.evaluate('window.answers'), ['accepted:incomplete', 'accepted:incomplete', 'accepted:incomplete', 'accepted:drawn']);
    assert.ok(!(await page.evaluateAll('!!document.getElementById("wrong")')).some(Boolean));
  });

  it('keeps existing browser features and identifies cut children in a frame missing array copy methods', async t => {
    const markup = '<x-dc><div data-dc-cut><h2 style="margin:0;height:80px">Nested</h2></div><p>Other</p></x-dc>';
    const { page } = await sample(t, 'design-compat', markup, {
      ready: live + '?.querySelector("h2")',
      beforeLoad: `window.sortMethod = Array.prototype.toSorted;
        for (const name of ['toReversed','toSpliced','with']) delete Array.prototype[name];
        delete AbortSignal.timeout;`,
    });
    assert.deepEqual(await page.evaluate(`(() => {
      const api = ${board}.contentWindow.__dc;
      const input = [3, 1, 2];
      return [
        input.toSpliced(-2, 1, 9), input.toSpliced(1), input.with(-1, 5), input.toReversed(), input,
        window.sortMethod === Array.prototype.toSorted, Object.keys(Array.prototype).includes('toSpliced'),
        typeof AbortSignal.timeout, typeof window.setImmediate,
        api.pick(24, 35).cut, api.pickAll(24, 35).map(item => item.cut),
        api.pick(24, 113).cut,
      ];
    })()`), [[3, 9, 2], [3], [3, 1, 5], [2, 1, 3], [3, 1, 2], true, false, 'function', 'undefined', true, [true, true], false]);
  });

  it('holds composing text, steps after a Korean query and removes temporary selection styles', async t => {
    const text = '<x-dc><div style="user-select:none"><p><b>Open</b>\n<span>\ud55c\uae00</span></p><p><a>\ud55c</a>\n<span>\ud55c\uae00</span></p></div></x-dc>';
    const { page } = await sample(t, 'design-search-korean', text, {
      ready: live + '?.querySelector("span")',
      beforeLoad: 'window.GestureEvent ??= class extends Event {}',
    });
    assert.equal(await page.evaluate(live + '.querySelector("p").innerText'), 'Open \ud55c\uae00');
    const input = 'document.querySelector("[role=search] input")';
    const counter = 'document.querySelector("[role=search] [aria-live]")?.textContent';
    await page.press('f', mod);
    assert.ok(await page.waitFor(input + '?.enterKeyHint === "go"'));
    await page.evaluate(`(() => {
      window.lifts = 0;
      new MutationObserver(records => {
        for (const record of records) for (const node of record.addedNodes) {
          if (node.localName === "style" && node.textContent.includes("-webkit-user-select: text")) window.lifts++;
        }
      }).observe(${live}.head, { childList: true });
    })()`);
    await page.cdp('Input.imeSetComposition', { text: '\ud55c', selectionStart: 1, selectionEnd: 1 });
    assert.equal(await page.evaluate(input + '.value'), '\ud55c');
    assert.equal(await page.evaluate(counter), '');
    await page.cdp('Input.insertText', { text: '\ud55c\uae00' });
    assert.ok(await page.waitFor(counter + ' === "1 of 2"'));
    await page.press('Enter');
    assert.ok(await page.waitFor(counter + ' === "2 of 2"'));
    assert.ok(await page.waitFor('window.lifts > 0'));
    assert.ok(await page.waitFor(`![...${live}.head.querySelectorAll('style')].some(s => s.textContent.includes("-webkit-user-select: text"))`));
    await page.press('Escape');
    assert.ok(await page.waitFor('!' + input));
  });
});
