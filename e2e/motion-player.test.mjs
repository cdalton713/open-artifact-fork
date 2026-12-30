import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots, useBrowserPool } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { browserOff, install, removeTmp, tmpDir, typePath } from './lib/target.mjs';
import { until } from './lib/http.mjs';

useBrowserPool();

const tools = { sourceExport: true, titles: true, versions: true, pages: true, sceneCopy: true, layers: true };
const shots = screenshots();
const ready = `document.querySelector('[data-video-transport] button[aria-label="Play"]')`;
const button = (label) => `document.querySelector('button[aria-label="${label}"]')`;
const mod = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
const limits = { timeout: 90_000 };

describe('motion player, embeds and background rendering', { skip: browserOff || !findChrome() }, () => {
  let page, browser, run, url, root, downloads;
  const labels = ['Night', 'night', 'Midnight'];
  const readTitles = () => JSON.parse(JSON.parse(fs.readFileSync(path.join(root, 'db/modules/hand-titles.json.json'), 'utf8')).text).titles;
  const scenes = {
    v: 1, stage: 'final', prompt: '2', width: 960, height: 540, fps: 30, background: '#183f50',
    scenes: [{ id: 'docks', name: 'Harbour', dur: 12, desc: 'Lights along the waterfront.' }],
  };
  const scene = `kit.scene('docks', {
    init(kit) {
      this.light = kit.h('<div style="position:absolute;top:40px;left:40px;width:16px;height:16px;border-radius:50%;background:#ffc04c"></div>');
      kit.stage.append(this.light);
    },
    render(t) { this.light.style.transform = 'translateX(' + (25 * t) + 'px)'; }
  });`;
  before(async () => {
    const { dir } = install(typePath('motion'), 'motion');
    const home = tmpDir('player-home');
    root = path.join(tmpDir('player-work'), 'harbour');
    downloads = path.join(home, 'Downloads');
    run = cli(dir, { HOME: home, OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('player-state'), OPEN_ARTIFACTS_USER: 'Player' });
    const titles = labels.map((text, i) => ({
      id: ['moon', 'sky', 'clock'][i], scene: 'docks', text, x: 0.5, y: 0.25 + i * 0.25, size: 0.07, ink: 'main',
    }));
    const docs = {
      'film/meta': { v: 1, title: 'Harbour', updatedAt: Date.now() },
      'modules/scenes.json': { kind: 'json', text: JSON.stringify(scenes) },
      'modules/scene-docks.js': { kind: 'js', text: scene },
      'modules/hand-titles.json': { kind: 'json', text: JSON.stringify({ v: 1, titles }) },
      'film/script': { code: 'window.CUT = kit.scenes();' },
    };
    for (const [key, value] of Object.entries(docs)) {
      const file = path.join(root, 'db', `${key}.json`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(value));
    }
    const opened = await run.json(['open', root, '--type', 'motion', '--title', 'Harbour', '--json']);
    url = new URL('index.html', opened.url).href;
    browser = await launch({ initialStorage: { 'open-artifacts.video.flags': JSON.stringify(tools) } });
    page = await browser.load(url, { ready });
  });

  after(async () => {
    await browser?.close();
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('finds three titles, highlights one and restores the saved text with Undo', limits, async () => {
    const count = `document.querySelector('[data-film-find] [role=status]')?.textContent`;
    const ring = `document.querySelector('[data-find-ring]')`;
    await page.press('f', mod);
    assert.ok(await page.waitFor(`document.activeElement?.matches('[data-film-find] input')`, 5000));
    await page.type('Night');
    assert.ok(await page.waitFor(`${count}?.includes('/3') && ${ring}`, 15000), 'all three titles are searchable');
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-find-ring]').length`), 1);
    const top = await page.evaluate(`${ring}.getBoundingClientRect().top`);
    await page.press('Enter');
    assert.ok(await page.waitFor(`${ring}?.getBoundingClientRect().top > ${top}`, 5000));
    await page.evaluate(`${button('Match case')}.click()`);
    assert.ok(await page.waitFor(`${count}?.includes('/1')`, 5000));
    await page.evaluate(`${button('Match case')}.click()`);
    assert.ok(await page.waitFor(`${count}?.includes('/3')`, 5000));
    await shots(page, 'motion-current-hit.png');
    await page.evaluate(`${button('Find and replace')}.click()`);
    const replace = `document.querySelector('[data-film-find] input[aria-label="Replace with"]')`;
    assert.ok(await page.waitFor(replace, 5000));
    await page.evaluate(`${replace}.focus()`);
    await page.type('Evening');
    const all = `[...document.querySelectorAll('[data-film-find] button')].find(b => b.textContent.trim() === 'Replace all')`;
    assert.ok(await page.waitFor(`${all}?.disabled === false`, 10000), 'finished reading each scene');
    await page.evaluate(`${all}.click()`);
    assert.ok(await until(() => readTitles().every((title) => title.text.includes('Evening')), 10000));
    await page.press('Escape');
    assert.ok(await page.waitFor(`!${ring} && document.activeElement?.hasAttribute('data-video-play')`, 5000));
    await page.press('z', mod);
    assert.ok(await until(() => readTitles().every((title, i) => title.text === labels[i]), 10000));
  });

  it('accepts embed places from its host, restores a missing moment and fits without granting editing rights', limits, async () => {
    const doc = 'document.querySelector("#preview").contentDocument';
    const time = `${doc}?.querySelector('input[aria-label="Playhead"]')?.valueAsNumber`;
    const send = (input) => page.evaluate(`document.querySelector('#preview').contentWindow.postMessage({
      openArtifacts: 'embed_input', input: ${JSON.stringify(input)}
    }, location.origin)`);
    const input = (place) => send({ place });
    await page.evaluate(`(() => {
      const frame = document.createElement('iframe');
      frame.id = 'preview';
      frame.style.cssText = 'position:fixed;inset:20px auto auto 20px;z-index:9999;width:640px;height:404px;border:0';
      const link = new URL(${JSON.stringify(url)});
      link.searchParams.set('open_artifacts_shell', location.origin);
      link.searchParams.set('open_artifacts_embed', '1');
      window.heard = [];
      const listener = (e) => {
        if (e.source !== frame.contentWindow || e.origin !== location.origin) return;
        const kind = e.data?.openArtifacts;
        if (kind === 'embed_size' || kind === 'embed_part' || kind === 'embed_emit') window.heard.push(e.data);
      };
      window.forgetPreview = () => { removeEventListener('message', listener); frame.remove(); };
      addEventListener('message', listener);
      frame.addEventListener('load', () => {
        frame.contentWindow.postMessage({ openArtifacts: 'chrome_hello' }, link.origin);
        frame.contentWindow.postMessage({ openArtifacts: 'embed_input', input: { place: 't3.5' } }, link.origin);
      }, { once: true });
      frame.src = link.href;
      document.body.appendChild(frame);
    })()`);
    try {
      assert.ok(await page.waitFor(`Math.abs(${time} - 3.5) < 0.04`, 20000), 'the requested time survives startup');
      assert.ok(await page.waitFor(`heard.some(x => x.height === 404)`, 5000));
      assert.ok(await page.evaluate(`!${doc}.querySelector('button[aria-label="Export"], [data-title-handle], button[aria-label="Comments"]')`));
      await page.evaluate(`document.querySelector('#preview').style.width = '390px'`);
      assert.ok(await page.waitFor(`heard.some(x => x.height === 263)`, 5000));
      await input('t19');
      assert.ok(await page.waitFor(`heard.some(x => x.found === false)`, 5000));
      await input('watch-t1.25');
      assert.ok(await page.waitFor(`heard.some(x => x.found === true) && Math.abs(${time} - 1.25) < 0.04`, 5000));
      const footer = { title: 'Harbour', open: 'Open video', height: 36 };
      const frame = `${doc}.documentElement.dataset.embedSize`;
      await send({ footer });
      assert.ok(await page.waitFor(`heard.some(x => x.height === 299) && ${doc}.querySelector('[data-film-footer] [data-film-open]')`, 5000));
      await page.evaluate(`${doc}.querySelector('[data-film-open]').click()`);
      assert.ok(await page.waitFor(`heard.some(x => x.data?.footer === 'open')`, 5000));
      await send({ expanded: true, width: 390, animate: false });
      assert.ok(await page.waitFor(`${frame} === 'full' && heard.some(x => x.height === null) && heard.some(x => x.data?.expanded)`, 5000));
      assert.ok(await page.evaluate(`!${doc}.querySelector('[data-title-handle], button[aria-label=Export]')`));
      await page.evaluate(`document.querySelector('#preview').style.width = '640px'`);
      await send({ expanded: false, animate: false });
      assert.ok(await page.waitFor(`${frame} === 'small' && heard.filter(x => x.height === 404).length >= 2 && ${doc}.querySelector('[data-video-transport] [data-film-open]')`, 5000));
      await shots(page, 'motion-embedded-time.png');
      await send({ expanded: true, width: 640 });
      await send({ expanded: false });
      await send({ footer: null });
      assert.ok(await page.waitFor(`heard.filter(x => x.data?.expanded === false).length === 2 && !${doc}.querySelector('[data-film-open]')`, 5000));
      assert.equal(await page.evaluate(`${frame}`), 'small');
    } finally {
      await page.evaluate('window.forgetPreview()');
    }
  });

  it('sends touch keyboard clipboard commands once and respects selected text, fields and menus', limits, async () => {
    const card = `document.querySelector('[data-scene-button="0"]')`;
    assert.ok(await page.waitFor(card, 5000));
    const state = await page.evaluate(`(() => {
      const called = [];
      const record = (target, key, extra = {}) => {
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, metaKey: true, ...extra });
        target.dispatchEvent(event);
        return event.defaultPrevented;
      };
      const scene = ${card};
      const area = document.createElement('input');
      const box = document.createElement('div');
      area.type = 'text';
      document.body.append(area, box);
      try {
        Object.defineProperty(navigator, 'vendor', { configurable: true, value: 'Apple Computer, Inc.' });
        Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 0 });
        document.execCommand = name => called.push(name);
        scene.focus();
        const desktop = record(scene, 'v');
        Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 5 });
        const composing = record(scene, 'c', { keyCode: 229 });
        const copy = record(scene, 'c');
        const repeat = record(scene, 'c', { repeat: true });
        const paste = record(scene, '\\u043c', { code: 'KeyV' });
        const field = record(area, 'v');
        const other = record(scene, 'x');
        box.textContent = 'Keep this text';
        getSelection().selectAllChildren(box);
        const text = record(scene, 'c');
        getSelection().removeAllRanges();
        box.setAttribute('role', 'menu');
        const menu = record(scene, 'v');
        return { called, desktop, composing, copy, repeat, paste, field, other, text, menu };
      } finally {
        delete navigator.vendor;
        delete navigator.maxTouchPoints;
        delete document.execCommand;
        box.remove();
        area.remove();
        scene.blur();
      }
    })()`);
    assert.deepEqual(state, { called: ['copy', 'paste'], desktop: false, composing: false, copy: true, repeat: true, paste: true, field: false, other: false, text: false, menu: false });
  });

  it('plays independently during an export and reopens its progress without starting another encode', limits, async () => {
    const dialog = `document.querySelector('[role="dialog"]:not([data-toast])')`;
    const ring = `document.querySelector('[data-export-progress]')`;
    const outputStage = `document.querySelector('[data-export-stage] iframe')`;
    await page.evaluate(`Object.defineProperty(navigator, 'deviceMemory', { configurable: true, value: 8 })`);
    await page.evaluate(`${button('Export')}.click()`);
    const gif = `document.querySelector('[role="dialog"]:not([data-toast]) button[aria-label*="GIF"]')`;
    assert.ok(await page.waitFor(gif, 15000));
    await page.evaluate(`${gif}.click()`);
    const start = `[...document.querySelectorAll('[role="dialog"]:not([data-toast]) button')].find(b => b.textContent.trim() === 'Export')`;
    assert.ok(await page.waitFor(`${start} && !${start}.disabled`, 15000));
    await page.evaluate(`${start}.click()`);
    assert.ok(await page.waitFor(`${ring} && ${outputStage} && !${dialog}`, 15000), 'progress appears outside the dialog');
    await page.evaluate(`${ready}.click()`);
    assert.ok(await page.waitFor(button('Pause'), 5000));
    assert.ok(await page.evaluate(`!!${outputStage} && !!document.querySelector('[data-video-stage] iframe')`));
    await shots(page, 'motion-rendering.png');
    await page.evaluate(`${ring}.closest('button').click()`);
    assert.ok(await page.waitFor(dialog, 5000));
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-export-stage]').length`), 1);
    await page.evaluate(`[...document.querySelectorAll('[role="dialog"]:not([data-toast]) button')].find(b => b.textContent.trim() === 'Cancel').click()`);
    assert.ok(await page.waitFor(`!${ring} && !${outputStage}`, 8000));
    assert.deepEqual(fs.existsSync(downloads) ? fs.readdirSync(downloads) : [], []);
  });

  it('downloads the offline player without static AbortSignal methods', limits, async () => {
    await page.evaluate(`(() => {
      delete AbortSignal.any;
      delete AbortSignal.timeout;
      document.querySelector('[data-video-transport] button[aria-label="Pause"]')?.click();
    })()`);
    await page.evaluate(`${button('Export')}.click()`);
    const html = `document.querySelector('[role="dialog"] button[aria-label*="HTML file"]')`;
    assert.ok(await page.waitFor(html, 10000));
    await page.evaluate(`${html}.click()`);
    const start = `[...document.querySelectorAll('[role="dialog"]:not([data-toast]) button')].find(b => b.textContent.trim() === 'Export')`;
    assert.ok(await page.waitFor(`${html}?.ariaPressed === 'true' && ${start} && !${start}.disabled`, 10000));
    await page.evaluate(`${start}.click()`);
    const file = path.join(downloads, 'Harbour.html');
    assert.ok(await until(() => fs.existsSync(file), 15000), await page.evaluate('document.body.innerText.slice(-500)'));
    assert.match(fs.readFileSync(file, 'utf8'), /Harbour/);
    assert.deepEqual(page.problems, []);
  });

  it('keeps a withdrawn download permission final even after the file was made', limits, async () => {
    const tab = await browser.load(url, { ready });
    try {
      await tab.evaluate(`(() => {
        const send = window.fetch;
        window.fetch = (input, options) => {
          if (!String(input).includes('_api/downloads')) return send(input, options);
          window.refusals = (window.refusals ?? 0) + 1;
          return Promise.resolve(Response.json({ code: 'not_writer', message: 'The owner turned off downloads.' }, { status: 403 }));
        };
        ${button('Export')}.click();
      })()`);
      const dialog = `document.querySelector('[role="dialog"]:not([data-toast])')`;
      const html = `${dialog}?.querySelector('button[aria-label*="HTML file"]')`;
      assert.ok(await tab.waitFor(html, 10000));
      await tab.evaluate(`${html}.click()`);
      const save = `[...${dialog}.querySelectorAll('button')].find(b => b.textContent.trim() === 'Export')`;
      assert.ok(await tab.waitFor(`${html}?.ariaPressed === 'true' && ${save} && !${save}.disabled`, 10000));
      await tab.evaluate(`${save}.click()`);
      assert.ok(await tab.waitFor(`document.body.innerText.includes('The owner turned off downloads.')`, 15000));
      assert.equal(await tab.evaluate('window.refusals'), 1);
      const text = await tab.evaluate('document.body.innerText');
      assert.match(text, /You can\u2019t export this video/);
      assert.doesNotMatch(text, /Download instead|Try again/);
    } finally {
      await tab.close();
    }
  });

  it('keeps typing during page creation, restores a deleted page by key and leaves text undo to the field', limits, async () => {
    const pages = `document.querySelector('[data-motion-pages]')`;
    const field = `document.querySelector('input[aria-label="Page name"]')`;
    const item = (root, label) => `[...document.querySelectorAll('${root}')].find(b => b.textContent.trim() === '${label}')`;
    const add = item('[data-page-menu] button', 'New page');
    const gone = item('[role=menuitem]', 'Delete page');
    const yes = item('[role=dialog]:not([data-toast]) button', 'Delete');
    const click = async (query) => {
      assert.ok(await page.waitFor(`${query} && !${query}.disabled`, 7000), query);
      await page.evaluate(`${query}.click()`);
    };
    await click(pages);
    assert.ok(await page.waitFor(`${add} && !${add}.disabled`, 7000));
    await page.evaluate(`(() => {
      ${add}.click();
      for (const key of ['B', 'a', 't', 'Backspace', 'y']) {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key }));
      }
    })()`);
    assert.ok(await page.waitFor(`${field}?.value === 'Bay'`, 5000), 'early keys form the name');
    await page.press('Enter');
    const viewing = `${pages}?.ariaLabel === 'Pages, Bay'`;
    assert.ok(await page.waitFor(viewing, 8000));
    await click(pages);
    await click(button('Page options for Bay'));
    await click(gone);
    await click(yes);
    assert.ok(await page.waitFor(`${pages} && !(${viewing}) && !${yes}`, 8000));
    await page.press('z', mod);
    assert.ok(await page.waitFor(viewing, 8000), 'Undo restores the active page and its variant');
    await click(pages);
    await click(add);
    assert.ok(await page.waitFor(`${field} && document.activeElement === ${field}`, 5000));
    const original = await page.evaluate(`${field}.value`);
    await page.evaluate(`${field}.addEventListener('input', e => { window.lastInput = e.inputType; })`);
    await page.type('D');
    assert.ok(await page.waitFor(`${field}?.value === 'D' && document.queryCommandEnabled('undo')`, 4000));
    await page.press('z', { ...mod, commands: ['undo'] });
    assert.equal(await page.evaluate('window.lastInput'), 'historyUndo');
    assert.equal(await page.evaluate(`${field}.value`), original);
    assert.ok(await page.evaluate(viewing));
    await page.press('Escape');
    assert.deepEqual(page.problems, []);
  });
});
