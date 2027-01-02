// Text and formatting in the installed Slides editor: typing, pasting, fonts, lists, themes and the properties panel.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { crashes, findChrome, launch } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { png, until } from './lib/http.mjs';
import { browserOff, install, removeTmp, skipFor, tmpDir, typePath } from './lib/target.mjs';

const EDIT = '[data-open-artifacts-mode="edit"]';
const node = at => `document.querySelector('${EDIT} [data-open-artifacts-path="${at}"]')`;
const cell = at => `document.querySelector('${EDIT} [data-open-artifacts-cell="${at}"]')`;
const button = name => `[...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent).trim() === ${JSON.stringify(name)})`;
const toasts = `[...document.querySelectorAll('[data-toast]')].map(el => el.textContent).join('|')`;
/** A slide's source without its styles and line ends. */
const bare = source => source.replace(/ style="[^"]*"/g, '').replace(/\s*\n\s*/g, '');
const selectedCount = `[...(document.querySelector('[data-open-artifacts-overlay]')?.children ?? [])].filter(el => el.classList.contains('border-accent')).length`;
const tableLine = axis => `document.querySelector('[data-open-artifacts-table-line="${axis}"]')`;
const menuItem = label => `[...document.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]')].find(el => el.textContent.trim().startsWith(${JSON.stringify(label)}))`;
const option = name => `[...document.querySelectorAll('[role="option"]')].find(el => el.textContent.trim().startsWith(${JSON.stringify(name)}))`;
const fontField = `[...(document.querySelector('[data-open-artifacts-properties]')?.querySelectorAll('[role="combobox"]') ?? [])].find(el => el.getAttribute('aria-label')?.startsWith('Font: '))`;
const editor = `document.querySelector('${EDIT} [contenteditable="true"]')`;
const panel = `document.querySelector('[data-open-artifacts-properties]')`;
const inPanel = name => `[...(${panel}?.querySelectorAll('button, input, [role="slider"], [role="group"]') ?? [])].find(el => (el.getAttribute('aria-label') ?? el.textContent).trim() === ${JSON.stringify(name)})`;

const INTER = new URL('../node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2', import.meta.url);
/** In a page's beforeLoad: this computer has fonts of these names, which the page may see, or is 'denied'. */
const localFonts = (names, state) => `if (window === window.top) {
  const bytes = Uint8Array.from(atob('${fs.readFileSync(INTER).toString('base64')}'), c => c.charCodeAt(0));
  const face = family => ({ family, fullName: family + ' Regular', postscriptName: family.replaceAll(' ', '') + '-Regular', style: 'Regular', blob: async () => new Blob([bytes]) });
  window.queryLocalFonts = async () => { ${state === 'denied' ? "throw new DOMException('Not allowed', 'NotAllowedError');" : `return ${JSON.stringify(names)}.map(face);`} };
  const query = navigator.permissions.query.bind(navigator.permissions);
  navigator.permissions.query = what => what?.name === 'local-fonts' ? Promise.resolve({ state: 'prompt', onchange: null, addEventListener() {}, removeEventListener() {} }) : query(what);
}`;
/** In a page's beforeLoad: a file input that is clicked waits for `choose` instead of opening the system's dialog. */
const FILES = `HTMLInputElement.prototype.click = new Proxy(HTMLInputElement.prototype.click, { apply(click, input, args) { if (input.type === 'file') window.fileInput = input; else Reflect.apply(click, input, args); } });`;

