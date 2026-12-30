// Charts and exports of the installed Slides editor: making and editing a chart, equations, and what the PDF, PowerPoint and web page files hold.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import { crashes, findChrome, launch } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { filesIn, nextDownload, noDownload, zipNames } from './lib/downloads.mjs';
import { pickExport } from './lib/export-panel.mjs';
import { png } from './lib/http.mjs';
import { browserOff, install, removeTmp, skipFor, tmpDir, typePath } from './lib/target.mjs';

const EDIT = '[data-open-artifacts-mode="edit"]';
const node = at => `document.querySelector('${EDIT} [data-open-artifacts-path="${at}"]')`;
const button = name => `[...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent).trim() === ${JSON.stringify(name)})`;
const menuItem = label => `[...document.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]')].find(el => el.textContent.trim().startsWith(${JSON.stringify(label)}))`;
const toasts = `[...document.querySelectorAll('[data-toast]')].map(el => el.textContent).join('|')`;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Where an element of a fixture stands. */
const at = (left, top, width, more = '') => `position:absolute;left:${left}px;top:${top}px;width:${width}px;${more}`;
const box = (left, top, width, height, more = '') => `${at(left, top, width)}height:${height}px;${more}`;
const math = source => `<span data-words="math">${source}</span>`;
const SALES = '<table><caption>Sales</caption><tr><th></th><th>North</th><th>South</th></tr><tr><td>Q1</td><td>12</td><td>8</td></tr><tr><td>Q2</td><td>15</td><td>11</td></tr></table>';
const salesChart = (attributes, style = '') => `<x-chart ${attributes} style="position:absolute;left:200px;top:120px;width:1120px;height:630px;${style}">${SALES}</x-chart>`;
const cell = name => `document.querySelector('[data-cell="${name}"]')`;
const checkedKind = `document.querySelector('[role="radiogroup"][aria-label="Chart type"] [aria-checked="true"]')`;
const status = words => `[...document.querySelectorAll('[role="status"], [role="alert"], [aria-live]')].some(el => el.textContent.includes(${JSON.stringify(words)}))`;

/** What a PDF of ours says, a list for each page: `[tag, words]` in reading order, with `['Figure', its description]` last. */
function readPdf(bytes) {
  const source = bytes.toString('latin1');
  const objects = new Map([...source.matchAll(/(?:^|\n)(\d+) 0 obj\s([\s\S]*?)\nendobj/g)].map(([, id, body]) => [id, body]));
  const stream = id => {
    const body = objects.get(id);
    const data = Buffer.from(body.slice(body.indexOf('stream\n') + 7, body.lastIndexOf('endstream')), 'latin1');
    return (/\/FlateDecode/.test(body) ? inflateSync(data) : data).toString('latin1');
  };
  const utf16 = hex => Buffer.from(hex, 'hex').swap16().toString('utf16le').replace(/^\uFEFF/, '');
  const letters = new Map();
  for (const body of objects.values()) {
    const unicode = /\/ToUnicode (\d+) 0 R/.exec(body);
    if (unicode) for (const [, glyph, letter] of stream(unicode[1]).matchAll(/<([\dA-Fa-f]{4})> <([\dA-Fa-f]{4,})>/g)) letters.set(glyph.toLowerCase(), utf16(letter));
  }
  const pages = /\/Kids \[([^\]]*)\]/.exec([...objects.values()].find(body => body.includes('/Type /Pages')))[1].match(/\d+(?= 0 R)/g);
  return pages.map(page => {
    const words = [...stream(/\/Contents (\d+)/.exec(objects.get(page))[1]).matchAll(/\/(\w+) <<\/MCID \d+>> BDC([\s\S]*?)EMC/g)].map(([, tag, drawn]) => [
      tag, [...drawn.matchAll(/<([\dA-Fa-f]+)> Tj/g)].map(([, hex]) => hex.match(/.{4}/g).map(glyph => letters.get(glyph.toLowerCase()) ?? '?').join('')).join(' ').trim(),
    ]);
    const figures = [...objects.values()].filter(body => body.includes('/S /Figure') && body.includes(`/Pg ${page} 0 R`));
    return [...words.filter(([tag]) => tag !== 'Figure'), ...figures.map(body => ['Figure', utf16(/\/Alt <([\dA-Fa-f]+)>/.exec(body)?.[1] ?? '')])];
  });
}

