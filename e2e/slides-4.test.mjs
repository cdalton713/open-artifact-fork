// Editing on the stage of the installed Slides editor: table lines, speaker notes and swapping what is selected.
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
const node = at => `document.querySelector('${EDIT} [data-open-artifacts-path="${at}"]')`;
const cell = at => `document.querySelector('${EDIT} [data-open-artifacts-cell="${at}"]')`;
const line = axis => `document.querySelector('[data-open-artifacts-table-line="${axis}"]')`;
const button = name => `[...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent).trim() === ${JSON.stringify(name)})`;
const menuItem = label => `[...document.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]')].find(el => el.textContent.trim().startsWith(${JSON.stringify(label)}))`;
const announced = `[...document.querySelectorAll('[role="status"]')].map(el => el.textContent).join('|')`;
const selectedCount = `[...(document.querySelector('[data-open-artifacts-overlay]')?.children ?? [])].filter(el => el.classList.contains('border-accent')).length`;
const toasts = `[...document.querySelectorAll('[data-toast]')].map(el => el.textContent).join('|')`;
const notes = `document.querySelector('[data-speaker-notes]')`;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

describe('slides editing on the stage', { skip: skipFor('slides') || browserOff || !findChrome() }, () => {
  let browser, run, mac;
  before(async () => {
    const home = tmpDir('slides-editing-home');
    run = cli(install(typePath('slides')).dir, { HOME: home, OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('slides-editing-state') });
    browser = await launch();
  });
  after(async () => {
    await browser?.close();
    removeTmp();
  });

  /** A deck of `slides` (the body of each) in a tab of its own; `t` closes it. */
  async function deck(t, slides, { setup, query = '' } = {}) {
    const root = tmpDir('slides-editing');
    const project = path.join(root, 'project');
    const order = Object.keys(slides);
    fs.mkdirSync(path.join(project, 'slides'), { recursive: true });
    fs.mkdirSync(path.join(root, '_blobs'));
    const upload = (rgb, size) => {
      const bytes = png(rgb, size);
      const id = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
      fs.writeFileSync(path.join(root, '_blobs', id + '.png'), bytes);
      return '/_blob/' + id;
    };
    const more = setup?.({ root, project, upload }) ?? {};
    fs.writeFileSync(path.join(project, 'deck.json'), JSON.stringify({
      v: 5, lists: 'css', title: 'Example', order, cover: order[0], createdOnFiles: { v: 1, at: '2026-12-19T00:00:00Z' },
      sections: {}, faces: {}, designSystems: [], ...more,
    }));
    const file = id => path.join(project, 'slides', id + '.html');
    for (const [id, body] of Object.entries(slides)) fs.writeFileSync(file(id), body.startsWith('<section ') ? body : `<section id="${id}">${body}</section>`);
    const { url } = await run.json(['open', root, '--type', 'slides', '--json']);
    const tabs = [];
    t.after(async () => {
      for (const tab of tabs) await tab.close();
      await run.run(['stop', root]);
    });
    const open = async (slide = order[0]) => {
      const tab = await browser.load(new URL(`index.html?lang=en${query}#slide-~${slide}`, url).href, { ready: `!!document.querySelector('${EDIT}[data-open-artifacts-slide="${slide}"]')` });
      tabs.push(tab);
      mac ??= await tab.evaluate("navigator.platform.includes('Mac')");
      return tab;
    };
    return { page: await open(), open, read: id => fs.readFileSync(file(id), 'utf8'), upload, root };
  }

  const middle = (page, element) => page.evaluate(`(() => { const r = (${element}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  const clickOn = async (page, element, options) => page.click(...await middle(page, element), options);
  const command = (page, key, options = {}) => page.press(key, { meta: mac, ctrl: !mac, ...options });
  /** ⌘ and a key held down: one press, then `held` repeats of it. */
  async function hold(page, key, code, keyCode, held, { mod = true, shift = false } = {}) {
    const modifiers = (mod ? (mac ? 4 : 2) : 0) | (shift ? 8 : 0);
    const down = { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: keyCode, modifiers };
    await page.cdp('Input.dispatchKeyEvent', down);
    for (let n = 0; n < held; n++) await page.cdp('Input.dispatchKeyEvent', { ...down, autoRepeat: true });
    await page.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, modifiers });
  }
  /** Copy or cut as the browser sends it, answering what went to the clipboard. */
  const take = (page, kind) => page.evaluate(`(() => {
    const data = new DataTransfer();
    (document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent('${kind}', { bubbles: true, cancelable: true, clipboardData: data }));
    return Object.fromEntries([...data.types].map(type => [type, data.getData(type)]));
  })()`);
  const paste = (page, data) => page.evaluate(`(() => {
    const data = new DataTransfer();
    for (const [type, text] of Object.entries(${JSON.stringify(data)})) data.setData(type, text);
    (document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  })()`);
  const select = async (page, at, count = 1) => {
    await clickOn(page, node(at));
    assert.ok(await page.waitFor(`${selectedCount} === ${count}`), 'nothing was selected');
  };
  /** Paste to replace, from the menu of the selected element: with text selected, its keys align the text instead. */
  const pasteToReplace = async (page, at) => {
    await page.rightClick(...await middle(page, node(at)));
    assert.ok(await page.waitFor(menuItem('Paste to replace')), 'no Paste to replace in the menu');
    await clickOn(page, menuItem('Paste to replace'));
    assert.ok(await page.waitFor(`window === top && !document.querySelector('[role="menu"]')`), 'the menu stayed open');
  };
  const openNotes = async page => {
    await clickOn(page, button('View'));
    assert.ok(await page.waitFor(menuItem('Speaker notes')));
    await clickOn(page, menuItem('Speaker notes'));
    await page.press('Escape');
    assert.ok(await page.waitFor(notes), 'the notes pane did not open');
  };
  /** Picks rows or columns of the table: the first by ⌘-click on its handle, the others with it held too. */
  const pickLines = async (page, axis, cells) => {
    for (const at of cells) {
      await page.hover(...await middle(page, cell(at)));
      assert.ok(await page.waitFor(line(axis)), 'no handle for ' + at);
      await clickOn(page, line(axis), { meta: mac, ctrl: !mac });
    }
  };

  const GRID = '<table style="position:absolute;left:200px;top:200px;width:800px;font-size:32px">' +
    '<tr><td>A1</td><td>B1</td></tr><tr><td>A2</td><td>B2</td></tr><tr><td>A3</td><td>B3</td></tr></table>';

  it('copies and cuts the picked row alone, and one undo brings a cut row back', async t => {
    const { page, read } = await deck(t, { start: GRID });
    await select(page, '0');
    await pickLines(page, 'row', ['1:0']);
    const copied = await take(page, 'copy');
    assert.equal(copied['text/plain'], 'A2\tB2');
    await take(page, 'cut');
    assert.ok(await until(() => !read('start').includes('A2')), read('start'));
    assert.ok(read('start').includes('A1') && read('start').includes('A3'), read('start'));
    await command(page, 'z');
    assert.ok(await until(() => read('start').includes('A2')), read('start'));
    assert.deepEqual(await crashes(page), []);
  });

  it('keeps the table when Delete is held on a picked row', async t => {
    const { page, read } = await deck(t, { start: GRID });
    await select(page, '0');
    await pickLines(page, 'row', ['1:0']);
    await hold(page, 'Delete', 'Delete', 46, 5, { mod: false });
    assert.ok(await until(() => !read('start').includes('A2')), read('start'));
    await pause(500);
    assert.ok(read('start').includes('A1') && read('start').includes('A3'), read('start'));
    assert.deepEqual(await crashes(page), []);
  });

  it('duplicates the picked rows right after them, once for a held key', async t => {
    const { page, read } = await deck(t, { start: GRID });
    await select(page, '0');
    await pickLines(page, 'row', ['0:0', '1:0']);
    await hold(page, 'd', 'KeyD', 68, 4);
    const cells = () => read('start').match(/\b[AB]\d\b/g).join(' ');
    assert.ok(await until(() => cells() === 'A1 B1 A2 B2 A1 B1 A2 B2 A3 B3'), cells());
    assert.ok(await page.waitFor(`${announced}.includes('Row')`), await page.evaluate(announced));
    await pause(400);
    assert.equal(cells(), 'A1 B1 A2 B2 A1 B1 A2 B2 A3 B3');
    assert.deepEqual(await crashes(page), []);
  });

  it('inserts a table ready for typing, and undo takes the untouched one away', async t => {
    const { page, read } = await deck(t, { start: '<h1 style="position:absolute;left:100px;top:60px;width:600px;font-size:60px">Head</h1>' });
    const insert = async () => {
      await clickOn(page, button('Table'));
      const size = `document.querySelector('[role="grid"][aria-label="Table size"] [aria-label="3 × 3"]')`;
      assert.ok(await page.waitFor(size), 'no size picker');
      await clickOn(page, size);
      assert.ok(await page.waitFor(`document.activeElement?.dataset.openArtifactsCell === '0:0' && document.activeElement.isContentEditable`), 'the first cell is not being written in: ' + await page.evaluate(`document.activeElement?.outerHTML.slice(0, 200)`));
    };
    await insert();
    await page.type('First');
    await page.press('Escape');
    assert.ok(await until(() => read('start').includes('First')), read('start'));
    assert.match(read('start'), /<table[^>]*width:900px/);
    const kept = read('start');
    await insert();
    assert.ok(await until(() => read('start').match(/<table/g).length === 2), read('start'));
    await command(page, 'z');
    assert.ok(await until(() => read('start') === kept), read('start'));
    assert.deepEqual(await crashes(page), []);
  });

  it('shrinks columns wider than their frame and lets pictures in cells wrap', async t => {
    const wide = (id, width) => `<table id="${id}" style="position:absolute;left:0;top:${id === 'a' ? 0 : 500}px;width:${width}px;font-size:32px"><tr><td style="width:900px">L</td><td style="width:900px">R</td></tr></table>`;
    const { page } = await deck(t, { start: wide('a', 1000) + wide('b', 1800) });
    const columns = await page.evaluate(`['0:0', '0:1'].map(at => [...document.querySelectorAll('${EDIT} [data-open-artifacts-cell="' + at + '"]')].map(el => Math.round(el.offsetWidth)))`);
    assert.deepEqual(columns, [[500, 900], [500, 900]]);
    assert.deepEqual(await page.evaluate(`[0, 1].map(at => {
      const table = document.querySelector('${EDIT} [data-open-artifacts-path="' + at + '"]');
      return getComputedStyle(table).getPropertyValue('--beside-wrap').trim();
    })`), ['wrap', '']);
    assert.deepEqual(await crashes(page), []);
  });

  it('makes a list of a marker typed in the notes, and one undo gives the marker back', async t => {
    const { page, read } = await deck(t, { start: '<h1>Head</h1><aside>Opening</aside>' });
    await openNotes(page);
    await page.evaluate(`{ ${notes}.focus(); getSelection().selectAllChildren(${notes}); getSelection().collapseToEnd(); }`);
    await page.press('Enter');
    await page.type('- ');
    assert.ok(await page.waitFor(`!!${notes}.querySelector('li')`), await page.evaluate(`${notes}.innerHTML`));
    await command(page, 'z');
    assert.ok(await page.waitFor(`!${notes}.querySelector('li') && ${notes}.textContent.includes('-')`), await page.evaluate(`${notes}.innerHTML`));
    await command(page, 'z', { shift: true });
    assert.ok(await page.waitFor(`!!${notes}.querySelector('li')`));
    await page.type('Point');
    assert.ok(await until(() => /Opening\s*\n\s*- Point/.test(read('start'))), read('start'));
    assert.deepEqual(await crashes(page), []);
  });

  it('formats selected notes from the strip over them and gives the words back after its menu', async t => {
    const { page, read } = await deck(t, { start: '<h1>Head</h1><aside>Opening words</aside>' });
    const strip = `document.querySelector('[role="toolbar"][aria-label="Speaker notes formatting"]')`;
    await openNotes(page);
    await page.evaluate(`{ ${notes}.focus(); getSelection().selectAllChildren(${notes}); }`);
    assert.ok(await page.waitFor(strip), 'no strip over the words');
    assert.ok(await page.evaluate(`(() => { const s = ${strip}.getBoundingClientRect(); return s.left >= 0 && s.top >= 0 && s.right <= innerWidth && s.bottom <= innerHeight; })()`));
    await clickOn(page, `${strip}.querySelector('[aria-label="Bold"]')`);
    assert.ok(await until(() => read('start').includes('**Opening words**')), read('start'));
    await clickOn(page, `${strip}.querySelector('[aria-label^="List"]')`);
    assert.ok(await page.waitFor(menuItem('Numbered list')));
    await clickOn(page, menuItem('Numbered list'));
    assert.ok(await page.waitFor(`!!${notes}.querySelector('ol li') && document.activeElement === ${notes} && getSelection().toString().includes('Opening words') && !!${strip}`), await page.evaluate(`document.activeElement.outerHTML.slice(0, 200)`));
    await page.press('Escape');
    assert.deepEqual(await crashes(page), []);
  });

  it('writes notes under a slide of the grid', async t => {
    const { page, read } = await deck(t, { start: '<h1>Head</h1><aside>Opening</aside>', next: '<h1>Two</h1>' });
    await clickOn(page, button('View'));
    assert.ok(await page.waitFor(menuItem('Grid')));
    await clickOn(page, menuItem('Grid'));
    const tile = id => `document.querySelector('[data-tile-notes="${id}"]')`;
    assert.ok(await page.waitFor(tile('start')), 'the grid shows no notes');
    await page.evaluate(`${tile('start')}.focus()`);
    await page.press('Enter');
    assert.ok(await page.waitFor(`document.activeElement?.isContentEditable && ${tile('start')}.contains(document.activeElement)`), 'Enter did not open the notes');
    await page.type(' remarks');
    await page.press('Escape');
    assert.ok(await until(() => /<aside>\s*Opening remarks\s*<\/aside>/.test(read('start'))), read('start'));
    assert.ok(await page.waitFor(`!${tile('start')}.querySelector('[contenteditable]')`));
    assert.deepEqual(await crashes(page), []);
  });

  const BOX = '<p style="position:absolute;left:200px;top:200px;width:700px;font-size:44px;color:#224488">Old words</p>';

  it('swaps the words of the selected text for what is pasted after Paste to replace, in one undo step', async t => {
    const { page, read } = await deck(t, { start: BOX });
    await select(page, '0');
    await pasteToReplace(page, '0');
    assert.ok(await page.waitFor(`${toasts}.includes('to replace what’s selected')`), await page.evaluate(toasts));
    await paste(page, { 'text/plain': 'Fresh words' });
    assert.ok(await until(() => read('start').includes('Fresh words')), read('start'));
    assert.ok(!read('start').includes('Old words') && read('start').includes('font-size:44px') && read('start').includes('#224488'), read('start'));
    assert.equal(read('start').match(/<p /g).length, 1);
    assert.ok(await page.waitFor(`!${toasts}.includes('to replace what’s selected')`));
    await command(page, 'z');
    assert.ok(await until(() => read('start').includes('Old words') && !read('start').includes('Fresh words')), read('start'));
    assert.deepEqual(await crashes(page), []);
  });

  it('pastes beside the selection again once Escape has ended the wait', async t => {
    const { page, read } = await deck(t, { start: BOX });
    await select(page, '0');
    await pasteToReplace(page, '0');
    assert.ok(await page.waitFor(`${toasts}.includes('to replace what’s selected')`));
    await page.press('Escape');
    await paste(page, { 'text/plain': 'Fresh words' });
    assert.ok(await until(() => read('start').includes('Fresh words')), read('start'));
    assert.ok(read('start').includes('Old words'), read('start'));
    assert.deepEqual(await crashes(page), []);
  });

  it('puts a copied object in the place of the selected one, frame kept', async t => {
    const { page, read } = await deck(t, {
      start: '<div id="one" style="position:absolute;left:100px;top:100px;width:300px;height:200px;background:#cc3333"></div>' +
        '<div id="two" style="position:absolute;left:900px;top:500px;width:300px;height:200px;background:#3355cc;transform:rotate(20deg)"></div>',
    });
    await select(page, '0');
    await take(page, 'copy');
    await select(page, '1');
    await hold(page, 'r', 'KeyR', 82, 0, { shift: true });
    assert.ok(await until(() => read('start').match(/#cc3333/g)?.length === 2 && !read('start').includes('#3355cc')), read('start'));
    assert.match(read('start'), /left:900px;top:500px[^"]*rotate\(20deg\)/);
    await command(page, 'z');
    assert.ok(await until(() => read('start').includes('#3355cc')), read('start'));
    assert.deepEqual(await crashes(page), []);
  });

  it('refuses a copied slide in the place of an object, and the deck keeps its slides', async t => {
    const { page, read } = await deck(t, {
      start: '<div style="position:absolute;left:100px;top:100px;width:300px;height:200px;background:#cc3333"></div>', next: '<h1>Two</h1>',
    });
    await clickOn(page, `document.querySelectorAll('[data-open-artifacts-thumbs] [data-slide-index]')[1]`);
    assert.ok(await page.waitFor(`!!document.querySelector('${EDIT}[data-open-artifacts-slide="next"]')`));
    await take(page, 'copy');
    await clickOn(page, `document.querySelectorAll('[data-open-artifacts-thumbs] [data-slide-index]')[0]`);
    assert.ok(await page.waitFor(node('0')));
    await select(page, '0');
    // A copied slide is not offered in the menu; the keys say why.
    await page.rightClick(...await middle(page, node('0')));
    assert.ok(await page.waitFor(menuItem('Copy')));
    assert.equal(await page.evaluate(`!!${menuItem('Paste to replace')}`), false);
    await page.press('Escape');
    assert.ok(await page.waitFor(`window === top && !document.querySelector('[role="menu"]')`));
    await hold(page, 'r', 'KeyR', 82, 0, { shift: true });
    assert.ok(await page.waitFor(`${toasts}.includes('can’t go here')`), await page.evaluate(toasts));
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-open-artifacts-thumbs] [data-slide-index]').length`), 2);
    assert.ok(read('start').includes('#cc3333'));
    assert.deepEqual(await crashes(page), []);
  });

  it('fills an empty box with a background with the copied picture', async t => {
    let photo;
    const slides = {};
    const { page, read } = await deck(t, Object.defineProperty(slides, 'start', { enumerable: true, get: () =>
      '<div style="position:absolute;left:100px;top:100px;width:400px;height:240px;background:linear-gradient(90deg, #cc3333, #3355cc)"></div>' +
      `<img src="${photo}" alt="Red" style="position:absolute;left:900px;top:500px;width:400px;height:200px">` }), { setup: ({ upload }) => { photo = upload([186, 23, 35], { width: 400, height: 200 }); } });
    await select(page, '1');
    await take(page, 'copy');
    await select(page, '0');
    await hold(page, 'r', 'KeyR', 82, 0, { shift: true });
    assert.ok(await until(() => read('start').match(/<img/g)?.length === 2), read('start'));
    assert.match(read('start'), /<img[^>]*left:100px;top:100px;width:400px;height:240px[^>]*object-fit:cover/);
    assert.deepEqual(await crashes(page), []);
  });

  it('lists Paste to replace on a picture’s menu once something is copied', async t => {
    const { page } = await deck(t, { start: BOX }, {});
    await select(page, '0');
    await take(page, 'copy');
    await page.rightClick(...await middle(page, node('0')));
    assert.ok(await page.waitFor(menuItem('Paste')));
    assert.ok(await page.evaluate(`!!${menuItem('Paste to replace')}`), await page.evaluate(`[...document.querySelectorAll('[role="menuitem"]')].map(el => el.textContent).join('|')`));
    assert.deepEqual(await crashes(page), []);
  });

  it('follows a finger: taps select and open, a selected or held object moves, and a swipe turns the slide', async t => {
    const words = '<p style="position:absolute;left:1100px;top:760px;width:500px;font-size:60px">Words here</p>';
    const card = '<div style="position:absolute;left:300px;top:200px;width:600px;height:300px;background:#44aa77"></div>';
    const { page, read } = await deck(t, { start: card + words, next: card });
    await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    const finger = (type, ...at) => page.cdp('Input.dispatchTouchEvent', { type, touchPoints: at.length ? [{ x: at[0], y: at[1], id: 1 }] : [] });
    /** Goes down at the middle of `element`, rests for `rest` ms, slides off by `dx`, `dy` and lets go. */
    const stroke = async (element, dx = 0, dy = 0, rest = 0) => {
      const [x, y] = await middle(page, element);
      await finger('touchStart', x, y);
      if (rest) await pause(rest);
      for (let n = 1; dx || dy ? n <= 8 : false; n++) {
        await finger('touchMove', x + dx * n / 8, y + dy * n / 8);
        await pause(16);
      }
      await finger('touchEnd');
    };
    const at = () => /<div[^>]*left:([\d.]+)px/.exec(read('start'))?.[1];
    const from = at();
    const shown = `document.querySelector('[data-open-artifacts-stage] ${EDIT}')?.dataset.openArtifactsSlide`;

    await stroke(node('0'), 20, 90);
    await pause(700);
    assert.deepEqual([at(), await page.evaluate(selectedCount)], [from, 0], 'a finger that slid off an object took it along');
    await stroke(node('0'));
    assert.ok(await page.waitFor(`${selectedCount} === 1`), 'a tap selected nothing');
    await stroke(node('0'), 60, 20);
    assert.ok(await until(() => at() !== from), 'the selected object stayed where it was');
    const moved = at();
    await stroke(node('1'));
    await stroke(node('0'), 60, 20, 600);
    assert.ok(await until(() => at() !== moved), 'the held object stayed where it was');
    assert.equal(await page.evaluate(`document.querySelectorAll('[role="menu"]').length`), 0, 'holding an object opened a menu');

    await stroke(node('1'));
    await stroke(node('1'));
    assert.ok(await page.waitFor(`!!document.querySelector('[data-open-artifacts-editing]')`), 'a second tap did not open the words');
    await stroke(node('0'));
    assert.ok(await page.waitFor(`window === top && !document.querySelector('[data-open-artifacts-editing]')`), 'the words stayed open');
    await stroke(node('1'), -90, 4);
    assert.ok(await page.waitFor(`${shown} === 'next'`), 'a swipe did not turn to the next slide');
    await stroke(node('0'), 90, 4);
    assert.ok(await page.waitFor(`${shown} === 'start'`), 'a swipe back did not turn to the slide before');
    assert.deepEqual(await crashes(page), []);
  });

  it('hides what joins the page under an open dialog from screen readers, but not what speaks up', async t => {
    const { page } = await deck(t, { start: '<h1>Head</h1>' });
    const add = (id, attributes = '') => page.evaluate(`document.body.insertAdjacentHTML('beforeend', '<div id="${id}" ${attributes}>Text</div>')`);
    const hidden = id => page.evaluate(`document.getElementById('${id}').getAttribute('aria-hidden')`);
    const dialog = `document.querySelector('[role="dialog"]:not([aria-modal="false"])')`;
    await add('before');
    for (const type of ['keyDown', 'keyUp']) await page.cdp('Input.dispatchKeyEvent', { type, key: '?', code: 'Slash', windowsVirtualKeyCode: 191, modifiers: 8 });
    assert.ok(await page.waitFor(`!!${dialog}`), 'the shortcuts did not open');
    await add('late');
    await add('news', 'role="status"');
    await add('alarm', 'role="alert"');
    assert.ok(await page.waitFor(`document.getElementById('late').getAttribute('aria-hidden') === 'true'`), 'what came later can be read behind the dialog');
    assert.deepEqual([await hidden('before'), await hidden('news'), await hidden('alarm')], ['true', null, null]);
    assert.equal(await page.evaluate(`!!${dialog}.closest('[aria-hidden="true"]')`), false);
    await page.press('Escape');
    assert.ok(await page.waitFor(`window === top && !${dialog}`), 'the shortcuts stayed open');
    assert.ok(await page.waitFor(`document.getElementById('late').getAttribute('aria-hidden') === null`), 'the page stayed hidden');
    assert.equal(await hidden('before'), null);
    assert.deepEqual(await crashes(page), []);
  });

  it('moves dragged words with their marks, copies them with the key held, and takes only the words from elsewhere', async t => {
    const { page, read } = await deck(t, { start: '<p style="position:absolute;left:200px;top:200px;width:1500px;font-size:60px">Alpha <span style="color:#cc0000">bravo</span> charlie delta</p>' });
    const editing = `document.querySelector('[data-open-artifacts-editing]')`;
    const text = `${editing}?.textContent.replaceAll('\\u00a0', ' ')`;
    const word = (value, side = 0.5) => page.evaluate(`(() => {
      const walker = document.createTreeWalker(${editing}, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const at = walker.currentNode.data.indexOf('${value}');
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(walker.currentNode, at);
        range.setEnd(walker.currentNode, at + ${value.length});
        const r = range.getBoundingClientRect();
        return [r.x + r.width * ${side}, r.y + r.height / 2];
      }
    })()`);
    const pick = async value => {
      await page.clickTimes(...await word(value), 2);
      assert.ok(await page.waitFor(`getSelection().toString().trim() === '${value}'`), value + ' was not picked');
    };
    await page.clickTimes(...await middle(page, node('0')), 2);
    assert.ok(await page.waitFor(`!!${editing}`), 'the words did not open');

    await pick('bravo');
    await page.dragDrop(await word('bravo'), await word('delta', 0.99), { hold: 400 });
    assert.ok(await page.waitFor(`${text} === 'Alpha charlie deltabravo'`), await page.evaluate(text));
    await pick('charlie');
    await page.dragDrop(await word('charlie'), await word('Alpha', 0.01), { hold: 400, modifiers: mac ? 1 : 2 });
    assert.ok(await page.waitFor(`${text}.startsWith('charlie') && ${text}.split('charlie').length === 3`), await page.evaluate(text));

    const data = { items: [{ mimeType: 'text/html', data: '<h1 style="background:red"><a href="https://example.com">Rich</a></h1>' }, { mimeType: 'text/plain', data: 'Rich ' }], dragOperationsMask: 1 };
    const [x, y] = await word('charlie', 0.01);
    for (const type of ['dragEnter', 'dragOver', 'drop']) await page.cdp('Input.dispatchDragEvent', { type, x, y, data });
    assert.ok(await page.waitFor(`${text}.startsWith('Rich charlie')`), await page.evaluate(text));
    assert.equal(await page.evaluate(`!!${editing}.querySelector('h1, a')`), false, 'markup came in with the words');

    await page.press('Escape');
    const until = Date.now() + 5000;
    while (!read('start').includes('Rich') && Date.now() < until) await pause(50);
    assert.match(read('start'), /<span style="color:[^"]+">bravo<\/span>/);
    assert.doesNotMatch(read('start'), /<h1|<a |background/);
    assert.deepEqual(await crashes(page), []);
  });
});