describe('slides text and formatting', { skip: skipFor('slides') || browserOff || !findChrome() }, () => {
  let browser, run, mac, downloads;
  before(async () => {
    const home = tmpDir('slides-text-home');
    downloads = path.join(home, 'Downloads');
    fs.mkdirSync(downloads);
    run = cli(install(typePath('slides')).dir, { HOME: home, OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('slides-text-state') });
    browser = await launch();
  });
  after(async () => {
    await browser?.close();
    removeTmp();
  });

  /** A deck of `slides` (the body of each) in a tab of its own; `index` goes into deck.json, `t` closes the tab. */
  async function deck(t, slides, { setup, index = {}, query = '', beforeLoad, ignore } = {}) {
    const root = tmpDir('slides-text');
    const project = path.join(root, 'project');
    const order = Object.keys(slides);
    fs.mkdirSync(path.join(project, 'slides'), { recursive: true });
    fs.mkdirSync(path.join(root, '_blobs'));
    const store = (bytes, ext) => {
      const id = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
      fs.writeFileSync(path.join(root, '_blobs', id + ext), bytes);
      return '/_blob/' + id;
    };
    const more = setup?.({ root, project, store, upload: (rgb, size) => store(png(rgb, size), '.png'), slides }) ?? {};
    const manifest = path.join(project, 'deck.json');
    fs.writeFileSync(manifest, JSON.stringify({
      v: 5, lists: 'css', title: 'Example', order, cover: order[0], createdOnFiles: { v: 1, at: '2026-12-19T00:00:00Z' },
      sections: {}, faces: {}, designSystems: [], ...index, ...more,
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
      const tab = await browser.load(new URL(`index.html?lang=en${query}#slide-~${slide}`, url).href, { beforeLoad, ignore, ready: `!!document.querySelector('${EDIT}[data-open-artifacts-slide="${slide}"]')` });
      tabs.push(tab);
      mac ??= await tab.evaluate("navigator.platform.includes('Mac')");
      return tab;
    };
    const read = (id = order[0]) => fs.readFileSync(file(id), 'utf8');
    /** Waits until the slide on disk passes `test` (a string it holds, or a function of its source). */
    const saved = async (test, id = order[0]) => assert.ok(await until(() => (typeof test === 'string' ? read(id).includes(test) : test(read(id)))), `not saved: ${test}\n${read(id)}`);
    return { page: await open(), open, read, saved, root, project, manifest: () => JSON.parse(fs.readFileSync(manifest, 'utf8')) };
  }

  const middle = (page, element) => page.evaluate(`(() => { const r = (${element}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  const clickOn = async (page, element, options) => {
    assert.ok(await page.waitFor(`!!(${element})`), 'not on the page: ' + element);
    await page.evaluate(`(el => el.closest('[data-open-artifacts-properties]') && el.scrollIntoView({ block: 'nearest' }))(${element})`);
    await page.click(...await middle(page, element), options);
  };
  /** Waits until what a popup holds is there and no longer moves. */
  const atRest = async (page, element) => {
    assert.ok(await page.waitFor(`window === top && !!(${element})`), 'not in a popup: ' + element);
    await page.evaluate(`new Promise(done => {
      let last = '', still = 0;
      const look = () => {
        const now = JSON.stringify((${element})?.getBoundingClientRect());
        still = now === last ? still + 1 : 0;
        last = now;
        if (still > 8) done(); else requestAnimationFrame(look);
      };
      look();
    })`);
  };
  const clickAtRest = async (page, element) => {
    await atRest(page, element);
    await page.click(...await middle(page, element));
  };
  const command = (page, key, options = {}) => page.press(key, { meta: mac, ctrl: !mac, ...options });
  const paste = (page, data) => page.evaluate(`(() => {
    const data = new DataTransfer();
    for (const [type, text] of Object.entries(${JSON.stringify(data)})) data.setData(type, text);
    (document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  })()`);
  const select = async (page, at, count = 1) => {
    await clickOn(page, node(at));
    assert.ok(await page.waitFor(`${selectedCount} === ${count}`), 'nothing was selected');
  };
  const openPanel = async page => {
    if (!(await page.evaluate(`!!${panel}`))) await clickOn(page, button('Properties'));
    assert.ok(await page.waitFor(panel), 'the properties panel did not open');
  };
  /** Types `text` over what the panel's field `name` holds, and leaves it with Enter. */
  const setField = async (page, name, text) => {
    await clickOn(page, inPanel(name));
    await command(page, 'a', { commands: ['selectAll'] });
    await page.type(text);
    await page.press('Enter');
  };
  const present = async page => {
    await clickOn(page, button('Ways to present'));
    await clickOn(page, menuItem('This window'));
    assert.ok(await page.waitFor(`!!document.querySelector('[data-open-artifacts-mode="present"]')`), 'the presentation did not start');
  };
  /** Closes the panel; the slide has grown into its room afterwards. */
  const closePanel = async page => {
    const place = `JSON.stringify(document.querySelector('${EDIT}').getBoundingClientRect())`;
    const before = await page.evaluate(place);
    await clickOn(page, button('Properties'));
    assert.ok(await page.waitFor(`window === top && !${panel} && ${place} !== ${JSON.stringify(before)}`), 'the panel did not close');
    for (let last = '', now; last !== (now = await page.evaluate(`new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(${place}))))`));) last = now;
  };
  /** Double-clicks `word` in `element`, which picks it and opens the text for typing. */
  const pickWord = async (page, element, word) => {
    const at = await page.evaluate(`(() => {
      const words = document.createTreeWalker(${element}, NodeFilter.SHOW_TEXT);
      for (let text; (text = words.nextNode());) {
        const from = text.data.indexOf(${JSON.stringify(word)});
        if (from < 0) continue;
        const range = document.createRange();
        range.setStart(text, from);
        range.setEnd(text, from + ${word.length});
        const r = range.getBoundingClientRect();
        return [r.x + r.width / 2, r.y + r.height / 2];
      }
    })()`);
    await page.clickTimes(...at, 2);
    assert.ok(await page.waitFor(`window === top && ${editor} && getSelection().toString().includes(${JSON.stringify(word)})`), 'the double click did not pick the word');
  };
  /** Types into the cell at `at`, the caret at its end. */
  const editCell = async (page, at) => {
    await page.clickTimes(...await middle(page, cell(at)), 2);
    assert.ok(await page.waitFor(`window === top && document.activeElement === ${cell(at)}`), 'the cell did not open for typing');
    await page.press('End');
  };
  /** Picks the row or column of the cell at `at` with its handle. */
  const pickLine = async (page, axis, at) => {
    await page.hover(...await middle(page, cell(at)));
    await clickOn(page, tableLine(axis), { meta: mac, ctrl: !mac });
  };
  const shows = async (page, element, html) => assert.ok(await page.waitFor(`window === top && ${element}?.innerHTML === ${JSON.stringify(html)}`), `not ${html}: ` + await page.evaluate(`${element}?.innerHTML`));
  const showAll = `[...document.querySelectorAll('button')].find(el => el.textContent.startsWith('Show all installed fonts'))`;
  /** Opens the Font menu once the page knows whether it may list the installed fonts: an open menu does not take on the news. */
  const openFonts = async page => {
    for (let n = 0; n < 10; n++) {
      await clickOn(page, fontField);
      assert.ok(await page.waitFor(`window === top && !!${button('Add font file')}`), 'the Font menu did not open');
      if (await page.waitFor(`window === top && !!${showAll}`, 500)) return;
      await page.press('Escape');
      assert.ok(await page.waitFor(`window === top && !${button('Add font file')}`), 'the Font menu stayed open');
    }
    assert.fail('the menu never offers the installed fonts');
  };
  /** Answers the file input the page just opened. */
  const choose = async (page, ...files) => {
    assert.ok(await page.waitFor('window === top && !!window.fileInput'), 'no file was asked for');
    const { result } = await page.cdp('Runtime.evaluate', { expression: 'window.fileInput' });
    await page.cdp('DOM.setFileInputFiles', { files, objectId: result.objectId });
  };
  const copy = page => page.evaluate(`(() => {
    const data = new DataTransfer();
    (document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: data }));
    return Object.fromEntries([...data.types].map(type => [type, data.getData(type)]));
  })()`);
  const undoTyping = page => command(page, 'z', { commands: ['undo'] });
  /** Escape out of the typing, then out of the selection. */
  const leave = async page => {
    await page.press('Escape');
    assert.ok(await page.waitFor(`window === top && !${editor}`), 'Escape left the text open');
    await page.press('Escape');
  };
  /** Downloads the deck as the menu item `label` names it, and gives a reader of the files in the PowerPoint file. */
  const powerPoint = async (page, label) => {
    const before = new Set(fs.readdirSync(downloads));
    await clickOn(page, button('Download'));
    await clickAtRest(page, menuItem(label));
    const file = () => fs.readdirSync(downloads).find(name => name.endsWith('.pptx') && !before.has(name));
    assert.ok(await until(file, 15000), 'no file: ' + await page.evaluate(toasts));
    const saved = path.join(downloads, file());
    assert.ok(await page.waitFor(`window === top && ${toasts}.includes('Downloaded')`), 'the download was not announced');
    return name => execFileSync('unzip', ['-p', saved, name], { encoding: 'utf8' });
  };
  const clean = async page => {
    assert.deepEqual(await crashes(page), []);
    assert.deepEqual(page.problems, []);
  };

  it('scrolls the properties panel under its tabs, and Escape on a control there closes it and goes back to the slide', async t => {
    const { page, saved } = await deck(t, { start: '<div style="position:absolute;left:200px;top:200px;width:600px;height:300px;background:#ddeeff;border:4px dashed #223344"><p style="font-size:40px">Card words</p></div>' });
    await select(page, '0');
    await openPanel(page);
    assert.ok(await page.waitFor(`window === top && ${inPanel('Border')}`), 'the panel has no Border row');
    assert.equal(await page.evaluate(`${panel}.querySelectorAll('[data-fit]').length`), 0, 'a row of segments scrolls at the usual width');
    const scroller = `[...${panel}.querySelectorAll('*')].find(el => getComputedStyle(el).overflowY === 'auto')`;
    const tabs = `Math.round(${inPanel('Theme')}.getBoundingClientRect().top)`;
    const top = await page.evaluate(tabs);
    const [x, y] = await middle(page, scroller);
    await page.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: 240 });
    assert.ok(await page.waitFor(`window === top && ${scroller}.scrollTop > 100`), 'the wheel did not scroll the panel');
    assert.equal(await page.evaluate(tabs), top, 'the tabs scrolled with the panel');
    await clickOn(page, inPanel('Dotted'));
    await saved('dotted');
    await page.evaluate(`${inPanel('Dotted')}.focus()`);
    await page.press('Escape');
    assert.ok(await page.waitFor(`window === top && !${panel}`), 'Escape left the panel open');
    assert.ok(await page.waitFor(`window === top && !!document.activeElement.closest('[data-open-artifacts-stage]') && ${selectedCount} === 1`), 'the slide has no focus, or the selection went');
    await page.press('ArrowRight');
    await saved('left:201px');
    await clean(page);
  });

  it('picks the word under a double click, and all of a text that only holds its prompt', async t => {
    const { page, saved } = await deck(t, { start: '<p style="position:absolute;left:200px;top:100px;width:900px;font-size:48px">Alpha beta gamma</p><h2 data-starter="Click to add a title" style="position:absolute;left:200px;top:300px;width:900px;font-size:48px">Click to add a title</h2>' });
    await pickWord(page, node('0'), 'beta');
    assert.equal((await page.evaluate('getSelection().toString()')).trim(), 'beta');
    await page.type('delta');
    await leave(page);
    await saved('>Alpha delta gamma</p>');
    await pickWord(page, node('1'), 'title');
    assert.equal(await page.evaluate('getSelection().toString()'), 'Click to add a title');
    await page.type('Sales');
    await leave(page);
    await saved(source => /<h2 (?![^>]*data-starter)[^>]*>Sales<\/h2>/.test(source));
    await clean(page);
  });

  it('makes a list of a marker typed at the start of a text, and one undo gives the marker back', async t => {
    const { page, saved } = await deck(t, { start: '<p style="position:absolute;left:200px;top:100px;width:900px;font-size:32px"></p>' });
    await page.clickTimes(...await middle(page, node('0')), 2);
    assert.ok(await page.waitFor(`!!${editor}`));
    await page.type('1. ');
    assert.ok(await page.waitFor(`window === top && ${editor}?.localName === 'ol'`), 'the marker made no list');
    await undoTyping(page);
    assert.ok(await page.waitFor(`window === top && ${editor}?.localName === 'p' && ${editor}.textContent.trim() === '1.'`), 'undo did not give the marker back');
    await command(page, 'z', { shift: true, commands: ['redo'] });
    assert.ok(await page.waitFor(`window === top && ${editor}?.localName === 'ol'`), 'redo did not bring the list back');
    await page.type('First');
    await page.press('Enter');
    await page.type('Second');
    await leave(page);
    await saved(source => /<ol [^>]*>\s*<li>First<\/li>\s*<li>Second<\/li>\s*<\/ol>/.test(source));
    await clean(page);
  });

  it('links an address once a space follows it, and a mail link follows its words', async t => {
    const { page, saved } = await deck(t, { start: '<p style="position:absolute;left:200px;top:100px;width:1200px;font-size:32px"><a href="mailto:jo@example.com">jo@example.com</a></p><p style="position:absolute;left:200px;top:300px;width:1200px;font-size:32px">See</p>' });
    await pickWord(page, node('0'), 'com');
    await page.type('org');
    const card = `document.querySelector('[data-open-artifacts-link-card]')`;
    assert.ok(await page.waitFor(`${card}?.textContent.includes('jo@example.org')`), 'the card shows the old address');
    await page.press('Escape');
    assert.ok(await page.waitFor(`window === top && !${card} && !!${editor}`), 'Escape did not close the card alone');
    await leave(page);
    await saved('<a href="mailto:jo@example.org">jo@example.org</a>');
    await pickWord(page, node('1'), 'See');
    await page.press('End');
    await page.type(' https://example.com/a ');
    assert.ok(await page.waitFor(`window === top && ${editor}?.querySelector('a')?.textContent === 'https://example.com/a'`), 'the address made no link');
    await page.type('now');
    await leave(page);
    await saved(source => /See <a [^>]*href="https:\/\/example\.com\/a"[^>]*>https:\/\/example\.com\/a<\/a> now/.test(source));
    await clean(page);
  });

  it('writes a tab with Tab in a text with tab stops, and moves its line with the indent key', async t => {
    const { page, saved, read } = await deck(t, { start: '<p data-tabs="300 r600" style="position:absolute;left:200px;top:100px;width:900px;font-size:32px">One</p>' });
    await pickWord(page, node('0'), 'One');
    await page.press('End');
    await page.press('Tab');
    await page.type('two');
    await leave(page);
    await saved(source => /One(&#9;|\t)two/.test(source));
    await pickWord(page, node('0'), 'two');
    await command(page, ']');
    await leave(page);
    await saved(source => /<p data-tabs[^>]*>(&nbsp;|\u00a0)+One(&#9;|\t)two<\/p>/.test(source));
    assert.equal(read().match(/&#9;|\t/g).length, 1, 'the indent key wrote a tab');
    await clean(page);
  });

  it('breaks a line in a cell with Shift or Alt and Enter, and Enter alone goes to the next row', async t => {
    const { page, saved } = await deck(t, { start: '<table style="position:absolute;left:200px;top:200px;width:800px;font-size:32px"><tr><td>A1</td><td>B1</td></tr><tr><td>A2</td><td>B2</td></tr></table>' });
    await editCell(page, '0:0');
    await page.press('Enter', { shift: true });
    await page.type('second');
    await page.press('Enter', { alt: true });
    await page.type('third');
    await page.press('Enter');
    assert.ok(await page.waitFor(`window === top && document.activeElement === ${cell('1:0')}`), 'Enter did not go to the row below');
    await page.press('End');
    await page.type(' more');
    await leave(page);
    await saved(source => /<td>A1<br\s*\/?>second<br\s*\/?>third<\/td>/.test(source) && source.includes('>A2 more<'));
    await clean(page);
  });

  it('takes back what was typed and pasted into a cell, and from the next cell too, typing going on there', async t => {
    const { page, saved } = await deck(t, { start: '<table style="position:absolute;left:200px;top:200px;width:800px;font-size:32px"><tr><td>A1</td><td>B1</td></tr><tr><td>A2</td><td>B2</td></tr></table>' });
    await editCell(page, '0:0');
    await page.type(' typed');
    await paste(page, { 'text/plain': ' pasted' });
    await shows(page, cell('0:0'), 'A1 typed pasted');
    await undoTyping(page);
    await shows(page, cell('0:0'), 'A1');
    await page.type(' again');
    await paste(page, { 'text/plain': ' and again' });
    await page.press('Tab');
    await saved('A1 again and again');
    assert.ok(await page.waitFor(`window === top && document.activeElement === ${cell('0:1')}`));
    await undoTyping(page);
    await shows(page, cell('0:0'), 'A1');
    assert.ok(await page.waitFor(`window === top && document.activeElement === ${cell('0:1')}`), 'undo ended the typing');
    await clean(page);
  });

  it('sizes the words of every step of a diagram again after a long phrase is typed into one, in one undo step', async t => {
    const step = (left, words) => `<p style="position:absolute;left:${left}px;top:0px;width:360px;height:160px;background:#eef4f2;padding:16px;font-size:36px">${words}</p>`;
    const { page, saved, read } = await deck(t, { start: `<div data-group data-diagram="steps" style="position:absolute;left:160px;top:200px;width:1200px;height:200px">${step(0, 'Plan scope')}${step(400, 'Ship beta')}${step(800, 'Launch')}</div>` });
    const sizes = source => [...source.matchAll(/font-size:([\d.]+)px/g)].map(found => Number(found[1]));
    await page.clickTimes(...await middle(page, node('0.1')), 2);
    await pickWord(page, node('0.1'), 'beta');
    await command(page, 'a', { commands: ['selectAll'] });
    await page.type('Ship the beta to a hundred friendly customers and gather everything they say about it before launch');
    await leave(page);
    await saved(source => source.includes('hundred') && sizes(source).every(size => size < 36));
    const [first, second, third] = sizes(read());
    assert.ok(first === third && second < first, `sizes ${[first, second, third]}`);
    assert.ok(await page.evaluate(`${node('0.1')}.scrollHeight <= ${node('0.1')}.clientHeight + 1`), 'the words run over their step');
    await command(page, 'z');
    await saved(source => source.includes('Ship beta') && sizes(source).every(size => size === 36));
    await clean(page);
  });

  it('fills the cells from the one typed in with a pasted range, around a merged one, in one undo step', async t => {
    const { page, saved, read } = await deck(t, { start: '<table data-cells style="position:absolute;left:200px;top:200px;width:800px;font-size:32px"><tr><td rowspan="2">tall</td><td>r1</td></tr><tr><td>r2</td></tr></table>' });
    await editCell(page, '0:1');
    await page.type(' typed');
    await paste(page, { 'text/plain': 'x\ty\nz\tw\nu\tv' });
    await saved(source => bare(source).includes('<tr><td rowspan="2">tall</td><td>x</td><td>y</td></tr><tr><td>z</td><td>w</td></tr><tr><td></td><td>u</td><td>v</td></tr>'));
    await undoTyping(page);
    await saved(source => bare(source).includes('<tr><td rowspan="2">tall</td><td>r1 typed</td></tr><tr><td>r2</td></tr></table>'));
    const before = read();
    await paste(page, { 'text/plain': Array.from({ length: 101 }, (_, i) => `${i}\tx`).join('\n') });
    assert.ok(await page.waitFor(`${toasts}.includes('too many rows or columns')`), 'a table past the limit was not refused');
    assert.equal(read(), before);
    await clean(page);
  });

  it('fills the picked row with a pasted table, which stays picked as the table grows, and gives plain words a text of their own', async t => {
    const { page, saved } = await deck(t, { start: '<table style="position:absolute;left:200px;top:200px;width:800px;font-size:32px"><tr><td>A1</td><td>B1</td></tr><tr><td>A2</td><td>B2</td></tr></table>' });
    await select(page, '0');
    await pickLine(page, 'row', '1:0');
    await paste(page, { 'text/plain': 'a\tb\tc\nd\te\tf' });
    await saved(source => bare(source).includes('<tr><td>A1</td><td>B1</td><td></td></tr><tr><td>a</td><td>b</td><td>c</td></tr><tr><td>d</td><td>e</td><td>f</td></tr>'));
    await paste(page, { 'text/plain': 'g\th\ti\nj\tk\tl' });
    await saved(source => bare(source).includes('<tr><td>A1</td><td>B1</td><td></td></tr><tr><td>g</td><td>h</td><td>i</td></tr><tr><td>j</td><td>k</td><td>l</td></tr></table>'));
    await paste(page, { 'text/plain': 'Just some words' });
    await saved(source => /<\/table><div data-text><p>Just some words<\/p><\/div>/.test(bare(source)));
    await clean(page);
  });

  it('draws pasted Markdown with its formatting, table and list as one object, and keeps the numbers of a pasted list', async t => {
    const { page, saved } = await deck(t, { start: '<p style="position:absolute;left:200px;top:100px;width:500px;font-size:28px">Other</p>' });
    await paste(page, { 'text/plain': '# Plan\n\nSome **bold** words\n\n| Name | N |\n|---|---|\n| Al | 1 |\n\n- one\n- two' });
    await saved(source => bare(source).includes('<p>Some <b>bold</b> words</p>') && bare(source).includes('<tr><th>Name</th><th>N</th></tr><tr><td>Al</td><td>1</td></tr>') && bare(source).includes('<ul><li>one</li><li>two</li></ul>'));
    assert.ok(await page.waitFor(`${selectedCount} === 1`), 'the words, table and list are not one object');
    await command(page, 'z');
    await saved(source => bare(source).endsWith('<p>Other</p></section>'));
    await paste(page, { 'text/plain': 'c\nd', 'text/html': '<ol start="3"><li>c</li><li>d</li></ol>' });
    await saved(source => bare(source).includes('<ol start="3"><li>c</li><li>d</li></ol>'));
    await clean(page);
  });

  it('refuses cells that would make the slide too large for its file, and takes fewer', async t => {
    const drawing = seed => `<svg viewBox="0 0 100 100" style="position:absolute;left:${seed * 300}px;top:700px;width:200px;height:200px"><path d="M0 0${Array.from({ length: 56000 }, (_, i) => `L${10 + ((i * seed) % 87)}.${i % 10} ${10 + (i % 89)}`).join('')}"/></svg>`;
    const { page, saved, read } = await deck(t, { start: `${drawing(1)}${drawing(2)}<table style="position:absolute;left:200px;top:100px;width:800px;font-size:20px"><tr><td>A1</td><td>B1</td></tr><tr><td>A2</td><td>B2</td></tr></table>` });
    const before = read();
    await editCell(page, '0:0');
    await paste(page, { 'text/plain': Array.from({ length: 10 }, () => `${'word '.repeat(1600)}\t${'word '.repeat(1600)}`).join('\n') });
    assert.ok(await page.waitFor(`${toasts}.includes('This slide can’t hold this table’s cells — remove some first.')`), 'no reason was given: ' + await page.evaluate(toasts));
    assert.equal(read(), before);
    await paste(page, { 'text/plain': 'a\tb\nc\td' });
    await saved(source => bare(source).includes('<tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr>'));
    await clean(page);
  });

  it('lists the fonts of this computer once asked to, and saves the chosen one with the deck for other people', async t => {
    const { page, open, saved, manifest, project } = await deck(t, { start: '<p style="position:absolute;left:200px;top:100px;width:900px;font-size:48px">Alpha beta</p>' }, { beforeLoad: localFonts(['Quokka Local', 'Zebra Local']) });
    await select(page, '0');
    await openPanel(page);
    await openFonts(page);
    assert.notEqual(...await page.evaluate(`(() => { const s = getComputedStyle(document.querySelector('[data-testid="font-menu-foot"]')); return [s.borderTopColor, s.color]; })()`), 'the line above the foot is as dark as its words');
    assert.equal(await page.evaluate(`!!${option('Zebra Local')}`), false);
    await clickOn(page, showAll);
    assert.ok(await page.waitFor(`window === top && !!${option('Quokka Local')} && !!${option('Zebra Local')}`), 'the fonts of this computer are not listed');
    await page.type('zeb');
    assert.ok(await page.waitFor(`window === top && !!${option('Zebra Local')} && !${option('Quokka Local')}`), 'typing does not search the list');
    await page.press('Enter');
    await saved('Zebra Local');
    const face = () => Object.values(manifest().faces).find(one => one.family === 'Zebra Local');
    assert.ok(await until(() => face()?.installed?.length === 1, 15000), 'the file was not saved: ' + JSON.stringify(manifest().faces));
    assert.ok(fs.readdirSync(path.join(project, '../_blobs')).some(name => name.startsWith(face().installed[0].src.split('/').at(-1))), 'no file holds the font');
    const other = await open();
    assert.ok(await other.waitFor(`[...document.fonts].some(f => f.family.includes('Zebra Local') && f.status === 'loaded')`), 'another page does not draw the font');
    await clean(page);
  });

  it('tells how to find a font when the browser keeps the installed ones to itself', async t => {
    const { page } = await deck(t, { start: '<p style="position:absolute;left:200px;top:100px;width:900px;font-size:48px">Alpha beta</p>' }, { beforeLoad: localFonts([], 'denied') });
    await select(page, '0');
    await openPanel(page);
    await openFonts(page);
    await clickOn(page, showAll);
    assert.ok(await page.waitFor(`${toasts}.includes('To find one, type its full name.')`), 'nothing was said');
    await clean(page);
  });

  it('puts an added font file on the selected text, and one undo takes the font and its file back', async t => {
    const { page, saved, read, manifest } = await deck(t, { start: '<p style="position:absolute;left:200px;top:100px;width:900px;font-size:48px">Alpha beta</p>' }, { beforeLoad: FILES });
    const before = read();
    await select(page, '0');
    await openPanel(page);
    await clickOn(page, fontField);
    await clickOn(page, button('Add font file'));
    await choose(page, fileURLToPath(INTER));
    await saved(source => /font-family:[^;"]*Inter/.test(source));
    assert.ok(await until(() => Object.values(manifest().faces).some(face => /^Inter/.test(face.family) && JSON.stringify(face).includes('/_blob/'))), JSON.stringify(manifest().faces));
    assert.ok(await page.waitFor(`window === top && /^Font: Inter/.test(${fontField}?.getAttribute('aria-label'))`), 'the field does not name the font');
    await command(page, 'z');
    await saved(source => bare(source) === bare(before) && !source.includes('Inter'));
    assert.ok(await until(() => Object.keys(manifest().faces).length === 0), 'the deck still carries the font');
    await clean(page);
  });

  it('asks for another font before the words of a text whose font is missing here are typed in or replaced', async t => {
    const words = (top, text) => `<p style="position:absolute;left:200px;top:${top}px;width:900px;font-size:48px;font-family:'Wanted Sans'">${text}</p>`;
    const { page, saved, read } = await deck(t, { start: words(100, 'Alpha beta') + words(400, 'Gamma delta') }, { index: { faces: { wanted: { family: 'Wanted Sans', installed: [] } } }, beforeLoad: localFonts(['Quokka Local']) });
    const before = read();
    const asks = `!!document.querySelector('[data-testid="missing-font-dialog"]') && document.querySelector('[role="dialog"]')?.textContent.includes('You don’t have Wanted Sans')`;
    await page.clickTimes(...await middle(page, node('0')), 2);
    assert.ok(await page.waitFor(asks), 'no question about the font');
    assert.equal(await page.evaluate(`!!${editor}`), false, 'the text opened under the question');
    await clickOn(page, button('Cancel'));
    assert.ok(await page.waitFor(`window === top && !document.querySelector('[role="dialog"]')`));
    assert.equal(read(), before);
    await page.clickTimes(...await middle(page, node('0')), 2);
    assert.ok(await page.waitFor(asks));
    await clickOn(page, button('Replace font'));
    assert.ok(await page.waitFor(`window === top && !!${editor}`), 'the text did not open once its font was replaced');
    await saved(source => source.split('Wanted Sans').length === 2 && source.indexOf('Wanted Sans') > source.indexOf('Alpha'));
    await leave(page);
    await command(page, 'z');
    await saved(source => source.split('Wanted Sans').length === 3);

    await page.rightClick(...await middle(page, node('1')));
    await clickOn(page, menuItem('Paste to replace'));
    await paste(page, { 'text/plain': 'New words' });
    assert.ok(await page.waitFor(asks), 'no question before the words were replaced');
    await clickOn(page, button('Replace font'));
    await saved(source => source.includes('>New words</p>') && !source.includes('Gamma') && source.split('Wanted Sans').length === 2);
    await clean(page);
  });

  it('takes the web font of copied text along to another deck, and says so where there is no room for it', async t => {
    const link = family => `https://fonts.googleapis.com/css2?family=${family.replaceAll(' ', '+')}:wght@400;700&display=swap`;
    const options = { ignore: [/fonts\.(googleapis|gstatic)\.com/] };
    const from = await deck(t, { start: '<p style="position:absolute;left:200px;top:100px;width:900px;font-size:48px;font-family:\'Rubik Mono One\', sans-serif">Alpha beta</p>' }, { ...options, index: { faces: { rubik: { family: 'Rubik Mono One', href: link('Rubik Mono One') } } } });
    await select(from.page, '0');
    const copied = await copy(from.page);
    const to = await deck(t, { start: '<p style="position:absolute;left:200px;top:500px;width:900px;font-size:48px">Other</p>' }, options);
    await paste(to.page, copied);
    await to.saved(source => /font-family:[^;"]*Rubik Mono One/.test(source) && source.includes('Alpha beta'));
    assert.ok(await until(() => Object.values(to.manifest().faces).some(face => face.family === 'Rubik Mono One' && face.href.includes('Rubik'))), JSON.stringify(to.manifest().faces));
    await command(to.page, 'z');
    await to.saved(source => !source.includes('Alpha beta'));
    assert.ok(await until(() => Object.keys(to.manifest().faces).length === 0), 'the font stayed behind');

    const names = Array.from({ length: 32 }, (_, i) => `Spare ${String.fromCharCode(65 + i % 26)}${i}`);
    const full = await deck(t, { start: names.map((name, i) => `<p style="position:absolute;left:${100 + 400 * (i % 4)}px;top:${400 + 60 * Math.floor(i / 4)}px;width:380px;font-size:24px;font-family:'${name}'">${name}</p>`).join('') }, { ...options, index: { faces: Object.fromEntries(names.map((name, i) => ['f' + i, { family: name, href: link(name) }])) } });
    await paste(full.page, copied);
    await full.saved('Alpha beta');
    assert.ok(await full.page.waitFor(`${toasts}.includes('Rubik Mono One')`), 'nothing said the font was left out');
    assert.equal(Object.keys(full.manifest().faces).length, 32);
    await clean(from.page);
    await clean(to.page);
    await clean(full.page);
  });

  it('resizes an element live while the W of its Width field is dragged, both sides with a locked ratio, in one undo step', async t => {
    const { page, saved, read } = await deck(t, { start: '<div style="position:absolute;left:200px;top:100px;width:400px;height:200px;background:#ddeeff"></div>' });
    await select(page, '0');
    await openPanel(page);
    const letter = `[...${panel}.querySelectorAll('span, label')].find(el => el.children.length === 0 && el.textContent === 'W')`;
    const size = `(() => { const s = getComputedStyle(${node('0')}); return [parseFloat(s.width), parseFloat(s.height)]; })()`;
    /** Drags the letter and reads the stage before it is let go. */
    const drag = async by => {
      const [x, y] = await middle(page, letter);
      const mouse = (type, at) => page.cdp('Input.dispatchMouseEvent', { type, x: at, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
      await mouse('mousePressed', x);
      for (let step = 1; step <= 10; step++) await mouse('mouseMoved', x + by * step / 10);
      assert.ok(await page.waitFor(`(${size})[0] !== 400`), 'the slide does not follow the drag');
      const shown = await page.evaluate(size);
      assert.ok(read().includes('width:400px'), 'the drag was saved before its end');
      await mouse('mouseReleased', x + by);
      return shown;
    };
    const [wide, high] = await drag(40);
    assert.ok(wide > 400 && high === 200, `${wide} by ${high}`);
    await saved(`width:${wide}px;height:200px`);
    await command(page, 'z');
    await saved('width:400px;height:200px');
    await clickOn(page, `${panel}.querySelector('[role="switch"][aria-label="Lock ratio"]')`);
    await saved('data-keep-ratio');
    const [w, h] = await drag(40);
    assert.ok(w > 400 && Math.abs(w / h - 2) < 0.02, `${w} by ${h}`);
    await saved(`width:${w}px;height:${h}px`);
    await command(page, 'z');
    await saved('width:400px;height:200px');
    await clean(page);
  });

  it('sets the words in a selected card bold, aligned and larger, leaving the card itself as it is', async t => {
    const { page, saved } = await deck(t, { start: '<div style="position:absolute;left:200px;top:100px;width:600px;height:300px;background:#ddeeff"><p style="font-size:32px;font-weight:700">One</p><p style="font-size:24px">Two</p></div>' });
    const styles = source => ({ card: /<div style="([^"]*)"/.exec(source)[1], texts: [...source.matchAll(/<p style="([^"]*)"/g)].map(match => match[1]) });
    const all = test => source => styles(source).texts.length === 2 && styles(source).texts.every(test) && styles(source).card === 'position:absolute;left:200px;top:100px;width:600px;height:300px;background:#ddeeff';
    await select(page, '0');
    await command(page, 'b');
    await saved(all(style => style.includes('font-weight:700')));
    await command(page, 'b');
    await saved(all(style => !style.includes('font-weight:700')));
    await command(page, 'e', { shift: true });
    await saved(all(style => style.includes('text-align:center')));
    await openPanel(page);
    await setField(page, 'Font size', '48');
    await saved(all(style => style.includes('font-size:48px')));
    await clean(page);
  });

  it('opens and closes the keyboard shortcuts over a text being typed in, and Escape closes them alone', async t => {
    const { page, saved } = await deck(t, { start: '<p style="position:absolute;left:200px;top:100px;width:900px;font-size:48px">Alpha beta</p>' });
    const shortcuts = `[...document.querySelectorAll('[role="dialog"]')].find(el => /keyboard shortcuts/i.test(el.textContent))`;
    const typing = `window === top && !${shortcuts} && !!${editor} && document.activeElement === ${editor}`;
    await pickWord(page, node('0'), 'beta');
    await command(page, '/');
    assert.ok(await page.waitFor(`!!${shortcuts}`), 'the shortcuts did not open');
    assert.ok(await page.evaluate(`!!${editor}`), 'opening them ended the typing');
    await page.press('Escape');
    assert.ok(await page.waitFor(typing), 'Escape did more than close the shortcuts');
    await command(page, '/');
    assert.ok(await page.waitFor(`!!${shortcuts}`));
    await command(page, '/');
    assert.ok(await page.waitFor(typing), 'the same keys did not close them');
    await page.type('gamma');
    await leave(page);
    await saved('>Alpha gamma</p>');
    await clean(page);
  });

  it('gives a text its two rows of alignment only with room to spare, and takes both back at once', async t => {
    const { page, saved } = await deck(t, { start: '<p style="position:absolute;left:200px;top:100px;width:500px;font-size:40px">Auto</p><p style="position:absolute;left:200px;top:300px;width:500px;height:200px;font-size:40px">Fixed</p><p style="position:absolute;left:1000px;top:100px;width:120px;height:400px;font-size:40px;writing-mode:vertical-rl">Down</p>' });
    const names = group => `[...(${inPanel(group)}?.querySelectorAll('button') ?? [])].map(el => el.getAttribute('aria-label') ?? el.title).join()`;
    await select(page, '0');
    await openPanel(page);
    assert.ok(await page.waitFor(`${names('Text alignment')} === 'Left,Center,Right,Justify'`), await page.evaluate(names('Text alignment')));
    assert.equal(await page.evaluate(`!!${inPanel('Vertical alignment')}`), false);
    await select(page, '2');
    assert.ok(await page.waitFor(`${names('Text alignment')} === 'Top,Middle,Bottom,Justify'`), await page.evaluate(names('Text alignment')));
    await select(page, '1');
    assert.ok(await page.waitFor(`${names('Vertical alignment')} === 'Top,Middle,Bottom'`), await page.evaluate(names('Vertical alignment')));
    await clickOn(page, `[...${inPanel('Text alignment')}.querySelectorAll('button')][2]`);
    await saved('text-align:right');
    await clickOn(page, `[...${inPanel('Vertical alignment')}.querySelectorAll('button')][1]`);
    await saved(source => source.includes('text-align:right') && source.includes('align-content:center'));
    await clickOn(page, inPanel('Reset Align'));
    await saved(source => !source.includes('text-align') && !source.includes('align-content'));
    await command(page, 'z');
    await saved(source => source.includes('text-align:right') && source.includes('align-content:center'));
    await clean(page);
  });

  it('sets the line height of a text from Custom while it is typed in, and typing goes on', async t => {
    const { page, saved } = await deck(t, { start: '<p style="position:absolute;left:200px;top:100px;width:900px;font-size:40px">Alpha beta</p>' });
    await closePanel(page);
    await pickWord(page, node('0'), 'beta');
    await clickOn(page, `[...document.querySelectorAll('[role="toolbar"] button')].find(el => el.getAttribute('aria-label')?.startsWith('Text style: '))`);
    await clickOn(page, menuItem('Custom'));
    const field = name => `[...document.querySelectorAll('[role="dialog"] input')].find(el => el.getAttribute('aria-label') === '${name}')`;
    await clickOn(page, field('Line height'));
    await command(page, 'a', { commands: ['selectAll'] });
    await page.type('2');
    await page.press('Enter');
    await saved(source => /<p style="[^"]*line-height:2[;"]/.test(source));
    assert.equal(await page.evaluate(`parseFloat(getComputedStyle(${node('0')}).lineHeight)`), 80);
    await page.press('Escape');
    assert.ok(await page.waitFor(`window === top && !document.querySelector('[role="dialog"]') && !!${editor} && document.activeElement === ${editor}`), 'the text lost the focus: ' + await page.evaluate('document.activeElement.outerHTML.slice(0, 200)'));
    await page.type('gamma');
    await leave(page);
    await saved('Alpha gamma</p>');
    await clean(page);
  });

  it('adds a reflection and a contact shadow to a picture from Effects, sets how strong they are and takes them off', async t => {
    const { page, saved } = await deck(t, { start: '' }, { setup: ({ upload, slides }) => { slides.start = `<img src="${upload([186, 23, 35], { width: 400, height: 300 })}" alt="Red" style="position:absolute;left:200px;top:100px;width:400px;height:300px">`; } });
    await select(page, '0');
    await openPanel(page);
    for (const [name, mark] of [['Reflection', 'data-reflection'], ['Contact shadow', 'data-contact-shadow']]) {
      await clickOn(page, inPanel('Add to Effects'));
      await clickOn(page, menuItem(name));
      await saved(mark + '="');
      await setField(page, name, '60');
      await saved(mark + '="60"');
    }
    await clickOn(page, inPanel('Add to Effects'));
    assert.ok(await page.waitFor(`${menuItem('Reflection')}?.getAttribute('aria-disabled') === 'true'`), 'a second reflection is on offer');
    await page.press('Escape');
    await clickOn(page, inPanel('Remove reflection'));
    await saved(source => !source.includes('data-reflection') && source.includes('data-contact-shadow="60"'));
    await clickOn(page, inPanel('Remove contact shadow'));
    await saved(source => !source.includes('data-contact-shadow'));
    await command(page, 'z');
    await saved('data-contact-shadow="60"');
    await clean(page);
  });

  it('draws a connector dotted, and shows it as dotted once the deck is opened again', async t => {
    const { page, open, saved } = await deck(t, { start: '<x-connector x1="200" y1="400" x2="1000" y2="400" style="color:#112233;border-width:4px"></x-connector>' });
    const picked = name => `[...${panel}.querySelectorAll('button')].filter(el => (el.getAttribute('aria-label') ?? el.textContent).trim() === '${name}').some(el => el.getAttribute('aria-pressed') === 'true')`;
    const pick = async tab => {
      const [x, y] = await tab.evaluate(`(r => [r.x + r.width * 600 / 1920, r.y + r.height * 400 / 1080])(document.querySelector('${EDIT}').getBoundingClientRect())`);
      await tab.click(x, y);
      assert.ok(await tab.waitFor(inPanel('Dotted')), 'the connector was not picked');
    };
    await openPanel(page);
    await pick(page);
    assert.equal(await page.evaluate(picked('Dotted')), false);
    await clickOn(page, inPanel('Dotted'));
    await saved('border-style:dotted');
    const again = await open();
    await openPanel(again);
    await pick(again);
    assert.ok(await again.waitFor(picked('Dotted')), 'Dotted is not picked');
    await clean(page);
    await clean(again);
  });

  it('takes hex digits alone in the color picker, turns down other words, and marks which of Theme and Custom shows', async t => {
    const { page, saved } = await deck(t, { start: '<div style="position:absolute;left:200px;top:100px;width:400px;height:200px;background:#00aa0080"></div>' });
    const popup = `[...document.querySelectorAll('[role="dialog"]')].at(-1)`;
    const tab = name => `[...document.querySelectorAll('[role="dialog"] [role="tab"]')].find(el => el.textContent.trim() === '${name}')`;
    const hex = `document.querySelector('[role="dialog"] input[aria-label="Hex color"]')`;
    const fill = `[...${panel}.querySelectorAll('button')].find(el => el.getAttribute('aria-label')?.startsWith('Fill: '))`;
    const write = async text => {
      await clickOn(page, hex);
      await command(page, 'a', { commands: ['selectAll'] });
      await page.type(text);
    };
    const show = async () => {
      await clickOn(page, fill);
      assert.ok(await page.waitFor(`${hex} || ${tab('Custom')}`));
      if (!(await page.evaluate(`!!${hex}`))) await clickAtRest(page, tab('Custom'));
      await atRest(page, hex);
    };
    await select(page, '0');
    await openPanel(page);
    await show();
    await page.hover(5, 5);
    assert.ok(await page.waitFor(`getComputedStyle(${tab('Custom')}).backgroundColor !== getComputedStyle(${tab('Theme')}).backgroundColor`), 'both tabs look alike');
    await write('f00');
    await page.press('Enter');
    await saved('background:rgba(255, 0, 0, 0.5)');
    await write('zzz');
    assert.ok(await page.waitFor(`${hex}.getAttribute('aria-invalid') === 'true'`), 'the words were not turned down');
    await page.press('Tab');
    assert.ok(await page.waitFor(`${hex}.value === '#FF0000'`), 'the color did not come back');
    await write('1122zz');
    await page.press('Escape');
    assert.ok(await page.waitFor(`${hex}?.value === '#FF0000'`), 'the first Escape did more than take the words back');
    await page.press('Escape');
    assert.ok(await page.waitFor(`window === top && !${popup}`), 'the second Escape left the picker open');
    await show();
    await write('778899');
    await clickOn(page, `${panel}.querySelector('h3')`);
    await saved('background:rgba(119, 136, 153, 0.5)');
    await clean(page);
  });

  it('keeps a long drag in the color picker as one undo step, and turns the hue by one and by ten with the keys', async t => {
    const { page, saved } = await deck(t, { start: '<div style="position:absolute;left:200px;top:100px;width:400px;height:200px;background:#00aa00"></div>' });
    const inPopup = name => `document.querySelector('[role="dialog"] [aria-label="${name}"]')`;
    const custom = `[...document.querySelectorAll('[role="dialog"] [role="tab"]')].find(el => el.textContent.trim() === 'Custom')`;
    await select(page, '0');
    await openPanel(page);
    await clickOn(page, `[...${panel}.querySelectorAll('button')].find(el => el.getAttribute('aria-label')?.startsWith('Fill: '))`);
    await clickAtRest(page, custom);
    await atRest(page, inPopup('Hue'));
    const hue = `(el => el.matches('[role="slider"], input') ? el : el.querySelector('[role="slider"], input'))(${inPopup('Hue')})`;
    await page.evaluate(`${hue}.focus()`);
    const turned = () => page.evaluate(`Number(${hue}.getAttribute('aria-valuenow') ?? ${hue}.value)`);
    assert.equal(await turned(), 120);
    await page.press('ArrowRight');
    assert.equal(await turned(), 121);
    await page.press('ArrowRight', { shift: true });
    assert.equal(await turned(), 131);
    await page.press('End');
    assert.equal(await turned(), 360);
    await saved('background:#aa0000');
    const [x, y] = await middle(page, inPopup('Saturation and brightness'));
    const mouse = (type, by) => page.cdp('Input.dispatchMouseEvent', { type, x: x + by, y: y - by / 2, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    await mouse('mousePressed', 0);
    for (let by = 2; by <= 48; by += 2) {
      await mouse('mouseMoved', by);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    await mouse('mouseReleased', 48);
    await saved(source => !source.includes('background:#aa0000'));
    await clickOn(page, `${panel}.querySelector('h3')`);
    await command(page, 'z');
    await saved('background:#aa0000');
    await clean(page);
  });

  it('calls a text between automatic margins as wide as its words, and drops those margins when it fills the row', async t => {
    const { page, saved } = await deck(t, { start: '<div style="position:absolute;left:200px;top:100px;width:1200px;height:600px;display:flex;flex-direction:column;background:#eeeeee"><p style="margin:0 auto;font-size:48px;background:#ffcc00">Between</p><p style="font-size:32px">Second</p></div>' });
    const sizing = `[...${panel}.querySelectorAll('[aria-label="Width sizing"]')][0]`;
    await select(page, '0.0');
    await openPanel(page);
    assert.ok(await page.waitFor(`${sizing}?.textContent.trim() === 'Hug'`), await page.evaluate(`${sizing}?.textContent`));
    await clickOn(page, sizing);
    await clickOn(page, option('Fill'));
    await saved(source => /<p style="[^"]*font-size:48px/.test(source) && !source.includes('auto'));
    assert.ok(await page.waitFor(`Math.abs(${node('0.0')}.getBoundingClientRect().width - ${node('0')}.getBoundingClientRect().width) < 1`), 'the text does not fill the row');
    await clean(page);
  });

  it('shows the format bar over a selected text on every tab of the panel but Properties', async t => {
    const { page } = await deck(t, { start: '<p style="position:absolute;left:200px;top:100px;width:900px;font-size:48px">Alpha</p>' });
    const bar = `document.querySelector('[role="toolbar"][aria-label="Text format"]')`;
    const tab = name => `[...${panel}.querySelectorAll('button')].find(el => el.textContent.trim() === '${name}')`;
    await select(page, '0');
    await openPanel(page);
    assert.ok(await page.waitFor(`window === top && !${bar}`), 'the bar shows what Properties shows');
    for (const name of ['Layers', 'Animate', 'Theme']) {
      await clickOn(page, tab(name));
      assert.ok(await page.waitFor(bar), 'no format bar on ' + name);
    }
    await clickOn(page, tab('Properties'));
    assert.ok(await page.waitFor(`window === top && !${bar}`), 'the bar stayed on Properties');
    await clean(page);
  });

  it('sets the background of a slide through the box that covers it, and shows Mixed for slides that differ', async t => {
    const cover = '<div style="position:absolute;left:0;top:0;width:1920px;height:1080px;background:linear-gradient(90deg,#eeddcc,#ccddee)"></div>';
    const { page, saved } = await deck(t, { start: `<section id="start" style="background:#ffffff">${cover}<p style="position:absolute;left:200px;top:100px;width:900px;font-size:48px">Alpha</p></section>`, plain: '<section id="plain" style="background:#ffffff"><p style="font-size:48px">Beta</p></section>' });
    const background = `[...${panel}.querySelectorAll('button')].find(el => el.getAttribute('aria-label')?.startsWith('Background: '))`;
    const popup = `document.querySelector('[role="dialog"]')`;
    await openPanel(page);
    await clickOn(page, background);
    const angle = `[...${popup}.querySelectorAll('input')].find(el => /angle/i.test(el.getAttribute('aria-label') ?? ''))`;
    await atRest(page, angle);
    await clickOn(page, angle);
    await command(page, 'a', { commands: ['selectAll'] });
    await page.type('45');
    await page.press('Enter');
    await saved(source => source.includes('linear-gradient(45deg') && source.includes('background:#ffffff'));
    await clickOn(page, `[...${popup}.querySelectorAll('button')].find(el => el.textContent.trim() === 'Color')`);
    await clickOn(page, `${popup}.querySelector('input[aria-label="Hex color"]')`);
    await command(page, 'a', { commands: ['selectAll'] });
    await page.type('112233');
    await page.press('Enter');
    await saved(source => bare(source).includes('<p>Alpha</p>') && !source.includes('<div') && source.includes('<section id="start" style="background:#112233">'));
    await page.press('Escape');
    assert.ok(await page.waitFor(`window === top && !${popup}`));
    const slides = `document.querySelectorAll('[role="option"]')`;
    await clickOn(page, `${slides}[0]`);
    await clickOn(page, `${slides}[1]`, { shift: true });
    assert.ok(await page.waitFor(`${background}?.getAttribute('aria-label') === 'Background: Mixed'`), await page.evaluate(`${background}?.getAttribute('aria-label')`));
    await clean(page);
  });

  it('fades a half-clear text in to its own opacity while presenting', async t => {
    const { page, saved } = await deck(t, { start: '<p data-build-in="fade" style="position:absolute;left:200px;top:100px;width:900px;font-size:80px">Fading</p>' });
    await select(page, '0');
    await openPanel(page);
    await setField(page, 'Opacity', '50');
    await saved('opacity:0.5');
    await present(page);
    const shown = `document.querySelector('[data-open-artifacts-mode="present"] [data-open-artifacts-path="0"]')`;
    assert.ok(await page.waitFor(`${shown} && getComputedStyle(${shown}).visibility === 'hidden'`), 'the text shows before its step');
    await page.press('ArrowRight');
    assert.ok(await page.waitFor(`getComputedStyle(${shown}).visibility === 'visible'`));
    const seen = await page.evaluate(`new Promise(done => { const all = []; const until = performance.now() + 1500; const look = () => { all.push(Number(getComputedStyle(${shown}).opacity)); if (performance.now() < until) requestAnimationFrame(look); else done([Math.max(...all), all.at(-1)]); }; look(); })`);
    assert.deepEqual(seen, [0.5, 0.5]);
    await page.press('Escape');
    await clean(page);
  });

  it('lines up the buttons over a table side by side, none on top of another', async t => {
    const { page } = await deck(t, { start: '<table style="position:absolute;left:200px;top:200px;width:1200px;font-size:32px"><tr><td>A1</td><td>B1</td></tr><tr><td>A2</td><td>B2</td></tr></table>' });
    await closePanel(page);
    await clickOn(page, node('0'));
    const bar = `document.querySelector('[role=toolbar][aria-label="Table"]')`;
    assert.ok(await page.waitFor(`window === top && !!${bar}?.querySelector('button[aria-label^="Font size"]')`));
    const overlaps = await page.evaluate(`(() => {
      const boxes = [...${bar}.querySelectorAll('button')].filter(el => el.getBoundingClientRect().width).map(el => [el.getAttribute('aria-label'), el.getBoundingClientRect()]);
      return boxes.slice(1).flatMap(([name, box], i) => (box.left < boxes[i][1].right - 1 && box.top < boxes[i][1].bottom && box.bottom > boxes[i][1].top ? [boxes[i][0] + ' under ' + name] : []));
    })()`);
    assert.deepEqual(overlaps, []);
    await clean(page);
  });

  /** A deck of two slides with a design system of two themes installed. */
  const themed = t => deck(t, {
    start: '<h1 style="color:#112233;font-size:80px">Quarter in review</h1><div style="position:absolute;left:200px;top:600px;width:400px;height:200px;background:#cc3333"></div>',
    next: '<h1 style="color:#112233;font-size:80px">Next quarter</h1><div style="position:absolute;left:200px;top:600px;width:400px;height:200px;background:#cc3333"></div>',
  }, {
    index: { designSystems: [{ title: 'Night', namespace: 'night', artifact: '', version: null, copiedAt: '2026-12-19T00:00:00Z' }] },
    setup: ({ project }) => {
      fs.mkdirSync(path.join(project, 'ds/night'), { recursive: true });
      fs.writeFileSync(path.join(project, 'ds/night/tokens.json'), JSON.stringify({
        name: 'Night',
        color: {
          themes: [{ id: 'dark', name: 'Dark' }, { id: 'light', name: 'Light' }],
          tokens: [
            { name: 'bg', value: { dark: '#0b1020', light: '#fafafa' } },
            { name: 'text', value: { dark: '#223355', light: '#121212' } },
            { name: 'primary', value: { dark: '#ff7a59', light: '#0066cc' } },
          ],
        },
        type: { families: { display: 'Georgia, serif', body: 'Arial, sans-serif' } },
      }));
    },
  });
  const fill = path => `getComputedStyle(${node(path)}).backgroundColor`;

  it('shows a look on the slide while the pointer is over it, and takes a picked one back with the first undo', async t => {
    const { page, saved } = await themed(t);
    const look = id => `document.querySelector('[role="listbox"] [data-look="${id}"]')`;
    await openPanel(page);
    await clickOn(page, inPanel('Theme'));
    assert.ok(await page.waitFor(`window === top && !!${look('night/light')}`));
    await page.hover(...await middle(page, look('night/light')));
    assert.ok(await page.waitFor(`window === top && ${fill('1')} === 'rgb(0, 102, 204)'`), 'the look under the pointer is not on the slide');
    await page.hover(...await middle(page, `${panel}.querySelector('h3')`));
    assert.ok(await page.waitFor(`window === top && ${fill('1')} === 'rgb(204, 51, 51)'`), 'the slide kept the look the pointer has left');
    await clickOn(page, look('night/light'));
    for (const id of ['start', 'next']) await saved(source => source.includes('background:#0066cc') && source.includes('background:#fafafa') && !source.includes('#cc3333'), id);
    await page.waitFor(`window === top && ${look('night/light')}.getAttribute('aria-selected') === 'true'`);
    await command(page, 'z');
    for (const id of ['start', 'next']) await saved('background:#cc3333', id);
    await clean(page);
  });

  it('makes one undo step of a color dragged in the theme palette whose picker closes meanwhile, and none of one dragged back', async t => {
    const { page, saved, read } = await themed(t);
    const inPicker = name => `document.querySelector('[role="dialog"] [aria-label="${name}"]')`;
    const mouse = (type, x, y) => page.cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    const custom = `[...document.querySelectorAll('[role="dialog"] [role="tab"]')].find(el => el.textContent.trim() === 'Custom')`;
    const openAccent = async () => {
      await clickOn(page, `${panel}.querySelector('button[aria-label^="Accent"]')`);
      await clickAtRest(page, custom);
      await atRest(page, inPicker('Hue'));
    };
    await openPanel(page);
    await clickOn(page, inPanel('Theme'));
    await clickOn(page, `[...${panel}.querySelectorAll('button')].find(el => el.textContent.trim() === 'Palette')`);
    await openAccent();
    const [x, y] = await middle(page, inPicker('Saturation and brightness'));
    await mouse('mousePressed', x, y);
    for (let by = 4; by <= 40; by += 4) await mouse('mouseMoved', x + by, y);
    assert.ok(await page.waitFor(`window === top && ${fill('1')} !== 'rgb(204, 51, 51)'`), 'the slide does not follow the drag');
    await page.press('Escape');
    assert.ok(await page.waitFor(`window === top && !document.querySelector('[role="dialog"]')`), 'Escape left the picker open');
    await mouse('mouseReleased', x + 40, y);
    for (const id of ['start', 'next']) await saved(source => !source.includes('#cc3333'), id);
    const dragged = read('start');

    await openAccent();
    const hue = await page.evaluate(`(() => { const r = ${inPicker('Hue')}.getBoundingClientRect(); return [r.x, r.y + r.height / 2, r.width]; })()`);
    const before = await page.evaluate(fill('1'));
    await mouse('mousePressed', hue[0] + 1, hue[1]);
    for (const part of [0.1, 0.3, 0.5]) await mouse('mouseMoved', hue[0] + hue[2] * part, hue[1]);
    assert.ok(await page.waitFor(`window === top && ${fill('1')} !== ${JSON.stringify(before)}`), 'the slide does not follow the hue');
    for (const to of [hue[0] + hue[2] * 0.1, hue[0] - 20]) await mouse('mouseMoved', to, hue[1]);
    await mouse('mouseReleased', hue[0] - 20, hue[1]);
    assert.ok(await page.waitFor(`window === top && ${fill('1')} === ${JSON.stringify(before)}`), 'the color did not come back');
    await page.press('Escape');
    await page.waitFor(`window === top && !document.querySelector('[role="dialog"]')`);
    assert.equal(read('start'), dragged);
    await command(page, 'z');
    for (const id of ['start', 'next']) await saved('background:#cc3333', id);
    await clean(page);
  });

  it('strikes the words of the picked row alone, each keeping its color', async t => {
    const { page, saved } = await deck(t, { start: '<table style="position:absolute;left:200px;top:200px;width:1200px;font-size:32px"><tr><td>H1</td><td>H2</td></tr><tr><td>A1</td><td style="color:#cc0000">Red</td></tr><tr><td>A2</td><td>B2</td></tr></table>' });
    const strike = `document.querySelector('[role="toolbar"][aria-label="Table"] button[aria-label="Strikethrough"]')`;
    const struck = at => page.evaluate(`(() => { const words = ${cell(at)}.querySelector('span span, span') ?? ${cell(at)}; return [getComputedStyle(words).textDecorationLine, getComputedStyle(words).color].join(' '); })()`);
    await closePanel(page);
    await clickOn(page, node('0'));
    assert.ok(await page.waitFor(`window === top && ${strike}?.disabled === true`), 'striking is offered for a whole table');
    await pickLine(page, 'row', '1:0');
    assert.ok(await page.waitFor(`window === top && ${strike}?.disabled === false`));
    await command(page, 'x', { shift: true });
    await saved(source => (source.match(/line-through/g) ?? []).length === 2 && source.includes('color:#cc0000'));
    assert.deepEqual([await struck('0:0'), await struck('1:0'), await struck('1:1'), await struck('2:1')], ['none rgb(0, 0, 0)', 'line-through rgb(0, 0, 0)', 'line-through rgb(204, 0, 0)', 'none rgb(0, 0, 0)']);
    assert.equal(await page.evaluate(`${strike}.getAttribute('aria-pressed')`), 'true');
    await command(page, 'x', { shift: true });
    await saved(source => !source.includes('line-through') && source.includes('color:#cc0000'));
    await clean(page);
  });

  it('types on beside a picture in a cell after a click on it, and Backspace there takes the picture', async t => {
    const { page, saved, read } = await deck(t, { start: '' }, { setup: ({ upload, slides }) => {
      slides.start = `<table data-cells style="position:absolute;left:200px;top:200px;width:1200px;font-size:32px"><tr><td><img src="${upload([186, 23, 35], { width: 60, height: 60 })}" alt="Logo" style="width:60px;height:60px"> Words</td><td>B1</td></tr></table>`;
    } });
    await closePanel(page);
    const typing = `window === top && !!${editor} && ${cell('0:0')}.contains(document.activeElement)`;
    await page.clickTimes(...await middle(page, cell('0:0')), 2);
    assert.ok(await page.waitFor(typing), 'the cell did not open for typing');
    await page.press('End');
    await page.type(' more');
    await clickOn(page, `${cell('0:0')}.querySelector('img')`);
    assert.ok(await page.waitFor(`${typing} && getSelection().isCollapsed`), 'the click on the picture ended the typing');
    await page.type('X');
    await saved(source => /<img [^>]*alt="Logo"[^>]*> ?X ?Words more<\/td>/.test(source));
    await page.press('Backspace');
    await saved(source => /<img [^>]*alt="Logo"[^>]*> ?Words more<\/td>/.test(source));
    await page.press('Backspace');
    await saved(source => !source.includes('<img') && source.includes('Words more</td>'));
    assert.ok(await page.waitFor(typing), 'the typing ended with the picture');
    await undoTyping(page);
    await saved(source => /<img [^>]*alt="Logo"[^>]*> ?Words more<\/td>/.test(source));
    assert.ok(read('start').includes('<td>B1</td>'));
    await clean(page);
  });

  it('centers the line the caret is in alone, the text staying open, and gives the line back with an undo', async t => {
    const { page, saved, read } = await deck(t, { start: '<p style="position:absolute;left:200px;top:100px;width:900px;font-size:40px">First line<br>Second line<br>Third line</p>' });
    const left = word => page.evaluate(`(() => {
      const words = document.createTreeWalker(${node('0')}, NodeFilter.SHOW_TEXT);
      for (let text; (text = words.nextNode());) if (text.data.includes(${JSON.stringify(word)})) {
        const range = document.createRange();
        range.selectNodeContents(text);
        return Math.round(range.getBoundingClientRect().left);
      }
    })()`);
    const before = [await left('First'), await left('Second'), await left('Third')];
    const source = bare(read('start'));
    await pickWord(page, node('0'), 'Second');
    await page.press('ArrowRight');
    await command(page, 'e', { shift: true });
    await saved('data-lines=" | align:center"');
    const after = [await left('First'), await left('Second'), await left('Third')];
    assert.deepEqual([after[0], after[2]], [before[0], before[2]], 'another line moved');
    assert.ok(after[1] > before[1] + 100, `the line went from ${before[1]} to ${after[1]}`);
    assert.ok(await page.waitFor(`window === top && !!${editor}`), 'the typing ended');
    await leave(page);
    await command(page, 'z');
    await saved(now => bare(now) === source);
    await clean(page);
  });

  it('changes the size and the side of the words in the cell being typed in alone', async t => {
    const { page, saved, read } = await deck(t, { start: '<table data-cells style="position:absolute;left:200px;top:300px;width:1200px;font-size:32px"><tr><td style="font-size:64px">Big</td><td>B1</td></tr><tr><td>A2</td><td>B2</td></tr></table>' });
    await closePanel(page);
    await editCell(page, '0:0');
    assert.ok(await page.waitFor(`window === top && !!${button('Font size: 64')}`), 'the bar does not show the size of the cell');
    await command(page, 'e', { shift: true });
    await saved(source => /<td style="[^"]*text-align:center[^"]*">Big/.test(source));
    await command(page, '.', { shift: true });
    await saved(source => Number(/<td style="[^"]*font-size:(\d+)px[^"]*">Big/.exec(source)?.[1]) > 64);
    assert.match(read('start').replace(/\s*\n\s*/g, ''), /<table data-cells style="[^"]*font-size:32px[^"]*">.*<td>B1<\/td>.*<td>A2<\/td><td>B2<\/td>/);
    await clean(page);
  });

  it('colors a one-color drawing inside a diagram from the bar of its steps', async t => {
    const box = (left, words, drawing = '') => `<div style="position:absolute;left:${left}px;top:0px;width:360px;height:200px;background:#e8eefc;display:flex;flex-direction:column;align-items:center;justify-content:center">${drawing}<p style="font-size:32px;color:#224488">${words}</p></div>`;
    const drawing = '<svg style="width:64px;height:64px" viewBox="0 0 24 24"><path d="M4 4h16v16H4z" fill="#cc5522"/></svg>';
    const { page, saved } = await deck(t, { start: `<div data-group data-diagram="steps" style="position:absolute;left:160px;top:300px;width:1200px;height:200px">${box(0, 'Plan', drawing)}${box(400, 'Ship')}${box(800, 'Launch')}</div>` });
    await closePanel(page);
    await clickOn(page, node('0'));
    await page.clickTimes(...await middle(page, node('0.0.0')), 2);
    assert.ok(await page.waitFor(`window === top && !!${button('Color')}`), 'the bar has no color for the drawing');
    assert.ok(await page.evaluate(`(() => { const add = ${button('Add step')}, color = ${button('Color')}; return !!add && add.getBoundingClientRect().right <= color.getBoundingClientRect().left; })()`), 'the color is not after the steps');
    await clickAtRest(page, button('Color'));
    await clickAtRest(page, `[...document.querySelectorAll('[role="dialog"] button')].find(el => el.getAttribute('aria-label')?.endsWith('#224488'))`);
    await saved(source => /<path [^>]*fill="#224488"/i.test(source) && !source.includes('#cc5522'));
    await clean(page);
  });

  it('adds a slide with its heading and footer where the other slides have theirs, as its preview showed', async t => {
    const slide = (words, top) => `<h2 style="position:absolute;left:96px;top:160px;width:1500px;font-size:56px;color:#224488">${words}</h2><p style="position:absolute;left:96px;top:${top}px;width:1500px;font-size:36px">Body</p><p style="position:absolute;left:96px;top:1000px;width:600px;font-size:24px">Company 2026</p>`;
    const { page, manifest, read } = await deck(t, { start: slide('First', 320), end: slide('Last', 360) });
    await clickOn(page, button('Add slide'));
    const choice = `[...document.querySelectorAll('[role="dialog"] [role="option"]')].find(el => el.textContent.trim().endsWith('Title + body'))`;
    await atRest(page, choice);
    const places = root => `(() => {
      const root = ${root}, frame = root.getBoundingClientRect(), found = {};
      const words = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let text; (text = words.nextNode());) for (const name of ['Heading', 'Company 2026']) if (text.data.trim() === name) {
        const range = document.createRange();
        range.selectNodeContents(text);
        const r = range.getBoundingClientRect();
        found[name] = [(r.left - frame.left) / frame.width, (r.top - frame.top) / frame.height].map(part => Math.round(part * 100));
      }
      return found;
    })()`;
    const shown = await page.evaluate(places(`${choice}.querySelector('[data-open-artifacts-slide]')`));
    await clickOn(page, choice);
    assert.ok(await page.waitFor(`window === top && !document.querySelector('[role="dialog"]') && document.querySelectorAll('[data-open-artifacts-thumbs] [data-slide-index]').length === 3`), 'no slide was added');
    assert.ok(await until(() => manifest().order.length === 3), 'the new slide was not saved');
    const added = manifest().order.find(id => id !== 'start' && id !== 'end');
    assert.ok(await page.waitFor(`window === top && !!document.querySelector('${EDIT}[data-open-artifacts-slide="${added}"]')`));
    const here = await page.evaluate(places(`document.querySelector('${EDIT}')`));
    assert.deepEqual(here, shown);
    assert.deepEqual([here.Heading?.[0], here['Company 2026']?.[0]], [5, 5]);
    assert.match(read(added), /Company 2026/);
    await clean(page);
  });


  it('starts the lines of a right-to-left slide at the right, and those of a text that reads the other way at the left', async t => {
    const at = top => `position:absolute;left:200px;top:${top}px;width:900px;font-size:40px`;
    const { page } = await deck(t, { start: `<section id="start" lang="ar" dir="rtl"><p style="${at(100)}">مرحبا</p><ol style="${at(300)}"><li>بند</li></ol><p dir="ltr" lang="en" style="${at(500)}">Hello</p><p style="${at(700)};text-align:left">يسار</p></section>` });
    const sides = `[...document.querySelectorAll('${EDIT} [data-open-artifacts-path]:is(p, ol)')].map(el => {
      const frame = el.getBoundingClientRect(), words = document.createRange();
      words.selectNodeContents(document.evaluate('.//text()[normalize-space()]', el).iterateNext());
      const r = words.getBoundingClientRect();
      return r.left - frame.left > frame.right - r.right ? 'right' : 'left';
    })`;
    assert.deepEqual(await page.evaluate(sides), ['right', 'right', 'left', 'left']);
    await pickWord(page, node('0'), 'مرحبا');
    const typed = `(() => { const frame = ${editor}.getBoundingClientRect(), r = getSelection().getRangeAt(0).getBoundingClientRect(); return r.left - frame.left > frame.right - r.right; })()`;
    assert.ok(await page.evaluate(typed), 'the words moved to the left while they are typed in');
    await leave(page);
    await clean(page);
  });


  it('tells an embedded page its scene on the slide and in the thumbnail, and each step of a show', async t => {
    const embed = `<x-embed data-scene="2" aria-label="Scenes" style="position:absolute;left:0;top:0;width:1920px;height:1080px"><script>window.heard = []; addEventListener('message', e => { heard.push(JSON.stringify(e.data)); document.body.style.background = ['#ff0000', '#00ff00', '#0000ff'][e.data.scene] ?? '#888888'; });</script></x-embed>`;
    const { page } = await deck(t, { start: `${embed}<p class="fragment" style="position:absolute;left:100px;top:100px;width:600px">One</p><p class="fragment" style="position:absolute;left:100px;top:300px;width:600px">Two</p>` },
      { index: { format: { v: 1, shared: ['project/deck.css'] } }, setup: ({ project }) => fs.writeFileSync(path.join(project, 'deck.css'), 'p { font-size: 40px; color: white }') });
    const heard = states => `window.heard?.join() === ${JSON.stringify(states.map(step => JSON.stringify({ step, scene: 2 })).join())}`;
    assert.ok(await page.waitFor(heard([2])), 'the page on the slide was not told');
    const thumb = `(() => {
      const picture = document.querySelector('[data-open-artifacts-mode="thumb"][data-open-artifacts-slide="start"] img');
      if (!picture?.naturalWidth) return '';
      const drawing = document.createElement('canvas').getContext('2d');
      drawing.drawImage(picture, 0, 0);
      return drawing.getImageData(5, 5, 1, 1).data.join();
    })()`;
    assert.ok(await page.waitFor(`window === top && !!${thumb}`), 'the thumbnail has no picture of the page');
    assert.equal(await page.evaluate(thumb), '0,0,255,255');
    await present(page);
    assert.ok(await page.waitFor(heard([0])), 'the page in the show was not told');
    await page.press('ArrowRight');
    assert.ok(await page.waitFor(heard([0, 1])), 'the first step was not told');
    await page.press('ArrowRight');
    assert.ok(await page.waitFor(heard([0, 1, 2])), 'the second step was not told');
    await clean(page);
  });


  it('exports the weights of an uploaded font to PowerPoint under names of their own with its license, or basic fonts spaced as wide', async t => {
    const at = top => `position:absolute;left:100px;top:${top}px;width:1500px;`;
    const { page } = await deck(t, { start: `<section id="start" style="font-family:'Space Grotesk',Arial,sans-serif"><h1 style="${at(80)}font-weight:500;font-size:72px">Medium heading words</h1><p style="${at(300)}font-size:36px">Regular words and <b>bold ones</b></p></section>` }, {
      setup: ({ project }) => {
        const files = [400, 500, 700].map(weight => {
          const src = `project/ds/fonts/grotesk-${weight}.woff2`;
          fs.mkdirSync(path.join(project, 'ds/fonts'), { recursive: true });
          fs.copyFileSync(new URL(`../packages/motion-core/fonts/SpaceGrotesk-${weight}.woff2`, import.meta.url), path.join(project, '..', src));
          return { src, weight };
        });
        return { faces: { 'space-grotesk': { family: 'Space Grotesk', src: files[0].src, files } } };
      },
    });
    const runs = xml => [...xml.matchAll(/<a:r>.*?<\/a:r>/gs)].map(([run]) => [run.match(/<a:t>([^<]*)/)[1], run.match(/<a:latin typeface="([^"]*)"/)[1], Number(run.match(/ spc="([^"]*)"/)?.[1] ?? 0)]);
    const own = await powerPoint(page, 'PowerPoint, current fonts');
    assert.deepEqual(runs(own('ppt/slides/slide1.xml')), [['Medium heading words', 'Space Grotesk Medium', 0], ['Regular words and ', 'Space Grotesk', 0], ['bold ones', 'Space Grotesk', 0]]);
    assert.deepEqual([...own('ppt/presentation.xml').matchAll(/<p:font typeface="([^"]*)"/g)].map(([, name]) => name), ['Space Grotesk', 'Space Grotesk Medium']);
    assert.match(own('docProps/core.xml'), /Space Grotesk Project Authors.*SIL Open Font License/s);
    const basic = await powerPoint(page, 'PowerPoint, basic fonts');
    const words = runs(basic('ppt/slides/slide1.xml'));
    assert.deepEqual(words.map(([, font]) => font), ['Arial', 'Arial', 'Arial']);
    // Arial is narrower than this font, so its letters stand further apart.
    assert.ok(words[0][2] > 50 && words[1][2] > 0, JSON.stringify(words));
    assert.doesNotMatch(basic('docProps/core.xml'), /Space Grotesk/);
    await clean(page);
  });

  it('exports a gradient, tab stops, a list with a gap, the numbers of a cell and a link without its line to editable PowerPoint', async t => {
    const at = (left, top, width, height) => `position:absolute;left:${left}px;top:${top}px;width:${width}px;${height ? `height:${height}px;` : ''}`;
    const { page } = await deck(t, { start: `<x-shape kind="diamond" style="${at(100, 100, 300, 200)}background:linear-gradient(90deg, #ff0000, #0000ff)"></x-shape>` +
      `<p data-tabs="300 r600" style="${at(100, 360, 800)}font-size:32px">One&#9;two&#9;three</p>` +
      `<p style="${at(1000, 360, 800)}font-size:32px">See <a href="https://example.com/a" style="text-decoration:none">the link</a></p>` +
      `<ul style="${at(100, 460, 500)}font-size:32px;display:flex;flex-direction:column;gap:24px"><li>Near</li><li>Far</li></ul>` +
      `<table data-cells style="${at(700, 460, 600)}font-size:32px"><tr><td style="text-indent:32px hanging each-line;list-style-type:decimal">a<br>b<br><br>c</td><td>x</td></tr></table>` });
    const xml = (await powerPoint(page, 'PowerPoint, basic fonts'))('ppt/slides/slide1.xml');
    assert.match(xml, /prst="diamond".*?<a:gradFill[^>]*>.*?FF0000.*?0000FF.*?<a:lin ang="0"/s);
    assert.deepEqual(xml.match(/<a:tab [^>]*>/g), ['<a:tab pos="1905000" algn="l"/>', '<a:tab pos="3810000" algn="r"/>']);
    const paragraph = word => xml.match(new RegExp(`<a:p>(?:(?!</a:p>).)*<a:t>${word}</a:t>.*?</a:p>`, 's'))?.[0] ?? '';
    assert.match(paragraph('the link'), /u="none"/);
    assert.doesNotMatch(paragraph('Near'), /spcBef/);
    assert.match(paragraph('Far'), /<a:spcBef><a:spcPts val="1200"/);
    assert.match(paragraph('b'), /<a:buAutoNum type="arabicPeriod"/);
    assert.match(paragraph('c'), /<a:buAutoNum type="arabicPeriod" startAt="3"/);
    await clean(page);
  });


  it('takes the line off a link with the underline key, and puts it back', async t => {
    const { page, read, saved } = await deck(t, { start: '<p style="position:absolute;left:200px;top:200px;width:1200px;font-size:60px">Read <a href="https://example.com/a">reports</a> today</p>' });
    await closePanel(page);
    await pickWord(page, node('0'), 'reports');
    const pressed = `${button('Underline')}?.getAttribute('aria-pressed')`;
    const line = `getComputedStyle(${node('0')}.querySelector('a')).textDecorationLine`;
    assert.ok(await page.waitFor(`window === top && ${pressed} === 'true'`), 'the button does not show the line of the link');
    await command(page, 'u');
    assert.ok(await page.waitFor(`window === top && ${line} === 'none' && ${pressed} === 'false'`), 'the line stayed');
    await page.press('Escape'); // closes the details of the link
    await leave(page);
    await saved(source => /<a href="https:\/\/example\.com\/a" style="text-decoration: ?none;?">reports<\/a>/.test(source));
    await pickWord(page, node('0'), 'reports');
    await command(page, 'u');
    assert.ok(await page.waitFor(`window === top && ${line} === 'underline'`), 'the line did not come back');
    await page.press('Escape'); // closes the details of the link
    await leave(page);
    await saved(source => !/none/.test(source));
    assert.equal(bare(read()), '<section id="start"><p>Read <a href="https://example.com/a">reports</a> today</p></section>');
    await clean(page);
  });

  it('keeps the tags it does not know once each, in their places, through two changes of the text before them', async t => {
    const { page, read, saved } = await deck(t, { start: '<p style="position:absolute;left:200px;top:200px;width:1200px;font-size:60px">Words</p><my-card data-x="1"></my-card><script>1</script>' });
    assert.ok(await page.waitFor(`window === top && document.body.innerText.includes('Part of this slide can\u2019t be shown, but it\u2019s still saved.')`), 'nothing tells of the unknown tag');
    for (const [typed, now] of [[' one', 'Words one'], [' two', 'Words one two']]) {
      await page.clickTimes(...await middle(page, node('0')), 2);
      assert.ok(await page.waitFor(`window === top && ${editor}`), 'the text did not open');
      await command(page, 'a', { commands: ['selectAll'] });
      await page.press('ArrowRight');
      await page.type(typed);
      await leave(page);
      await saved(now);
    }
    assert.equal(bare(read()), '<section id="start"><p>Words one two</p><my-card data-x="1"></my-card><script>1</script></section>');
    await clean(page);
  });

  it('opens the link of a drawing with a click while presenting, the uploaded picture inside it drawn', async t => {
    const { page } = await deck(t, { start: '' }, {
      beforeLoad: `if (window === window.top) window.open = url => { window.opened = String(url); return null; };`,
      setup: ({ upload, slides }) => {
        slides.start = `<svg data-href="https://example.com/more" viewBox="0 0 200 100" style="position:absolute;left:400px;top:300px;width:800px;height:400px"><rect width="200" height="100" fill="#224488"/><image href="${upload([200, 40, 40], { width: 60, height: 60 })}" x="20" y="20" width="60" height="60"/></svg>`;
      },
    });
    await present(page);
    const drawing = `document.querySelector('[data-open-artifacts-mode="present"] svg:has(image)')`;
    const picture = `${drawing}.querySelector('image').getAttribute('href')`;
    assert.ok(await page.waitFor(`window === top && !!${drawing}`), 'the drawing is not in the show');
    assert.equal(await page.evaluate(`new Promise(done => { const probe = new Image(); probe.onload = () => done(probe.naturalWidth); probe.onerror = () => done(0); probe.src = ${picture}; })`), 60);
    await page.click(...await middle(page, drawing));
    assert.ok(await page.waitFor(`window.opened === 'https://example.com/more'`), 'the link did not open');
    await clean(page);
  });

  it('refuses a paste of more words than a text can hold, the slide as it was', async t => {
    const { page, read, root } = await deck(t, { start: '<p style="position:absolute;left:200px;top:200px;width:900px;font-size:60px">Words</p>' });
    const before = read();
    const files = () => fs.readdirSync(path.join(root, 'project/slides')).join();
    const slides = files();
    await page.evaluate(`document.querySelector('${EDIT}').closest('[tabindex]')?.focus()`);
    await paste(page, { 'text/plain': 'word '.repeat(60000).trim() });
    assert.ok(await page.waitFor(`window === top && ${toasts}.includes('too large to paste')`), 'nothing was said: ' + await page.evaluate(toasts));
    assert.equal(read(), before);
    assert.equal(files(), slides);
    await clean(page);
  });

  const notes = `document.querySelector('[data-speaker-notes]')`;
  const openNotes = async page => {
    await clickOn(page, button('View'));
    assert.ok(await page.waitFor(menuItem('Speaker notes')));
    await clickOn(page, menuItem('Speaker notes'));
    await page.press('Escape');
    assert.ok(await page.waitFor(`window === top && ${notes} && !document.querySelector('[role="menu"]')`), 'the notes did not open');
  };
  /** The middle of `words` where they are drawn in `element`. */
  const middleOf = (page, element, words) => page.evaluate(`(() => {
    const texts = document.createTreeWalker(${element}, NodeFilter.SHOW_TEXT);
    for (let text; (text = texts.nextNode());) {
      const at = text.data.indexOf(${JSON.stringify(words)});
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(text, at);
      range.setEnd(text, at + ${words.length});
      const box = range.getBoundingClientRect();
      return [box.x + box.width / 2, box.y + box.height / 2];
    }
  })()`);

  it('opens the notes under a slide of the grid at the letter that is clicked', async t => {
    const { page, read, saved } = await deck(t, { start: '<h1>Head</h1><aside>Opening</aside>', next: '<h1>Two</h1><aside>\n\n\n    Top\n\n    TARGET word\n\n    end</aside>' });
    await clickOn(page, button('View'));
    assert.ok(await page.waitFor(menuItem('Grid')));
    await clickOn(page, menuItem('Grid'));
    const tile = `document.querySelector('[data-tile-notes="next"]')`;
    assert.ok(await page.waitFor(`window === top && ${tile} && !document.querySelector('[role="menu"]')`), 'the grid shows no notes');
    await atRest(page, tile);
    await page.click(...await middleOf(page, tile, 'TARGET'));
    assert.ok(await page.waitFor(`window === top && document.activeElement?.isContentEditable && ${tile}.contains(document.activeElement)`), 'the click did not open the notes');
    await page.type('|');
    await saved(source => /TAR\|GET word/.test(source), 'next');
    await page.press('Escape');
    assert.ok(await page.waitFor(`window === top && !${tile}.querySelector('[contenteditable]')`), 'the notes stayed open');
    assert.ok(read('start').includes('Opening'));
    await clean(page);
  });

  it('tells the agent which words are picked in the notes', async t => {
    const { page, root } = await deck(t, { start: '<h1>Head</h1><aside>Alpha beta gamma, then beta again</aside>' });
    const waiting = await run.start(['wait', root, '--timeout', '60'], { firstLine: false });
    t.after(() => waiting.child?.kill('SIGTERM'));
    const field = `document.querySelector('input[aria-label^="Ask "]')`;
    assert.ok(await page.waitFor(field, 15000), 'no Ask field while the agent waits');
    await openNotes(page);
    await page.clickTimes(...await middleOf(page, notes, 'beta'), 2);
    assert.ok(await page.waitFor(`window === top && getSelection().toString().trim() === 'beta'`), 'the word was not picked');
    await clickAtRest(page, field);
    assert.ok(await page.waitFor(`window === top && document.activeElement === ${field}`), 'the field has no focus');
    await page.type('Say this shorter');
    await page.press('Enter');
    assert.equal((await waiting.exited).code, 0, waiting.stdout());
    assert.match(waiting.stdout(), /^Say this shorter$/m);
    assert.match(waiting.stdout(), /"inNotes":true,"words":"beta","wordsAt":6/);
    await clean(page);
  });

  it('pastes a page into the notes as their own marks and lists, its plain text with Shift, and lines into a list as items', async t => {
    const { page, read, saved } = await deck(t, { start: '<h1>Head</h1>' });
    await openNotes(page);
    await page.evaluate(`${notes}.focus()`);
    const page1 = { 'text/html': '<h2>Plan</h2><p>Ship <b>early</b></p><ul><li>One<ul><li>Inner</li></ul></li></ul>', 'text/plain': 'Plan\nShip early\nOne\nInner' };
    const lines = () => (read().match(/<aside>([\s\S]*)<\/aside>/)?.[1] ?? '').split('\n').map(line => line.replace(/^ {4}/, '')).filter(line => line.trim());
    await paste(page, page1);
    await saved(() => lines().length === 4);
    assert.deepEqual(lines(), ['**Plan**', 'Ship **early**', '- One', '  - Inner']);
    await command(page, 'z');
    await saved(source => !source.includes('<aside>'));
    await command(page, 'v', { shift: true });
    await paste(page, page1);
    await saved(() => lines().length === 4);
    assert.deepEqual(lines(), ['Plan', 'Ship early', 'One', 'Inner']);
    await command(page, 'a', { commands: ['selectAll'] });
    await page.type('- first ');
    await paste(page, { 'text/plain': 'point\nsecond\nthird' });
    await saved(() => lines().length === 3);
    assert.deepEqual(lines(), ['- first point', '- second', '- third']);
    await clean(page);
  });

  it('takes composed text as the first words of empty notes', async t => {
    const { page, saved } = await deck(t, { start: '<h1>Head</h1>' });
    await openNotes(page);
    await page.evaluate(`${notes}.focus()`);
    await page.typeIme('\u4f60\u597d');
    await page.typeIme('\u4e16\u754c');
    assert.equal(await page.evaluate(`${notes}.textContent`), '\u4f60\u597d\u4e16\u754c');
    await saved(source => /<aside>\s*\u4f60\u597d\u4e16\u754c\s*<\/aside>/.test(source));
    await clean(page);
  });

  const table = (rows, style = '') => `<table style="position:absolute;left:200px;top:150px;width:800px;font-size:32px;${style}">${rows}</table>`;

  it('adds a row from the button under the words being typed in, and typing goes on in the same cell', async t => {
    const { page, read, saved } = await deck(t, { start: table('<tr><td>A1</td><td>B1</td></tr><tr><td>A2</td><td>B2</td></tr>') });
    await editCell(page, '1:0');
    await page.press('ArrowRight');
    for (const word of ['one', 'two', 'three', 'four']) {
      await page.press('Enter', { shift: true });
      await page.type(word);
    }
    const add = button('Add a row');
    assert.ok(await page.waitFor(`window === top && ${add} && ${add}.getBoundingClientRect().top >= ${editor}.getBoundingClientRect().bottom`), 'the button is over the words');
    await clickAtRest(page, add);
    assert.ok(await page.waitFor(`window === top && !!${cell('2:0')} && document.activeElement?.dataset.openArtifactsCell === '1:0' && document.activeElement.isContentEditable`), 'the caret left the cell');
    await page.type('!');
    await leave(page);
    await saved(source => source.includes('four!'));
    assert.equal(read().match(/<tr/g).length, 3);
    await clean(page);
  });

  it('puts a table inserted while an empty text is open in its place', async t => {
    const { page, read, saved } = await deck(t, { start: '<h1 style="position:absolute;left:100px;top:60px;width:600px;font-size:60px">Head</h1>' });
    await clickOn(page, button('Text'));
    await page.click(...await page.evaluate(`(() => { const r = document.querySelector('${EDIT}').getBoundingClientRect(); return [r.x + r.width * 0.4, r.y + r.height * 0.5]; })()`));
    assert.ok(await page.waitFor(`window === top && ${editor}`), 'no text to type in');
    await clickOn(page, button('Table'));
    const size = `document.querySelector('[role="grid"][aria-label="Table size"] [aria-label="2 × 2"]')`;
    await clickAtRest(page, size);
    assert.ok(await page.waitFor(`window === top && document.activeElement?.dataset.openArtifactsCell === '0:0' && document.activeElement.isContentEditable`), 'the first cell is not being written in');
    await page.type('First');
    await leave(page);
    await saved('First');
    assert.equal(bare(read()).replace(/<table.*<\/table>/, '#'), '<section id="start"><h1>Head</h1>#</section>');
    await clean(page);
  });

  it('moves rows joined by a merged cell only together', async t => {
    const { page, read, saved } = await deck(t, { start: '<table data-cells style="position:absolute;left:200px;top:150px;width:800px;font-size:32px"><tr><td>A1</td><td>B1</td></tr><tr><td rowspan="2">A2</td><td>B2</td></tr><tr><td>B3</td></tr><tr><td>A4</td><td>B4</td></tr></table>' });
    const words = source => source.match(/\b[AB]\d\b/g).join(' ');
    /** Drags the handle of the row of `from` to the top of the table. */
    const drag = async from => {
      await page.hover(...await middle(page, cell(from)));
      assert.ok(await page.waitFor(`window === top && ${tableLine('row')}`), 'no handle');
      const [x, y] = await middle(page, tableLine('row'));
      await page.dragMouse([x, y], [x, await page.evaluate(`${node('0')}.getBoundingClientRect().top + 3`)]);
    };
    const first = `window === top && ${cell('0:0')}.textContent.trim()`;
    const grayed = async (at, label) => {
      await editCell(page, at);
      await page.rightClick(...await middle(page, cell(at)));
      await clickAtRest(page, menuItem('Move'));
      await atRest(page, menuItem(label));
      const off = await page.evaluate(`${menuItem(label)}.matches('[aria-disabled="true"], [data-disabled]')`);
      for (const open of [1, 0]) {
        await page.press('Escape');
        assert.ok(await page.waitFor(`window === top && document.querySelectorAll('[role="menu"]').length <= ${open}`), 'Escape left the menu open');
      }
      await leave(page);
      return off;
    };
    const before = words(read());
    await select(page, '0');
    await drag('2:0');
    assert.equal(await page.evaluate(first), 'A1', 'one of the joined rows moved alone');
    assert.deepEqual([await grayed('1:1', 'Row up'), await grayed('0:0', 'Row down'), await grayed('3:0', 'Row up')], [true, true, true]);
    assert.equal(words(read()), before);
    await select(page, '0');
    await pickLine(page, 'row', '1:1');
    await pickLine(page, 'row', '2:0');
    await drag('2:0');
    assert.ok(await page.waitFor(`${first} === 'A2'`), 'the joined rows did not move');
    await saved(source => words(source) === 'A2 B2 B3 A1 B1 A4 B4');
    assert.match(read(), /<td[^>]*rowspan="2"/);
    await clean(page);
  });

  it('says when copies of the picked columns do not fit in the table, and leaves it alone', async t => {
    const cells = Array.from({ length: 63 }, (_, i) => `<td>${i}</td>`).join('');
    const { page, read } = await deck(t, { start: `<table style="position:absolute;left:0;top:100px;width:1920px;font-size:8px"><tr>${cells}</tr></table>` });
    const before = read();
    await select(page, '0');
    await pickLine(page, 'column', '0:3');
    await pickLine(page, 'column', '0:4');
    await command(page, 'd');
    assert.ok(await page.waitFor(`window === top && ${toasts}.includes('That many copies won\u2019t fit')`), await page.evaluate(toasts));
    assert.equal(await page.evaluate(`document.querySelectorAll('${EDIT} td').length`), 63);
    await pickLine(page, 'column', '0:4');
    await command(page, 'd');
    assert.ok(await page.waitFor(`window === top && document.querySelectorAll('${EDIT} td').length === 64`), 'one copy did not fit');
    await command(page, 'z');
    assert.ok(await until(() => read() === before), read());
    await clean(page);
  });

  it('sets the width of a column of a table just inserted from the panel', async t => {
    const { page, saved } = await deck(t, { start: '<h1 style="position:absolute;left:100px;top:60px;width:600px;font-size:60px">Head</h1>' });
    await clickOn(page, button('Table'));
    await clickAtRest(page, `document.querySelector('[role="grid"][aria-label="Table size"] [aria-label="3 × 3"]')`);
    assert.ok(await page.waitFor(`window === top && document.activeElement?.dataset.openArtifactsCell === '0:0'`), 'the first cell is not being written in');
    await page.type('First');
    await page.press('Escape');
    await openPanel(page);
    await setField(page, 'Column 2 width', '50');
    await saved(source => /<col style="width:50%">/.test(source));
    const widths = await page.evaluate(`['0:0', '0:1', '0:2'].map(at => document.querySelector('${EDIT} [data-open-artifacts-cell="' + at + '"]').offsetWidth)`);
    assert.ok(widths[1] > widths[0] * 1.4 && Math.abs(widths[0] - widths[2]) <= 1, widths.join());
    await clean(page);
  });

  it('shrinks text to its box, but not in columns or set upright, until that is taken away', async t => {
    const words = 'Many words that do not fit here at all. '.repeat(9);
    const { page, manifest, root } = await deck(t, { start: ['column-count:2', 'writing-mode:vertical-rl', ''].map((css, i) => `<p style="position:absolute;left:${50 + i * 620}px;top:100px;width:600px;height:200px;font-size:40px;${css}">${words}</p>`).join('') });
    const size = at => page.evaluate(`parseFloat(getComputedStyle(${node(at)}).fontSize)`);
    assert.deepEqual([await size('0'), await size('1')], [40, 40]);
    assert.ok(await size('2') < 30, String(await size('2')));
    const file = path.join(root, 'project/slides/start.html');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('column-count:2', ''));
    assert.ok(await page.waitFor(`window === top && parseFloat(getComputedStyle(${node('0')}).fontSize) < 30`), 'the words stayed large in one column');
    assert.equal(manifest().order.length, 1);
    await clean(page);
  });

  it('says when copies of the picked rows do not fit in the table, and leaves it alone', async t => {
    const rows = Array.from({ length: 99 }, (_, i) => `<tr><td>r${i}</td><td>x</td></tr>`).join('');
    const { page, read } = await deck(t, { start: `<table style="position:absolute;left:300px;top:100px;width:800px;font-size:24px">${rows}</table>` });
    const before = read();
    const count = `document.querySelectorAll('${EDIT} tr').length`;
    await clickOn(page, cell('3:0'));
    assert.ok(await page.waitFor(`${selectedCount} === 1`), 'the table is not selected');
    await pickLine(page, 'row', '3:0');
    await pickLine(page, 'row', '4:0');
    await command(page, 'd');
    assert.ok(await page.waitFor(`window === top && ${toasts}.includes('That many copies won\u2019t fit')`), await page.evaluate(toasts));
    assert.equal(await page.evaluate(count), 99);
    await pickLine(page, 'row', '4:0');
    await command(page, 'd');
    assert.ok(await page.waitFor(`window === top && ${count} === 100`), 'one copy did not fit');
    await command(page, 'z');
    assert.ok(await until(() => read() === before), 'one undo did not take the copy away');
    await clean(page);
  });

  it('parts the replacement row of the find bar with a line lighter than its words', async t => {
    const { page } = await deck(t, { start: '<h1>Head</h1>' });
    await command(page, 'f');
    const row = `document.querySelector('select[aria-label="Search in"]')?.closest('.border-t')`;
    assert.ok(await page.waitFor(`window === top && !!${row}`), 'the find bar did not open');
    const [line, words] = await page.evaluate(`(() => { const s = getComputedStyle(${row}); return [s.borderTopColor, s.color]; })()`);
    assert.notEqual(line, words);
    await clean(page);
  });
});