/** The XML of one part of a .pptx. */
const part = (file, name) => execFileSync('unzip', ['-p', file, name], { encoding: 'utf8', maxBuffer: 1 << 28 });
/** The shapes, pictures and frames of a slide in a .pptx, by the words or name each holds. */
const shapes = xml => xml.match(/<p:(sp|pic|graphicFrame|cxnSp)>[\s\S]*?<\/p:\1>/g) ?? [];
const shapeWith = (xml, words) => shapes(xml).find(shape => [...shape.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map(([, text]) => text).join('').includes(words));

describe('slides charts and exports', { skip: skipFor('slides') || browserOff || !findChrome() }, () => {
  let browser, run, mac, downloads;
  before(async () => {
    const home = tmpDir('slides-exports-home');
    downloads = path.join(home, 'Downloads');
    fs.mkdirSync(downloads);
    run = cli(install(typePath('slides')).dir, { HOME: home, OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('slides-exports-state') });
    browser = await launch();
    await browser.downloadsTo(downloads);
  });
  after(async () => {
    await browser?.close();
    removeTmp();
  });

  /** A deck of `slides` (the body of each) in a tab of its own; `t` closes it. */
  async function deck(t, slides, { setup, query = '', lang = 'en' } = {}) {
    const root = tmpDir('slides-exports');
    const project = path.join(root, 'project');
    fs.mkdirSync(path.join(project, 'slides'), { recursive: true });
    fs.mkdirSync(path.join(root, '_blobs'));
    const upload = (bytes, type = 'png') => {
      const id = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
      fs.writeFileSync(path.join(root, '_blobs', `${id}.${type}`), bytes);
      return '/_blob/' + id;
    };
    const more = setup?.({ root, project, upload, slides }) ?? {};
    const order = Object.keys(slides);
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
      const tab = await browser.load(new URL(`index.html?lang=${lang}${query}#slide-~${slide}`, url).href, { ready: `!!document.querySelector('${EDIT}[data-open-artifacts-slide="${slide}"]')` });
      tabs.push(tab);
      mac ??= await tab.evaluate("navigator.platform.includes('Mac')");
      return tab;
    };
    const read = id => fs.readFileSync(file(id), 'utf8');
    /** Waits until slide `id` on disk is as `wanted` says, a pattern or a test. */
    const saved = async (id, wanted, ms = 6000) => {
      const right = () => (typeof wanted === 'function' ? wanted(read(id)) : wanted.test(read(id)));
      for (const end = Date.now() + ms; Date.now() < end && !right(); ) await pause(50);
      assert.ok(right(), `${wanted} is not in ${read(id)}`);
    };
    return { page: await open(), open, read, saved, root };
  }

  const middle = (page, element) => page.evaluate(`(() => { const r = (${element}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  /** Clicks an element once it stands still: menus and tool strips slide into place. */
  const clickOn = async (page, element, options) => {
    let [was, is] = [null, await middle(page, element)];
    for (let left = 20; left > 0 && String(was) !== String(is); left -= 1) {
      await pause(50);
      [was, is] = [is, await middle(page, element)];
    }
    await page.click(...is, options);
  };
  const command = (page, key, options = {}) => page.press(key, { meta: mac, ctrl: !mac, ...options });
  const paste = (page, text) => page.evaluate(`{
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', ${JSON.stringify(text)});
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }`);
  const selectChart = async page => {
    await clickOn(page, node('0'));
    assert.ok(await page.waitFor(cell('0-0')), 'no data table in the panel');
  };

  /** Chooses `what` from the Download menu, answers the dialog it may open, and waits for the file. */
  async function download(page, what, { dialog, ms = 60000 } = {}) {
    const seen = filesIn(downloads);
    await clickOn(page, button('Download'));
    assert.ok(await page.waitFor(menuItem(what)), `no ${what} in the menu`);
    await clickOn(page, menuItem(what));
    if (/^(PDF|Web page)/.test(what)) {
      assert.ok(await page.waitFor(`document.querySelector('[role="dialog"]')`), 'no dialog opened');
      await dialog?.(page);
      await clickOn(page, `[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === 'Download')`);
    }
    const file = await nextDownload(downloads, seen, ms);
    assert.ok(file, `${what} was not downloaded`);
    return file;
  }

  it('changes the type of a chart with the arrow keys, round from the last to the first, one undo for each', async t => {
    const { page, saved } = await deck(t, { sales: salesChart('kind="column"') });
    await selectChart(page);
    const kind = name => page.waitFor(`${checkedKind}?.getAttribute('aria-label') === '${name}'`, 3000);
    const undo = () => command(page, 'z');
    await page.evaluate(`${checkedKind}.focus()`);
    await page.press('ArrowRight');
    assert.ok(await kind('Stacked bar chart'));
    assert.equal(await page.evaluate(`document.activeElement === ${checkedKind}`), true, 'the focus stayed behind');
    await saved('sales', /kind="column" stack="stacked"/);
    await undo();
    assert.ok(await kind('Bar chart'));
    await page.evaluate(`${checkedKind}.focus()`);
    await page.press('ArrowLeft');
    assert.ok(await kind('Bubble chart'), 'the first type does not lead back to the last');
    await page.press('ArrowRight');
    assert.ok(await kind('Bar chart'), 'the last type does not lead on to the first');
    await undo();
    assert.ok(await kind('Bubble chart'));
    await undo();
    assert.ok(await kind('Bar chart'));
    await saved('sales', /kind="column" style/);
    assert.deepEqual(page.problems, []);
  });

  it('types, pastes and turns the data of a chart in its table', async t => {
    const { page, read, saved } = await deck(t, { sales: salesChart('kind="column"') });
    await selectChart(page);
    const values = html => [...html.matchAll(/<tr>(.*?)<\/tr>/g)].map(([, row]) => [...row.matchAll(/<t[hd][^>]*>([^<]*)</g)].map(([, text]) => text).join(' ').trim());
    const rows = (...wanted) => saved('sales', html => values(html).join('|') === wanted.join('|'));
    const drawn = `[...${node('0')}.querySelectorAll('[data-chart-point]')].map(el => Math.round(el.getBoundingClientRect().height)).join()`;
    const bars = await page.evaluate(drawn);

    await clickOn(page, cell('1-1'));
    await page.type('20');
    assert.equal(await page.evaluate(drawn), bars, 'the chart moved before Enter');
    await page.press('Enter');
    assert.ok(await page.waitFor(`document.activeElement === ${cell('2-1')}`, 2000), 'Enter does not go to the cell below');
    await rows('North South', 'Q1 20 8', 'Q2 15 11');
    await page.type('99');
    await page.press('Escape');
    assert.equal(await page.evaluate(`${cell('2-1')}.value`), '15');
    assert.ok(await page.waitFor(cell('2-1'), 500), 'Escape closed the table');
    await command(page, 'z');
    await rows('North South', 'Q1 12 8', 'Q2 15 11');

    // Typed and saved at once: written, and the whole cell ready to be typed over.
    await clickOn(page, cell('1-2'));
    await page.type('9');
    await command(page, 's');
    await rows('North South', 'Q1 12 9', 'Q2 15 11');
    assert.deepEqual(await page.evaluate(`(el => [el.dataset.cell, el.value.slice(el.selectionStart, el.selectionEnd)])(document.activeElement)`), ['1-2', '9']);

    await clickOn(page, cell('3-0'));
    await page.type('Q3');
    await page.press('Enter');
    assert.ok(await page.waitFor(cell('4-0'), 2000), 'no empty row for the next name');
    await saved('sales', /<td>Q3<\/td>/);
    await clickOn(page, cell('3-0'));
    await clickOn(page, button('Remove Q3'));
    assert.ok(await page.waitFor(status('Q3 removed'), 2000), 'the removal is not announced');
    await rows('North South', 'Q1 12 9', 'Q2 15 11');

    // A block from a spreadsheet, its money read as numbers.
    await clickOn(page, cell('1-1'));
    await paste(page, 'R$ 1.234\t5\nR$ 2.500\t6');
    await rows('North South', 'Q1 1234 5', 'Q2 2500 6');
    await clickOn(page, button('Switch rows and columns'));
    await rows('Q1 Q2', 'North 1234 2500', 'South 5 6');
    await command(page, 'z');
    await rows('North South', 'Q1 1234 5', 'Q2 2500 6');

    const tooMuch = `[...document.querySelectorAll('[data-toast]')].filter(el => el.textContent.includes('Too much data. Use fewer rows or columns.')).length`;
    const block = Array.from({ length: 200 }, (_, row) => Array.from({ length: 200 }, (_, column) => row + column).join('\t')).join('\n');
    const before = read('sales');
    for (const count of [1, 2]) {
      await clickOn(page, cell('1-1'));
      await paste(page, block);
      assert.ok(await page.waitFor(`${tooMuch} === ${count}`, 3000), `not told ${count} times`);
    }
    assert.equal(read('sales'), before);
    assert.deepEqual(page.problems, []);
  });

  it('puts in a chart with its data open, from pictures of the types or, on a phone, from their names', async t => {
    const { page, open, saved } = await deck(t, { empty: '<h1 style="position:absolute;left:100px;top:60px;width:900px;margin:0">Results</h1>', phone: '<h1 style="position:absolute;left:100px;top:60px;width:900px;margin:0">Phone</h1>' });
    const kinds = `[...document.querySelectorAll('[role="menu"] [role^="menuitem"]')]`;
    const menu = async tab => {
      await clickOn(tab, button('Chart'));
      assert.ok(await tab.waitFor(`${kinds}.length > 9`, 3000), 'the menu holds no chart types');
    };
    await menu(page);
    const across = await page.evaluate(`${kinds}.filter(el => Math.abs(el.getBoundingClientRect().top - ${kinds}[0].getBoundingClientRect().top) < 2).length`);
    assert.equal(across, 5, 'the types do not stand five in a row');
    await clickOn(page, `${kinds}.find(el => (el.getAttribute('aria-label') ?? el.textContent).trim() === 'Line chart')`);
    assert.ok(await page.waitFor(cell('1-1'), 3000), 'the data did not open');
    await saved('empty', /<x-chart kind="line"[^>]*width:1120px;height:630px/);
    await saved('empty', /<x-chart[^>]*font-size:24px/);
    await page.evaluate('document.activeElement.blur()');
    await command(page, 'z');
    await saved('empty', html => !html.includes('<x-chart'));

    const phone = await open('phone');
    await phone.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    assert.ok(await phone.waitFor(button('Chart'), 3000));
    await menu(phone);
    const names = await phone.evaluate(`${kinds}.map(el => el.innerText.trim())`);
    assert.ok(names.includes('Line chart') && names.every(Boolean), `no names on a phone: ${names}`);
    assert.deepEqual([page.problems, phone.problems], [[], []]);
  });

  it('colors, opens, renames and removes a part of a chart on the slide', async t => {
    const { page, saved } = await deck(t, { sales: salesChart('kind="column"'), end: '<section id="end" style="background:#10243e;color:#f7e1cf"><h1>End</h1></section>' });
    await selectChart(page);
    const bar = (series, row) => `${node('0')}.querySelector('[data-chart-series="${series}"][data-chart-point="${row}"]')`;
    const editing = `document.querySelector('[data-open-artifacts-properties] [aria-label="Editing"]')?.textContent`;
    const tool = name => `[...document.querySelectorAll('[role="toolbar"][aria-label="Chart"] button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === '${name}')`;
    // Without the panel, the settings of the part are in the bar over the chart.
    await clickOn(page, button('Properties'));
    assert.ok(await page.waitFor(tool('Edit data'), 3000), 'no tools for the whole chart');
    await clickOn(page, bar(1, 0));
    assert.ok(await page.waitFor(tool('Highlight'), 3000), 'the settings of the series do not show');
    await clickOn(page, tool('Color'));
    const swatch = `document.querySelector('[role="dialog"] button[aria-label="Dark blue, #10243E"]')`;
    assert.ok(await page.waitFor(swatch, 3000), 'the colors of the deck are not offered');
    await clickOn(page, swatch);
    await saved('sales', /<th data-color="#10243e">South/i);
    await page.press('Escape');
    assert.ok(await page.waitFor(`window === top && !document.querySelector('[role="dialog"]')`, 3000), 'the colors stay open');
    await command(page, 'z');
    await saved('sales', html => !/data-color/.test(html));
    assert.ok(await page.evaluate(`!!${tool('Highlight')}`), 'undo let go of the series');

    // Two clicks at once type over the number of a bar or the title; beside them, they open the data.
    const field = `document.querySelector('[aria-label="Chart text or number"]')`;
    const typeOver = async (element, what) => {
      await page.clickTimes(...await middle(page, element), 2);
      assert.ok(await page.waitFor(`document.activeElement === ${field}`, 3000), `${what} does not open`);
    };
    await typeOver(bar(0, 1), 'the bar');
    await page.type('18');
    await page.press('Enter');
    await saved('sales', /<td>Q2<\/td><td>18<\/td>/);
    const clear = await page.evaluate(`(r => [r.right - 90, r.top + 24])(${node('0')}.getBoundingClientRect())`);
    await page.clickTimes(...clear, 2);
    assert.ok(await page.waitFor(`document.activeElement?.closest('table[aria-label="Chart data"]')`, 3000), 'the data does not open');
    await typeOver(`[...${node('0')}.querySelectorAll('text, tspan')].find(el => el.textContent === 'Sales')`, 'the title');
    await command(page, 'a');
    await page.type('Orders');
    await page.press('Tab');
    await saved('sales', /<caption>Orders<\/caption>/);
    assert.ok(await page.waitFor(`window === top && !${field}`, 2000));
    await page.press('ArrowRight');
    await saved('sales', /left:201px/);

    await clickOn(page, bar(1, 0));
    assert.ok(await page.waitFor(`${editing}?.includes('South')`, 3000));
    await page.press('Delete');
    await saved('sales', html => html.includes('North') && !html.includes('South'));
    await command(page, 'z');
    await saved('sales', html => html.includes('South') && html.includes('<caption>Orders</caption>'));
    assert.deepEqual(page.problems, []);
  });

  it('sets the words, their size and the room around a chart in the panel', async t => {
    const { page, open, read, saved } = await deck(t, { sales: salesChart('kind="column" alt="  two\n words "', 'font-family:Georgia;background:#fdf3d7') });
    await selectChart(page);
    const setting = name => `document.querySelector('[data-open-artifacts-properties] input[aria-label="${name}"]')`;
    const more = `[...document.querySelectorAll('[data-open-artifacts-properties] button')].find(b => b.textContent.trim() === 'More options')`;
    await page.evaluate(`${more}.scrollIntoView({ block: 'center' })`);
    await clickOn(page, more);
    assert.ok(await page.waitFor(setting('Title'), 3000));
    const fill = async (name, text) => {
      await page.evaluate(`{ const field = ${setting(name)}; field.scrollIntoView({ block: 'center' }); field.focus(); field.select(); }`);
      await page.type(text);
    };
    await fill('Title', 'Orders');
    await page.press('Enter');
    await saved('sales', /<caption>Orders<\/caption>/);
    assert.equal(await page.evaluate(`document.activeElement === ${setting('Title')}`), true, 'Enter left the field');
    await saved('sales', / alt="two words"/);
    const untouched = read('sales');
    await page.press('Enter');
    await page.type('X');
    await page.press('Escape');
    assert.equal(await page.evaluate(`${setting('Title')}.value`), 'Orders');
    await pause(400);
    assert.equal(read('sales'), untouched);
    await fill('Title', 'Sales');
    await page.press('Tab');
    await saved('sales', /<caption>Sales<\/caption>/);

    const drawn = `(chart => [chart.offsetWidth, Number(chart.querySelector('svg').getAttribute('width')), getComputedStyle([...chart.querySelectorAll('text')].find(el => el.textContent === 'Sales')).fontSize])(${node('0')})`;
    assert.deepEqual(await page.evaluate(drawn), [1120, 1120, '30px']);
    await fill('Padding', '40');
    await page.press('Enter');
    await saved('sales', /padding:40px/);
    assert.deepEqual(await page.evaluate(drawn), [1120, 1040, '30px']);
    await fill('Font size', '1');
    await page.press('Enter');
    await saved('sales', /font-size:2px/);
    assert.ok(await page.waitFor(`${drawn}[2] === '2.5px'`, 2000), 'the words are not at the size set');
    await page.evaluate(`${setting('Title')}.focus()`);
    await page.press('Escape');
    assert.ok(await page.waitFor(`window === top && !${setting('Title')}`, 2000), 'an Escape with nothing to put back stayed in the field');
    const again = await open('sales');
    assert.deepEqual(await again.evaluate(drawn), [1120, 1040, '2.5px']);
    assert.deepEqual([page.problems, again.problems], [[], []]);
  });

  it('reads and shows the numbers of a chart as the language of its slide writes them', async t => {
    const { page, saved } = await deck(t, { verkauf: `<section id="verkauf" lang="de-DE">${salesChart('kind="column" labels="value"')}</section>` });
    await selectChart(page);
    const label = `[...${node('0')}.querySelectorAll('text')].find(el => el.textContent === '12')`;
    await page.clickTimes(...await middle(page, label), 2);
    assert.ok(await page.waitFor(`document.activeElement?.getAttribute('aria-label') === 'Chart text or number'`, 3000), 'the number does not open');
    await page.type('2,5');
    await page.press('Enter');
    await saved('verkauf', /<td>Q1<\/td><td>2\.5<\/td>/);
    assert.ok(await page.waitFor(`${cell('1-1')}.value === '2,5'`, 2000), 'the table writes it another way');
    // Rupiah, written with points between the thousands; no currency in small letters.
    await clickOn(page, cell('1-1'));
    await page.type('Rp 1.234');
    await page.press('Enter');
    await saved('verkauf', html => /<td>Q1<\/td><td>(Rp )?1[.,]?234<\/td>/.test(html));
    await page.type('rp 1.234');
    await page.press('Enter');
    assert.ok(await page.waitFor(status('number'), 2000), 'not told that it is no number');
    await saved('verkauf', /<td>Q2<\/td><td>15<\/td>/);
    assert.deepEqual(page.problems, []);
  });

  it('keeps the words of a chart in their places on a slide read from right to left', async t => {
    const { page } = await deck(t, {
      rtl: `<section id="rtl" lang="ar" dir="rtl">${salesChart('kind="bar" legend="right" y-reverse')}</section>`,
    });
    await page.waitFor(`${node('0')}?.querySelector('svg text')`);
    const drawn = await page.evaluate(`(chart => {
      const words = text => [...chart.querySelectorAll('svg text')].find(el => el.textContent === text).getBoundingClientRect();
      const edge = chart.getBoundingClientRect();
      const bar = chart.querySelector('[data-chart-point]').getBoundingClientRect();
      return { title: words('Sales').left - edge.left, name: words('Q1').left - bar.right, svg: getComputedStyle(chart.querySelector('svg')).overflow };
    })(${node('0')})`);
    assert.ok(drawn.title >= 0 && drawn.title < 10, `the title starts ${drawn.title} from the chart`);
    assert.ok(drawn.name > 0 && drawn.name < 20, `the name starts ${drawn.name} from its bar`);
    assert.equal(drawn.svg, 'visible', 'the number at the end of the axis is cut');
    assert.deepEqual(page.problems, []);
  });

  it('writes the numbers, markers and equations of a slide into the PDF as words', async t => {
    const { page } = await deck(t, {
      a: `<h1 style="${at(100, 40, 1600)}">Formulas</h1><p style="${at(100, 200, 1600, 'font-size:36px')}">So ${math('(a+b)/c')} and ${math('log_2(n)')}</p>` +
        `<p style="${at(100, 320, 800, 'font-size:36px')}">${math('E=mc^2')}</p>`,
      b: `<ol style="${at(100, 100, 700, 'list-style-type:circled-decimal')}"><li>One</li><li>Two</li></ol><ol style="${at(100, 300, 700, 'list-style-type:lower-alpha-parens')}"><li>Alpha</li><li>Beta</li></ol>` +
        `<div data-text data-lines="type:lower-roman | type:lower-roman | | type:disc" style="${at(900, 100, 700)}"><p>First</p><p>Second</p><p>Plain</p><p>Dotted</p></div>`,
    });
    const [formulas, lists] = readPdf((await download(page, 'PDF')).bytes);
    assert.deepEqual(formulas, [['H1', 'Formulas'], ['P', 'So (a + b)/c and log₂(n)'], ['P', 'E = mc²']]);
    assert.deepEqual(lists, [
      ['Lbl', '①'], ['LBody', 'One'], ['Lbl', '②'], ['LBody', 'Two'], ['Lbl', '(a)'], ['LBody', 'Alpha'], ['Lbl', '(b)'], ['LBody', 'Beta'],
      ['Lbl', 'i.'], ['LBody', 'First'], ['Lbl', 'ii.'], ['LBody', 'Second'], ['P', 'Plain'], ['Lbl', '•'], ['LBody', 'Dotted'],
    ]);
    assert.deepEqual(page.problems, []);
  });

  it('writes text into PowerPoint line by line, as it stands on the slide', async t => {
    const { page } = await deck(t, {
      a: `<p style="${at(100, 150, 600, 'font-size:40px;line-height:1')}">Tight line</p><p style="${at(800, 250, 500, 'font-size:40px;transform:rotate(30deg)')}">Turned line</p>` +
        `<p data-lines=" | align:right; shift:60 | " style="${at(100, 250, 600, 'font-size:30px')}">Left one<br>Right two<br>Left three</p>` +
        `<ul style="${at(1500, 100, 200, 'height:400px;font-size:30px;writing-mode:vertical-rl')}"><li>Down</li><li>Up</li></ul>` +
        `<ul data-columns="2 48" style="${at(100, 450, 900, 'font-size:28px')}"><li>First of four</li><li>Second</li><li>Third</li><li>Fourth</li></ul>` +
        `<p style="${at(100, 650, 800, 'font-size:80px;color:transparent;-webkit-text-stroke:3px #cc0000')}">Hollow</p>` +
        `<p style="${at(100, 800, 900, 'font-size:36px')}">Half ${math('(a+b)/c')} done</p>` +
        `<p style="${at(1000, 650, 400, 'font-size:30px;padding:10px;transform:scale(1.5);transform-origin:0 0')}">Scaled words</p>` +
        `<ul data-marker-font="0.75,0.5,Arial" style="${at(1000, 850, 600, 'font-size:30px')}"><li>Marked</li></ul>` +
        `<div data-text data-lines="type:lower-roman | type:lower-roman" style="${at(1000, 920, 600)}"><p>Boxed one</p><p>Boxed two</p></div>`,
    });
    const apart = await page.evaluate(`(() => { const [first, , third] = ${node(4)}.querySelectorAll('li'); return third.getBoundingClientRect().left - first.getBoundingClientRect().left; })()`);
    assert.ok(apart > 100, 'the list does not stand in two columns');
    const { path: file } = await download(page, 'PowerPoint, current fonts');
    const xml = part(file, 'ppt/slides/slide1.xml');
    const holds = (words, ...patterns) => {
      for (const pattern of patterns) assert.match(shapeWith(xml, words), pattern);
    };
    // 40 px in a line as high as the letters: the line grows to 1.155 of them, and starts that much higher.
    holds('Tight line', /wrap="none"/, /<a:spcPts val="2310"\/>/, /<a:off x="635000" y="932815"\/>/);
    holds('Turned line', /rot="18000\d\d"/, /wrap="none"/);
    const lines = shapeWith(xml, 'Right two').match(/<a:p>[\s\S]*?<\/a:p>/g);
    assert.equal(lines.length, 3);
    assert.match(lines[1], /<a:pPr algn="r" marL="381000">/);
    assert.doesNotMatch(lines[2], /algn|marL/);
    holds('DownUp', /<a:bodyPr vert="eaVert"/, /<a:buChar char="•"\/>/);
    holds('First of four', /numCol="2" spcCol="\d+"/);
    holds('Hollow', /<a:rPr [^>]*><a:ln w="19050"><a:solidFill><a:srgbClr val="CC0000"\/>/);
    holds('Half ', /wrap="none"/);
    holds('Scaled words', /sz="2250"/, /lIns="95250"/);
    holds('Marked', /<a:buSzPct val="75000"\/><a:buFont typeface="Arial"\/>/);
    holds('Boxed one', /<a:buAutoNum type="romanLcPeriod"\/>/, /<a:buAutoNum type="romanLcPeriod" startAt="2"\/>/);
    // A program that draws no equations shows them as they are written.
    const [, drawn, written] = /<mc:Choice[^>]*Requires="a14">([\s\S]*?)<\/mc:Choice><mc:Fallback>([\s\S]*?)<\/mc:Fallback>/.exec(xml);
    assert.match(drawn, /<m:f>/);
    assert.match(written, /<a:t>\(a\+b\)\/c<\/a:t>/);
    assert.deepEqual(page.problems, []);
  });

  it('takes a chart in its box, a clip with sound and a thick outline into PowerPoint, and lists in the notes', async t => {
    const clip = sound => `<img src="STILL" data-video="CLIP" data-video-sound="${sound}" alt="Clip ${sound}" style="${box(sound === 'on' ? 100 : 600, 100, 400, 225)}">`;
    const { page } = await deck(t, {
      a: `<x-chart kind="column" legend="top" labels="value" style="${box(80, 120, 820, 630, 'padding:40px;background:#10243e;color:#ffffff;font-family:Georgia;font-size:28px')}">${SALES}</x-chart>`,
      b: clip('on') + clip('off') + `<x-shape kind="rect" outline="M0 15 L80 15 L100 50 L80 85 L0 85 Z" aria-label="Arrow" style="${box(100, 500, 400, 300, 'background:#dbeafe;border:40px solid #1e7368')}"></x-shape>` +
        '<aside class="notes">3. Open the gate<br>4. Ring the bell<br>  - twice</aside>',
    }, {
      setup: ({ upload, slides }) => {
        const still = upload(png([10, 90, 200], { width: 320, height: 180 }));
        slides.b = slides.b.replaceAll('STILL', still).replaceAll('CLIP', upload(fs.readFileSync(new URL('./fixtures/docs/clip.mp4', import.meta.url)), 'mp4'));
      },
    });
    const { path: file, bytes } = await download(page, 'PowerPoint, current fonts');
    assert.match(await page.evaluate(toasts), /1 video is saved as a picture/);
    const place = shape => /<a:off x="(-?\d+)" y="(-?\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(shape).slice(1).map(Number);

    const first = part(file, 'ppt/slides/slide1.xml');
    const [back] = shapes(first);
    assert.deepEqual(place(back), [80, 120, 820, 630].map(px => px * 6350));
    assert.match(back, /<a:srgbClr val="10243E"\/>/);
    assert.deepEqual(place(first.slice(first.indexOf('<p:graphicFrame>'))), [120, 160, 740, 550].map(px => px * 6350));
    const chart = part(file, 'ppt/charts/chart1.xml');
    assert.deepEqual([...new Set([...chart.matchAll(/<a:latin typeface="([^"]+)"/g)].map(([, face]) => face))], ['Georgia']);
    assert.match(chart, /<c:dLbls>[\s\S]*?sz="1400"[\s\S]*?<a:srgbClr val="FFFFFF"\/>/);

    const second = shapes(part(file, 'ppt/slides/slide2.xml'));
    const named = name => second.find(shape => shape.includes(`descr="${name}"`));
    assert.equal(zipNames(bytes).filter(name => name.endsWith('.mp4')).length, 1);
    assert.match(named('Clip on'), /<a:videoFile r:link="rId\d+"\/>/);
    assert.doesNotMatch(named('Clip off'), /videoFile/);
    const [left, top, width, height] = place(named('Arrow'));
    assert.ok(left < 100 * 6350 && top < 545 * 6350 && left + width > 500 * 6350 && top + height > 755 * 6350, `the outline is cut: ${[left, top, width, height]}`);

    const notes = part(file, zipNames(bytes).findLast(name => /notesSlides\/notesSlide\d+\.xml$/.test(name)));
    assert.match(notes, /<a:buAutoNum type="arabicPeriod" startAt="3"\/>[\s\S]*Open the gate[\s\S]*Ring the bell/);
    assert.match(notes, /<a:pPr marL="457200" lvl="1"[^>]*>(?:(?!<a:p>)[\s\S])*twice/);
    assert.deepEqual(page.problems, []);
  });

  it('writes shapes, connectors, pictures and links into PowerPoint as things to edit and click', async t => {
    const { page } = await deck(t, {
      a: `<x-shape id="pier" kind="rounded" style="${box(100, 100, 300, 140, 'background:#153949')}"></x-shape><x-shape id="island" kind="rounded" style="${box(770, 260, 300, 140, 'background:#f2b875')}"></x-shape>` +
        `<x-connector x1="400" y1="170" x2="770" y2="330" from="pier right" to="island left" style="color:#1e7368;border-width:8px"></x-connector>` +
        `<x-connector x1="400" y1="170" x2="770" y2="330" route="elbow" from="pier right" to="island left" style="color:#1e7368;border-width:8px"></x-connector>` +
        `<x-shape kind="diamond" style="${box(100, 450, 500, 400, 'background:#dbeafe')}"><p>In a diamond</p></x-shape><x-shape kind="diamond" style="${box(700, 450, 500, 400, 'background:#dbeafe')}"><p>A longer label that has to wrap inside the diamond</p></x-shape>`,
      b: `<table style="${at(-60, -30, 900)}"><tr><td>Cell <x-icon name="Star" style="width:40px;height:40px;color:#ff0000"></x-icon></td><td><img src="TINY" alt="Tiny" style="width:60px;height:60px"></td></tr></table>` +
        `<x-icon name="Check" aria-label="Go on" data-href="next" style="${box(100, 400, 100, 100)}"></x-icon><div data-href="https://example.org/" style="${box(300, 400, 200, 100)}"></div>` +
        `<x-icon name="Check" aria-label="Kept" data-href="next" data-locked style="${box(600, 400, 100, 100)}"></x-icon><img src="DRAWN" data-crop="2 50% 50%" alt="Quay" style="${box(100, 600, 400, 200)}">`,
      c: `<h1 style="${at(100, 100, 900)}">Last</h1>` + ['start', 'center', 'end'].map((place, i) =>
        `<x-shape kind="ellipse" style="${box(100 + i * 500, 400, 400, 400, 'background:#dbeafe')}"><p style="align-content:${place}">Word ${place}</p></x-shape>`).join(''),
    }, {
      setup: ({ upload, slides }) => {
        const tiny = upload(png([10, 90, 200], { width: 60, height: 60 }));
        const drawn = upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200" viewBox="0 0 400 200"><rect width="400" height="200" fill="#1f3a5f"/><rect x="20" y="20" width="60" height="60" fill="#fff"/></svg>'), 'svg');
        slides.b = slides.b.replace('TINY', tiny).replace('DRAWN', drawn);
      },
    });
    const { path: file, bytes } = await download(page, 'PowerPoint, basic fonts');
    assert.match(await page.evaluate(toasts), /Tables that start above or left of the slide were moved to its edge \(slide 2\)/);
    const first = shapes(part(file, 'ppt/slides/slide1.xml'));
    const joined = first.filter(shape => shape.startsWith('<p:cxnSp>'));
    assert.deepEqual(joined.map(shape => /prst="(\w+)"/.exec(shape)[1]), ['straightConnector1', 'bentConnector3']);
    for (const shape of joined) assert.match(shape, /<a:stCxn id="\d+" idx="\d"\/><a:endCxn id="\d+" idx="\d"\/>/);
    const diamonds = first.filter(shape => shape.includes('prst="diamond"'));
    assert.match(diamonds[0], /anchor="ctr"[\s\S]*<a:t>In a diamond<\/a:t>/);
    // PowerPoint would wrap a longer label at other words inside the shape, so it stands in a text box as wide as on the slide.
    const place = shape => /<a:off x="(-?\d+)" y="(-?\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(shape).slice(1).map(Number);
    const [x, y, w, h] = place(first.find(shape => shape.includes('A longer label')));
    const [left, top, width, height] = place(diamonds[1]);
    assert.ok(x > left + width / 5 && x + w < left + (width * 4) / 5 && y > top + height / 5 && y + h < top + (height * 4) / 5, 'the label leaves the diamond');

    const third = shapes(part(file, 'ppt/slides/slide3.xml'));
    for (const [word, anchor] of [['start', 't'], ['center', 'ctr'], ['end', 'b']]) {
      assert.match(third.find(shape => shape.includes(`Word ${word}`)), new RegExp(`prst="ellipse"[^]*anchor="${anchor}"`), word);
    }

    const second = shapes(part(file, 'ppt/slides/slide2.xml'));
    const named = name => second.find(shape => shape.includes(`descr="${name}"`));
    assert.deepEqual(place(second[0]).slice(0, 2), [0, 0], 'the table starts off the slide');
    assert.match(named('Star'), /<a:srgbClr val="FF0000"\/>/);
    assert.match(named('Tiny'), /<a:ext cx="381000" cy="381000"\/>/);
    assert.match(named('Go on'), /<a:hlinkClick r:id="" action="ppaction:\/\/hlinkshowjump\?jump=nextslide"\/>/);
    assert.doesNotMatch(named('Kept'), /hlinkClick/);
    assert.ok(second.some(shape => /name="Link \d+"><a:hlinkClick r:id="rId\d+"\/>/.test(shape)), 'the empty box cannot be clicked');
    assert.match(part(file, 'ppt/slides/_rels/slide2.xml.rels'), /Target="https:\/\/example\.org\/"/);
    assert.match(named('Quay'), /asvg:svgBlip/);
    assert.doesNotMatch(named('Quay'), /srcRect/);
    assert.ok(zipNames(bytes).some(name => /^ppt\/media\/.*\.svg$/.test(name)));
    assert.deepEqual(page.problems, []);
  });

  const CLIP = fs.readFileSync(new URL('./fixtures/docs/clip.mp4', import.meta.url));

  /** The colors at points of a picture, each 0 to 1 across and down: `r,g,b`. */
  const colorsAt = (page, bytes, points) => page.evaluate(`(async () => {
    const image = new Image();
    image.src = 'data:;base64,${bytes.toString('base64')}';
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image;
    const g = Object.assign(document.createElement('canvas'), { width, height }).getContext('2d');
    g.drawImage(image, 0, 0);
    return ${JSON.stringify(points)}.map(([x, y]) => [...g.getImageData(Math.floor(x * width), Math.floor(y * height), 1, 1).data].slice(0, 3).join());
  })()`);
  const near = (color, wanted) => color.split(',').every((value, i) => Math.abs(value - wanted.split(',')[i]) < 24);
  const [RED, GREEN, BLUE, VIOLET, WHITE] = ['200,30,30', '0,140,60', '20,70,210', '140,0,140', '255,255,255'];

  it('asks again for a range that is no number, and writes an A4 deck with its notes, its links and what its pictures show into the PDF', async t => {
    const notes = Array.from({ length: 900 }, (_, i) => `N${i + 1}`).join('<br>');
    const heading = words => `<h1 style="${at(100, 60, 900)}">${words}</h1>`;
    const { page } = await deck(t, {
      one: heading('One'),
      two: `<section id="two">${heading('Two')}<p style="${at(100, 300, 900)}">See <a href="https://example.com/plan">the plan</a></p><p data-href="#three" style="${at(100, 500, 900)}">Go to the third</p><img src="PHOTO" alt="A red wall" style="${box(1200, 300, 400, 200)}"><aside class="notes">${notes}</aside></section>`,
      three: heading('Three'),
    }, {
      setup: ({ upload, slides }) => {
        slides.two = slides.two.replace('PHOTO', upload(png([200, 40, 40], { width: 80, height: 40 })));
        return { size: '297:210' };
      },
    });
    const field = i => `document.querySelectorAll('[role="dialog"] input[inputmode="numeric"]')[${i}]`;
    const write = async (i, words) => {
      await page.evaluate(`{ ${field(i)}.focus(); ${field(i)}.select(); }`);
      if (words) await page.type(words);
      else await page.press('Backspace');
    };
    const { bytes } = await download(page, 'PDF', {
      dialog: async () => {
        const seen = filesIn(downloads);
        await clickOn(page, `document.querySelector('[role="dialog"] [aria-label="Include speaker notes"]')`);
        await clickOn(page, `document.querySelector('[role="dialog"] [aria-label="Only some slides"]')`);
        assert.ok(await page.waitFor(field(1)));
        for (const wrong of ['', 'x']) {
          await write(0, wrong);
          await write(1, '3');
          await clickOn(page, `[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === 'Download')`);
          assert.ok(await page.waitFor(`document.activeElement === ${field(0)}`, 1500), `the first number is not asked for again after "${wrong}"`);
        }
        assert.equal(await noDownload(downloads, seen, 1000), true);
        await write(0, '2');
      },
    });
    assert.ok(await page.waitFor(`${toasts}.includes('Speaker notes run past 25 notes pages')`, 3000), await page.evaluate(toasts));
    const source = bytes.toString('latin1');
    const sizes = [...source.matchAll(/\/MediaBox \[([^\]]+)\]/g)].map(([, sides]) => sides.split(' ').slice(2).map(side => Math.round(side)).join());
    assert.deepEqual([sizes.length, [...new Set(sizes)]], [27, ['842,595']]);
    const said = readPdf(bytes);
    assert.ok(said[0].some(([, words]) => words.includes('Two')) && said.at(-1).some(([, words]) => words.includes('Three')), 'the range is not what was asked for');
    assert.deepEqual(said[0].filter(([tag]) => tag === 'Figure'), [['Figure', 'A red wall']]);
    // A link stands on its slide, and on the small slide above its notes.
    const last = /\/Kids \[[^\]]*?(\d+) 0 R\]/.exec(source)[1];
    const links = [...source.matchAll(/\/Subtype \/Link .*/g)].map(([link]) => (link.includes(`/Dest [${last} 0 R /Fit]`) ? 'Three' : /\/URI \(([^)]*)\)/.exec(link)?.[1]));
    assert.deepEqual(links, ['https://example.com/plan', 'https://example.com/plan', 'Three', 'Three']);
    assert.deepEqual(page.problems, []);
  });

  it('names the slides whose pictures cannot be read in every export, and draws a picture inside an SVG file everywhere', async t => {
    const { page } = await deck(t, {
      one: `<h1 style="${at(100, 60, 900)}">First</h1><img src="/_blob/${'0'.repeat(32)}" alt="Gone" style="${box(100, 300, 300, 200)}"><img src="FRAMED" alt="Framed" style="${box(500, 300, 400, 200)}">`,
      two: `<h1 style="${at(100, 60, 900)}">Second</h1><img src="TORN" alt="Torn" style="${box(100, 300, 300, 200)}">`,
    }, {
      setup: ({ upload, slides }) => {
        const photo = upload(png([200, 40, 40], { width: 80, height: 40 }));
        slides.one = slides.one.replace('FRAMED', upload(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200" viewBox="0 0 400 200"><rect width="400" height="200" fill="#1f3a5f"/><image href="${photo}" x="20" y="20" width="200" height="100"/></svg>`), 'svg'));
        slides.two = slides.two.replace('TORN', upload(Buffer.from('no picture at all')));
      },
    });
    // The color the photo has inside the SVG picture, where `within` shows it.
    const photo = within => `(async () => {
      const image = [...document.querySelectorAll('${within} img')].find(el => el.alt === 'Framed' || el.closest('[aria-label="Framed"]'));
      if (!image?.naturalWidth) return null;
      const g = Object.assign(document.createElement('canvas'), { width: 400, height: 200 }).getContext('2d');
      g.drawImage(image, 0, 0, 400, 200);
      return [...g.getImageData(100, 60, 1, 1).data].join();
    })()`;
    const shown = async (tab, within) => {
      for (const end = Date.now() + 5000; Date.now() < end && await tab.evaluate(photo(within)) !== '200,40,40,255'; ) await pause(100);
      assert.equal(await tab.evaluate(photo(within)), '200,40,40,255', `the photo is missing in ${within}`);
    };
    await shown(page, EDIT);
    await shown(page, '[data-open-artifacts-thumbs]');
    await command(page, 'Enter');
    await shown(page, '[data-open-artifacts-mode="present"]');
    await page.press('Escape');
    await page.waitFor(`window === top && !document.querySelector('[data-open-artifacts-mode="present"]')`);

    let saved;
    for (const [what, dialog] of [['Web page (.html)', () => {}], ['PDF', () => {}], ['PowerPoint, current fonts']]) {
      const file = await download(page, what, { dialog });
      saved ??= file.path;
      assert.ok(await page.waitFor(`${toasts}.includes('Some pictures could not be read and were left out (slides 1 and 2)')`, 3000), `${what}: ${await page.evaluate(toasts)}`);
      await page.evaluateAll(`document.querySelectorAll('[data-toast] button[aria-label]').forEach(el => el.click())`);
      await page.waitFor(`window === top && !document.querySelector('[data-toast]')`);
    }
    // What was left out leaves nothing behind, not even the browser's sign for a broken picture.
    const { bytes } = await download(page, 'Current slide as image (.png)');
    const drawnIn = async (left, top) => new Set(await colorsAt(page, bytes, Array.from({ length: 5000 }, (_, i) => [(left + i % 100 * 3) / 1920, (top + Math.floor(i / 100) * 4) / 1080])));
    assert.deepEqual([...await drawnIn(95, 295)], [WHITE], 'something is drawn in place of the missing picture');
    assert.ok((await drawnIn(500, 300)).size > 1, 'the pictures that can be read are missing too');

    const player = await browser.load(pathToFileURL(saved).href, { ready: `document.querySelector('.open-artifacts-on')` });
    t.after(() => player.close());
    await shown(player, '.open-artifacts-on');
    assert.deepEqual([await crashes(page), player.problems], [[], []]);
  });

  it('turns the slides of a saved web page with its buttons, tells what each step shows, and leaves out what is never seen', async t => {
    const { page } = await deck(t, {
      one: `<h1 style="${at(100, 60, 900)}">First</h1><svg viewBox="0 0 100 100" data-build-in="fade" aria-label="Dot" style="${box(100, 500, 200, 200)}"><circle cx="50" cy="50" r="40" fill="#c00"/></svg>` +
        `<img src="STILL" data-video-youtube="M7lc1UVf-VE" alt="A hosted video" style="${box(1000, 300, 640, 360)}"><aside class="notes">Say hello</aside>`,
      two: `<h1 style="${at(100, 60, 900)}">Second</h1><p style="${box(2200, 100, 500, 80)}">Parked words</p><p style="${box(1960, 300, 200, 80, 'background:#fff;box-shadow:-60px 0 20px rgba(0,0,0,.5)')}">Shadow words</p>` +
        `<p data-build-in="left" style="${box(2000, 700, 300, 80)}">Entering words</p><div style="${box(1500, 900, 840, 100, 'display:flex;gap:20px')}"><p style="width:400px;margin:0">Half in</p><p style="width:400px;margin:0">Half out</p></div>`,
      three: `<h1 style="${at(100, 60, 900)}">Third</h1><img src="STILL" data-video="CLIP" alt="Clip" style="${box(100, 300, 640, 360)}">`,
    }, {
      setup: ({ upload, slides }) => {
        const still = upload(png([51, 51, 102], { width: 320, height: 180 }));
        for (const id of Object.keys(slides)) slides[id] = slides[id].replace('STILL', still).replace('CLIP', upload(CLIP, 'mp4'));
      },
    });
    const { path: file } = await download(page, 'Web page (.html)', { dialog: () => clickOn(page, `document.querySelector('[role="dialog"] [aria-label="Include speaker notes"]')`) });
    const html = fs.readFileSync(file, 'utf8');
    assert.deepEqual(['Parked words', 'Shadow words', 'Entering words', 'Half in', 'Half out'].filter(words => html.includes(words)), ['Shadow words', 'Entering words', 'Half in']);

    const player = await browser.load(pathToFileURL(file).href, { ready: `document.querySelector('.open-artifacts-on')` });
    t.after(() => player.close());
    const bar = `[...document.querySelectorAll('.open-artifacts-bar button')].map(el => el.getAttribute('aria-disabled')).join() + ' ' + document.querySelector('.open-artifacts-bar span').textContent`;
    const next = `document.querySelector('.open-artifacts-bar [aria-label="Next"]')`;
    const visible = name => `getComputedStyle(document.querySelector('[aria-label="${name}"]')).visibility`;
    const told = words => player.waitFor(`document.querySelector('.open-artifacts-announcement').textContent.includes(${JSON.stringify(words)})`, 4000);
    // From disk a hosted video has no player, only its link.
    assert.deepEqual(await player.evaluate(`[...document.querySelectorAll('.open-artifacts-on a')].map(el => [el.getAttribute('aria-label'), new URL(el.href).hostname])`), [['A hosted video', 'www.youtube.com']]);
    assert.equal(await player.evaluate(`document.querySelectorAll('.open-artifacts-on .open-artifacts-play').length`), 0);
    const opened = await player.evaluate('history.length');
    assert.deepEqual([await player.evaluate(bar), await player.evaluate(visible('Dot'))], ['true,false 1 / 3', 'hidden']);
    await player.evaluate(`${next}.click()`);
    assert.equal(await player.evaluate(visible('Dot')), 'visible');
    assert.ok(await told('Dot'), 'the step is not read out');

    await player.evaluate('window.open = () => null');
    await player.evaluate(`document.querySelector('.open-artifacts-more summary').click()`);
    await player.evaluate(`[...document.querySelectorAll('.open-artifacts-more button')].find(el => /notes/i.test(el.textContent)).click()`);
    assert.ok(await player.waitFor(`document.querySelector('.open-artifacts-notice').textContent.trim()`), 'not told that the notes window was blocked');

    await player.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await player.evaluate(`${next}.click()`);
    assert.ok(await told('Slide 2 of 3: Second'), 'the slide is not read out');
    assert.equal(await player.evaluate(`document.getAnimations().filter(motion => motion.playState === 'running').length`), 0);
    const place = await player.evaluate(`(() => {
      const frame = document.querySelector('.open-artifacts-on').getBoundingClientRect();
      return ([...document.querySelectorAll('.open-artifacts-on p')].find(el => el.textContent === 'Half in').getBoundingClientRect().left - frame.left) / frame.width * 1920;
    })()`);
    assert.ok(Math.abs(place - 1500) < 2, `what is left of the row moved to ${place}`);

    await player.evaluate(`${next}.click()`);
    await player.evaluate(`${next}.click()`);
    assert.ok(await player.waitFor(`${bar} === 'false,true 3 / 3'`, 3000), await player.evaluate(bar));
    assert.equal(await player.evaluate('history.length'), opened);
    const loaded = `document.querySelector('.open-artifacts-on video').hasAttribute('src')`;
    assert.ok(await player.waitFor(loaded, 3000), 'the clip did not start with its slide');
    await player.evaluate(`dispatchEvent(new Event('beforeprint'))`);
    assert.equal(await player.evaluate(loaded), false, 'a playing clip is printed in place of its still');
    await player.evaluate(`dispatchEvent(new Event('afterprint'))`);
    assert.deepEqual([page.problems, player.problems], [[], []]);
  });

  /** The colors at points of slide `id` (its px) as `drawn`, an element, shows it on the screen. */
  async function colorsOn(page, drawn, points) {
    const [left, top, width, screenWidth, screenHeight] = await page.evaluate(`(r => [r.left, r.top, r.width, innerWidth, innerHeight])((${drawn}).getBoundingClientRect())`);
    const file = await page.screenshot(path.join(tmpDir('slides-exports-shot'), 'shot.png'));
    return colorsAt(page, fs.readFileSync(file), points.map(([x, y]) => [(left + x / 1920 * width) / screenWidth, (top + y / 1920 * width) / screenHeight]));
  }
  const embed = (left, top, html, more = '') => `<x-embed aria-label="Page" ${more} style="${box(left, top, 480, 270)}">${html}</x-embed>`;
  const halves = (above, below) => `<style>body{margin:0}svg{display:none}div{height:135px}</style><svg width="9" height="9"></svg><div style="background:rgb(${above})"></div><div style="background:rgb(${below})"></div>`;
  const HALVES = [[840, 60], [840, 200]];

  it('shows embedded pages at rest in the thumbnail of a slide not opened yet, while words are typed on another, and the old picture until a changed page is drawn', async t => {
    const fields = `<style>body{margin:0}input,select{all:unset;display:block;width:480px;height:90px;background:rgb(${RED})}input:not(:placeholder-shown,[type=checkbox]),:checked:not(option),select:has(:last-child:checked){background:rgb(${GREEN})}</style>
      <input id="words" placeholder=" "><input id="tick" type="checkbox"><select id="pick"><option>one</option><option>two</option></select><script>words.value = 'set'; tick.checked = true; pick.selectedIndex = 1</script>`;
    const entering = `<style>@keyframes in{from{opacity:0}to{opacity:1}}body{margin:0}div{height:270px;background:rgb(${BLUE});animation:in 1.5s both}</style><div></div>`;
    const second = (...colors) => embed(0, 0, fields) + embed(600, 0, halves(...colors)) + embed(1200, 0, entering);
    const { page, root, read } = await deck(t, { one: `<h1 style="${at(100, 100, 1500)}">One</h1>`, two: second(RED, GREEN), three: `<h1 style="${at(100, 100, 900)}">Three</h1>` });
    const thumb = `document.querySelector('[data-slide-id="two"] [data-open-artifacts-thumb]')`;
    const FIELDS = [[240, 45], [240, 135], [240, 225]];
    const wanted = [GREEN, GREEN, GREEN, RED, GREEN, BLUE];
    await page.clickTimes(...await middle(page, node('0')), 2);
    await page.press('End');
    let typed = 'One';
    let seen = [];
    for (const end = Date.now() + 12000; Date.now() < end && !(seen.length && seen.every((color, i) => near(color, wanted[i]))); ) {
      const letter = 'abcdefghij'[typed.length % 10];
      await page.type(letter);
      typed += letter;
      await pause(250);
      seen = await colorsOn(page, thumb, [...FIELDS, ...HALVES, [1440, 135]]);
    }
    assert.ok(seen.every((color, i) => near(color, wanted[i])), `${seen.join(' | ')} is not ${wanted.join(' | ')}`);
    assert.equal(await page.evaluate(`${node('0')}.textContent`), typed);

    fs.writeFileSync(path.join(root, 'project/slides/two.html'), read('two').replace(halves(RED, GREEN), halves(BLUE, VIOLET)));
    const shown = [];
    for (const end = Date.now() + 8000; Date.now() < end && !(shown.length && near(shown.at(-1)[0], BLUE)); ) shown.push(await colorsOn(page, thumb, HALVES));
    assert.ok(shown.length > 1 && near(shown[0][0], RED), 'the change was not watched from its start');
    assert.deepEqual(shown.filter(([above, below]) => !(near(above, RED) && near(below, GREEN)) && !(near(above, BLUE) && near(below, VIOLET))), []);
    assert.ok(near(shown.at(-1)[0], BLUE), 'the changed page was never drawn');

    await page.press('Escape');
    await page.press('Escape');
    await command(page, 'Enter');
    assert.ok(await page.waitFor(`document.querySelector('[data-open-artifacts-mode="present"]')`));
    await page.press('g');
    const inOverview = `[...document.querySelectorAll('[data-open-artifacts-slide="two"][data-open-artifacts-mode="thumb"]')].find(el => !el.closest('[data-slide-id]'))`;
    assert.ok(await page.waitFor(inOverview, 3000), 'no overview');
    for (const end = Date.now() + 3000; Date.now() < end && !near((seen = await colorsOn(page, inOverview, HALVES))[0], BLUE); ) await pause(100);
    assert.ok(near(seen[0], BLUE) && near(seen[1], VIOLET), seen.join(' | '));
    assert.deepEqual(page.problems, []);
  });

  it('draws an embedded page at the scene it stands for into PowerPoint and PDF, and leaves the box of one that cannot be drawn empty, naming its slide', async t => {
    const scene = `<style>body{margin:0}</style><div id="sky" style="height:270px;background:rgb(${RED})"></div><script>onmessage = event => { if (event.data?.scene === 3) sky.style.background = 'rgb(${VIOLET})'; }</script>`;
    const never = `<style>body{background:rgb(${RED})}</style><script>HTMLCanvasElement.prototype.toBlob = done => done(null)</script>`;
    const { page } = await deck(t, { one: `<h1 style="${at(100, 900, 900)}">One</h1>`, two: embed(0, 0, scene, 'data-scene="3"') + embed(600, 0, never) });
    const { path: file } = await download(page, 'PowerPoint, current fonts');
    assert.ok(await page.waitFor(`${toasts}.includes('slide 2')`, 3000), await page.evaluate(toasts));
    const pictures = zipNames(fs.readFileSync(file)).filter(name => /^ppt\/media\/.*png$/.test(name)).map(name => execFileSync('unzip', ['-p', file, name]));
    assert.deepEqual((await Promise.all(pictures.map(bytes => colorsAt(page, bytes, [[0.5, 0.5]])))).flat(), [VIOLET]);
    assert.equal(shapes(part(file, 'ppt/slides/slide2.xml')).length, 1, 'something stands in the empty box');
    const { bytes } = await download(page, 'PDF');
    assert.ok(await page.waitFor(`${toasts}.includes('The web embed on slide 2 was left out')`, 3000), await page.evaluate(toasts));
    // Each page of the PDF is one picture under its words.
    const pages = [...bytes.toString('latin1').matchAll(/\/DCTDecode[^>]*>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/g)].map(([, data]) => Buffer.from(data, 'latin1'));
    assert.equal(pages.length, 2);
    const [stands, empty] = await colorsAt(page, pages[1], [[240 / 1920, 135 / 1080], [840 / 1920, 135 / 1080]]);
    assert.ok(near(stands, VIOLET) && near(empty, WHITE), `${stands} | ${empty}`);
    assert.deepEqual(page.problems, []);
  });

  /** Artifacts in a daemon of their own, seen in the page around the editor; `home` is the person's folder. */
  async function inShell(t, home = tmpDir('slides-shell-person')) {
    const env = { HOME: home, OPEN_ARTIFACTS_HOME: tmpDir('slides-shell-daemon'), OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('slides-shell-state'), OPEN_ARTIFACTS_USER_TYPES: tmpDir('slides-shell-types'), OPEN_ARTIFACTS_BROWSER: 'none' };
    const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    Object.assign(process.env, env);
    const tabs = [];
    let daemon;
    t.after(async () => {
      for (const tab of tabs) await tab.close();
      await daemon?.close();
      for (const [key, value] of Object.entries(previous)) value === undefined ? delete process.env[key] : (process.env[key] = value);
    });
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    const { api, readDaemon } = await import('../packages/daemon/src/client.ts');
    daemon = await startDaemon({ port: 0, idleMs: 0, quiet: true, browse: null, builtinTypesDir: path.dirname(typePath('slides')) });
    const state = await readDaemon();
    /** A deck of one slide, by its address. */
    const make = async (title, body) => {
      const made = await api(state, 'tools.call', {
        name: 'Artifact', arguments: { action: 'publish', type_url: 'open-artifacts://type/slides', title },
        caller: { harness: 'e2e', session: 'slides-shell', workspace: tmpDir('slides-shell-workspace') },
      });
      assert.equal(made.error, undefined, JSON.stringify(made.error));
      const project = path.join(daemon.store.require(made.url.split('/').at(-1)).root, 'project');
      fs.mkdirSync(path.join(project, 'slides'), { recursive: true });
      fs.writeFileSync(path.join(project, 'deck.json'), JSON.stringify({
        v: 5, lists: 'css', title, order: ['one'], cover: 'one', createdOnFiles: { v: 1, at: '2026-12-19T00:00:00Z' }, sections: {}, faces: {}, designSystems: [],
      }));
      fs.writeFileSync(path.join(project, 'slides/one.html'), `<section id="one">${body}</section>`);
      return made.url;
    };
    const load = async (url, ready) => {
      const tab = await browser.load(`${state.url}/a/${url.split('/').at(-1)}`, { ready });
      tabs.push(tab);
      return tab;
    };
    return { make, load };
  }

  it('keeps the words being typed in their box when the page in a card takes the focus as it loads, and lets a person work in the card', async t => {
    const { make, load } = await inShell(t);
    const other = await make('Sign up', `<p style="${at(100, 100, 600)}">Join us</p>`);
    const cards = await make('Cards', `<h1 style="${at(100, 60, 1700)}">Words</h1><div data-artifact="${other}" data-live="edit" style="${box(100, 300, 1200, 600)}"><p>Sign up</p></div>`);
    const card = `document.querySelector('[data-open-artifacts-stage] iframe[data-open-artifacts-card="edit"]')`;
    const shell = await load(cards, card);
    const inFrame = async expression => (await shell.evaluateAll(expression)).find(value => value !== null && value !== undefined && value !== false);
    const place = async element => {
      const [x, y] = await inFrame(`(r => r && [r.left + r.width / 2, r.top + r.height / 4])((${element})?.getBoundingClientRect())`);
      const [left, top] = await shell.evaluate(`(r => r ? [r.left, r.top] : [0, 0])(document.querySelector('iframe[name="open-artifacts-shell"]')?.getBoundingClientRect())`);
      return [left + x, top + y];
    };
    await shell.clickTimes(...await place(node('0')), 2);
    await shell.press('End');
    let typed = 'Words';
    // The page in the card has a field over all of it, and says how often that had the focus and lost it.
    assert.ok(await shell.waitFor(`location.search.includes('open_artifacts_card=') && !!document.querySelector('iframe')`, 9000), 'the card did not load');
    await shell.evaluateAll(`(() => {
      if (!location.search.includes('open_artifacts_card=') || !document.querySelector('iframe')) return;
      const field = Object.assign(document.createElement('input'), { id: 'greedy' });
      field.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:99999';
      document.body.append(field);
      window.visits = [];
      field.onfocus = () => visits.push(-performance.now());
      field.onblur = () => { visits[visits.length - 1] += performance.now(); };
    })()`);
    const field = `document.getElementById('greedy')`;
    for (let visit = 1; visit <= 6; visit += 1) {
      await shell.type('x');
      await shell.evaluateAll(`${field}?.focus()`);
      assert.ok(await shell.waitFor(`window.visits?.length >= ${visit} && visits.at(-1) > 0`, 3000), 'the page in the card kept the focus, or never had it');
      await shell.type('y');
      typed += 'xy';
    }
    assert.equal(await inFrame(`${node('0')}?.textContent`), typed);

    // The page around a card is not told of a press inside it: it goes by how long ago the last key was.
    await shell.press('Escape');
    await shell.press('Escape');
    await pause(5200);
    await shell.click(...await place(card));
    assert.ok(await shell.waitFor(`${card}?.style.pointerEvents === 'auto'`, 5000), 'the card was not selected');
    await pause(700);
    await shell.click(...await place(card));
    await shell.type('Ada');
    await pause(1000);
    await shell.type(' L');
    assert.equal(await inFrame(`window.visits && ${field}.value`), 'Ada L');
    assert.equal(await inFrame(`${node('0')}?.textContent`), typed);
    assert.deepEqual(shell.problems, []);
  });

  it('keeps a file the computer could not save in a window of its own, and saves it from there', async t => {
    const home = tmpDir('slides-shell-refuses');
    const folder = path.join(home, 'Downloads');
    // A file where the downloads folder should be: nothing can be saved in it.
    fs.writeFileSync(folder, '');
    const { make, load } = await inShell(t, home);
    const shell = await load(await make('Launch plan', `<h1 style="${at(100, 100, 900)}">Plan</h1>`), node('0'));
    const read = async expression => (await shell.evaluateAll(`(() => { const found = ${expression}; return found === undefined || found === null ? false : { found }; })()`)).find(Boolean)?.found;
    const row = `document.querySelector('[data-export-delivery-file]')`;
    await pickExport(shell, 'PowerPoint');
    assert.ok(await shell.waitFor(row, 20000), 'the file is lost');
    assert.match(await read(`${row}?.closest('[role="dialog"]')?.innerText`), /^Export ready\n[\s\S]*didn\u2019t go through[\s\S]*Launch plan/);
    const failed = `document.body.innerText.includes('Could not export')`;
    assert.ok(!await shell.waitFor(failed, 1000), 'the page around the deck speaks of a failure beside the file it holds');
    fs.rmSync(folder);
    fs.mkdirSync(folder);
    await read(`${row}?.querySelector('[data-export-delivery-download]')?.click() ?? null`);
    const saved = () => fs.existsSync(path.join(folder, 'Launch plan.pptx'));
    for (const end = Date.now() + 10000; Date.now() < end && !saved(); ) await pause(50);
    assert.ok(saved(), fs.readdirSync(folder).join());
    assert.ok(await shell.waitFor(`${node('0')} && !${row}`, 5000), 'the window stayed once its only file was saved');
    assert.ok(await shell.waitFor(`/Downloaded\\s*Launch plan\\.pptx/.test(document.body.innerText)`, 5000), 'nothing says that the file is saved');
    assert.deepEqual(shell.problems.filter(problem => !problem.includes('/_api/downloads')), []);
  });
});
