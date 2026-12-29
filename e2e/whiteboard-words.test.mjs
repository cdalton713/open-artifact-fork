import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { boardShown, clickInside, clickOn, stillAt } from './lib/editor.mjs';
import { until } from './lib/http.mjs';
import { browserOff, install, removeTmp, skipFor, tmpDir, typePath } from './lib/target.mjs';

const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
const center = el => `(r => [r.x + r.width / 2, r.y + r.height / 2])(${el}.getBoundingClientRect())`;
const edit = query('.wb-edit[contenteditable]');
const style = query('[data-wb-bar="selection"] button[aria-label^="Text style: "]');
const pixels = `${style}?.querySelector('[data-text-size-number]')`;
const note = { type: 'note', x: 0, y: 0, w: 320, h: 190, color: 'blue', tilt: 0 };
const table = {
  type: 'table', x: 0, y: 0, head: true, color: 'white', rowH: 60,
  cols: { left: { at: 1, w: 140 }, right: { at: 2, w: 140 } },
  rows: {
    label: { at: 1, left: 'Trail', right: 'Distance' },
    short: { at: 2, left: 'Ridge', right: '1,25' },
    long: { at: 3, left: 'Valley', right: '2,75' },
  },
};
const mac = process.platform === 'darwin';
const mod = mac ? { meta: true } : { ctrl: true };
const shot = screenshots();

describe('whiteboard text and tables', { skip: skipFor('whiteboard') || browserOff || !findChrome() }, () => {
  let run, browser;
  before(async () => {
    run = cli(install(typePath('whiteboard')).dir, { HOME: tmpDir('writing-home'), OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('writing-state') });
    browser = await launch({ width: 1240, height: 840 });
    await browser.downloadsTo(tmpDir('writing-downloads'));
  });
  after(async () => {
    await browser?.close();
    removeTmp();
  });

  async function open(t, content, { touch = false, exportFiles = false } = {}) {
    const dir = tmpDir('writing-board');
    const file = path.join(dir, 'db/elements/card.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.mkdirSync(path.join(dir, 'db/board'));
    fs.writeFileSync(path.join(dir, 'db/board/meta.json'), JSON.stringify({ v: 1, title: 'Trail map', order: ['card'] }));
    fs.writeFileSync(file, JSON.stringify(content));
    const { url } = await run.json(['open', dir, '--type', 'whiteboard', '--json']);
    let page;
    t.after(async () => {
      await page?.close();
      await run.run(['stop', dir]);
    });
    const ready = boardShown(query('#wb-card'));
    const entry = new URL(url);
    if (exportFiles) entry.searchParams.set('open_artifacts_bench', '1');
    page = touch ? await browser.load('about:blank') : await browser.load(entry.href, { ready });
    if (touch) {
      await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, mobile: true, deviceScaleFactor: 2 });
      await page.cdp('Page.navigate', { url: entry.href });
      assert.ok(await page.waitFor(`${ready} && matchMedia('(pointer: coarse)').matches`, 5000));
    }
    const read = entry => JSON.parse(fs.readFileSync(entry, 'utf8'));
    const items = () => fs.readdirSync(path.dirname(file)).filter(name => name.endsWith('.json')).map(name => read(path.join(path.dirname(file), name)));
    return { page, saved: () => read(file), items };
  }

  async function select(page) {
    await clickOn(page, query('#wb-card'));
    assert.ok(await page.waitFor(`${style} && document.activeElement?.classList.contains('wb-surface')`, 4000));
  }

  async function typeInto(page) {
    await select(page);
    await page.press('Enter');
    assert.ok(await page.waitFor(`${edit} && document.activeElement === ${edit}`, 4000));
  }

  it('starts a composition on the selected note and keeps both find fields ready for Go', async t => {
    const { page, saved } = await open(t, { ...note, text: 'Trip ' });
    await select(page);
    await page.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Unidentified', windowsVirtualKeyCode: 229 });
    assert.ok(await page.waitFor(`${edit} && document.activeElement === ${edit}`, 2500));
    await page.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Unidentified', windowsVirtualKeyCode: 229 });
    await page.typeIme('\uad11\uc8fc');
    await page.press('Escape');
    assert.ok(await until(() => saved().text.includes('\uad11\uc8fc')));
    await page.press('h', { ...mod, shift: mac });
    const field = query('.wb-find-bar input');
    const replacement = query('.wb-find-bar input[aria-label="Replace with"]');
    assert.ok(await page.waitFor(`${field}?.enterKeyHint === 'go' && ${replacement}?.enterKeyHint === 'go' && document.activeElement === ${field}`, 4000));
    await page.typeIme('\uad11\uc8fc');
    await page.press('Enter');
    const count = query('.wb-find-bar span[aria-hidden="true"]');
    assert.ok(await page.waitFor(`${field}.value === '\uad11\uc8fc' && document.activeElement === ${field} && ${count}?.textContent.endsWith('/1')`, 3000));
    await shot(page, 'whiteboard-find-words.png');
    assert.deepEqual(page.problems, []);
  });

  it('increases 8px text by one and adds a gutter only when the style list scrolls', async t => {
    const { page, saved } = await open(t, { ...note, size: 8, text: 'Trailhead' });
    await typeInto(page);
    await page.press('.', { ...mod, shift: true });
    assert.ok(await until(() => saved().size === 9), 'text size steps up to 9');
    await page.press('Escape');
    assert.ok(await page.waitFor(`${pixels}?.textContent.trim() === '9'`, 3000));
    await clickInside(page, style, `${pixels}.previousElementSibling`);
    const list = query('[role="dialog"] [role="group"][aria-label="Text size"]');
    const spacing = node => `((s) => [s.marginBottom, s.paddingBottom])(getComputedStyle(${node}))`;
    assert.ok(await page.waitFor(`${list}?.clientHeight > 0`, 3000));
    assert.deepEqual(await page.evaluate(spacing(list)), ['0px', '0px']);
    await page.evaluate(`${list}.style.setProperty('--available-height', '122px')`);
    assert.ok(await page.waitFor(`${list}.hasAttribute('data-cut') && ${list}.scrollHeight > ${list}.clientHeight`, 2500));
    assert.deepEqual(await page.evaluate(spacing(list)), ['-6px', '6px']);
    await page.evaluate(`${list}.scrollTop = ${list}.scrollHeight`);
    await shot(page, 'whiteboard-style-gutter.png');
    await page.press('Escape');
    await clickInside(page, style, pixels);
    const sizes = query('[role="dialog"] [aria-label="Common sizes"]');
    assert.ok(await page.waitFor(`${sizes}?.clientHeight > 0 && getComputedStyle(${sizes}.closest('[role="dialog"]')).opacity === '1'`, 3000));
    assert.deepEqual(await page.evaluate(spacing(sizes)), ['-6px', '6px']);
    await shot(page, 'whiteboard-size-gutter.png');
    assert.deepEqual(page.problems, []);
  });

  it('preserves a backward selection that starts with inline code when adding bold', async t => {
    const { page, saved } = await open(t, { ...note, text: '`km` northern path' });
    await typeInto(page);
    const direction = `(() => { const s = getSelection(); const r = s.getRangeAt(0); return s.anchorNode === r.endContainer && s.anchorOffset === r.endOffset; })()`;
    await page.evaluate(`(() => {
      const root = ${edit};
      const line = root.querySelector('code').parentElement;
      const block = line.closest('div, li, p');
      getSelection().setBaseAndExtent(block, block.childNodes.length, block, 0);
    })()`);
    assert.equal(await page.evaluate(direction), true);
    await page.press('b', mod);
    assert.ok(await page.waitFor(`${edit}.querySelector('b, strong')?.textContent.includes('northern')`, 2500));
    assert.equal(await page.evaluate(direction), true);
    assert.equal(await page.evaluate('getSelection().toString().replaceAll("\\u200b", "")'), 'km northern path');
    await shot(page, 'whiteboard-code-selection.png');
    await page.press('Escape');
    assert.ok(await until(() => saved().text.includes('**northern path**')), saved().text);
    assert.deepEqual(page.problems, []);
  });

  it('puts dropped words after a code span and ignores an empty drop', async t => {
    const { page, saved } = await open(t, { ...note, text: 'North `gate` closed' });
    await typeInto(page);
    const drop = words => page.evaluate(`(() => {
      const field = ${edit};
      const mark = field.querySelector('code');
      const r = mark.getBoundingClientRect();
      const dt = new DataTransfer();
      dt.setData('text/plain', ${JSON.stringify(words)});
      const event = new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 });
      return !mark.dispatchEvent(event);
    })()`);
    assert.equal(await drop(''), true);
    assert.equal(await drop(' remains'), true);
    assert.ok(await page.waitFor(`${edit}.textContent.replaceAll('\\u200b','') === 'North gate remains closed'`, 3000));
    await page.press('Escape');
    assert.ok(await until(() => saved().text === 'North `gate` remains closed'), saved().text);
    assert.deepEqual(page.problems, []);
  });

  it('announces a complete typed URL locally before converting it to a link', async t => {
    const { page } = await open(t, { ...note, text: 'Walk' });
    await typeInto(page);
    await page.evaluate(`(() => {
      const field = ${edit};
      getSelection().selectAllChildren(field);
      getSelection().collapseToEnd();
      field.addEventListener('before-auto-link', e => {
        field.dataset.atLink = JSON.stringify([e.bubbles, !!field.querySelector('a'), getSelection().isCollapsed]);
      });
      field.parentElement.addEventListener('before-auto-link', () => { field.dataset.bubbled = 'yes'; });
    })()`);
    await page.type(' along ');
    assert.equal(await page.evaluate(`${edit}.dataset.atLink ?? ''`), '');
    await page.type('https://example.org/road ');
    assert.ok(await page.waitFor(`${edit}.querySelector('a')?.textContent.includes('road')`, 3000));
    assert.deepEqual(await page.evaluate(`JSON.parse(${edit}.dataset.atLink)`), [false, false, true]);
    assert.equal(await page.evaluate(`${edit}.dataset.bubbled ?? ''`), '');
    assert.deepEqual(page.problems, []);
  });

  it('keeps stars in pasted paths and code and makes links with parentheses clickable', async t => {
    const { page, saved } = await open(t, { ...note, text: 'Map' });
    await typeInto(page);
    const line = '/trails/*/*.svg **north** `a*b` [hill](https://example.org/rise(via))';
    await page.evaluate(`(() => {
      const field = ${edit};
      getSelection().selectAllChildren(field);
      const transfer = new DataTransfer();
      transfer.setData('text/plain', ${JSON.stringify(line)});
      field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, cancelable: true, bubbles: true }));
    })()`);
    assert.ok(await page.waitFor(`${edit}.querySelector('a')?.dataset.href === 'https://example.org/rise%28via%29'`, 3000));
    assert.equal(await page.evaluate(`${edit}.querySelector('b, strong')?.textContent`), 'north');
    assert.equal(await page.evaluate(`${edit}.textContent.replaceAll('\\u200b', '')`), '/trails/*/*.svg north a*b hill');
    await page.press('Escape');
    assert.ok(await until(() => saved().text.includes('**north**') && saved().text.includes('rise%28via%29')), saved().text);
    assert.equal(await page.evaluate(`${query('#wb-card a.wb-text-link')}?.href`), 'https://example.org/rise%28via%29');
    assert.deepEqual(page.problems, []);
  });

  it('draws a table to the dragged height and starts typing in the first cell', async t => {
    const { page, items } = await open(t, { ...note, text: 'Hike' });
    await clickOn(page, query('button[aria-label="More shapes"]'));
    const tableButton = query('[role="dialog"] button[aria-label="Table"]');
    assert.ok(await page.waitFor(tableButton, 3000));
    await clickOn(page, tableButton);
    assert.ok(await page.waitFor(query('.wb-tool-table'), 3000));
    await page.dragMouse([410, 590], [80, 320]);
    const cell = query('.wb-table-frame tr:first-child > :first-child');
    assert.ok(await page.waitFor(`${cell}?.contains(document.activeElement)`, 3000));
    await page.type('Town');
    await page.press('Escape');
    const drawn = () => items().find(item => item.type === 'table');
    assert.ok(await until(() => JSON.stringify(drawn()?.rows ?? {}).includes('Town')));
    assert.equal(drawn().rowH, 90);
    assert.deepEqual(Object.values(drawn().cols).map(col => col.w), [110, 110, 110]);
    await shot(page, 'whiteboard-drawn-table.png');
    assert.deepEqual(page.problems, []);
  });

  it('resizes every row from the bottom edge and restores the prior height on undo', async t => {
    const { page, saved } = await open(t, table);
    await clickOn(page, query('[data-wb-row=short][data-wb-col=left]'));
    const grip = query('.wb-handle[data-handle="s"]');
    assert.ok(await page.waitFor(grip, 3500));
    const from = await stillAt(page, center(grip));
    await page.dragMouse(from, [from[0], from[1] + 96]);
    assert.ok(await until(() => saved().rowH > 65), JSON.stringify(saved()));
    const height = saved().rowH;
    const rows = `[...document.querySelectorAll('#wb-card tr')].map(row => row.offsetHeight)`;
    assert.deepEqual(await page.evaluate(rows), Array(3).fill(Math.round(height)));
    await shot(page, 'whiteboard-tall-rows.png');
    await page.press('z', mod);
    assert.ok(await until(() => saved().rowH === 60));
    assert.deepEqual(await page.evaluate(rows), [60, 60, 60]);
    assert.deepEqual(page.problems, []);
  });

  it('exports fractional row heights and paints the matching grid lines in the PNG', async t => {
    const { page } = await open(t, { ...table, rowH: 74.5 }, { exportFiles: true });
    const board = 'window.__openArtifactsWhiteboard';
    assert.ok(await page.waitFor(board, 3000));
    const file = JSON.parse(await page.evaluate(`${board}.boardFile()`));
    const grid = file.items.find(item => item.type === 'table');
    assert.deepEqual(grid.heights, [74.5, 74.5, 74.5]);
    assert.equal(grid.h, 223.5);
    const lines = await page.evaluate(`(async () => {
      const png = new Image();
      png.src = 'data:image/png;base64,' + await ${board}.picture('png');
      await png.decode();
      const ctx = new OffscreenCanvas(png.width, png.height).getContext('2d');
      ctx.drawImage(png, 0, 0);
      const strip = ctx.getImageData(png.width / 2 - 50, 0, 1, png.height).data;
      const edges = [];
      for (let y = 1; y < png.height; y++) {
        if (strip[4 * y] <= 232 && strip[4 * y - 4] > 232) edges.push(y);
      }
      return edges.slice(-3);
    })()`);
    assert.equal(lines.length, 3);
    assert.deepEqual([lines[1] - lines[0], lines[2] - lines[1]], [149, 149]);
    assert.deepEqual(page.problems, []);
  });

  it('keeps the touched line handles after lifting a finger and opens the row menu without typing', async t => {
    const { page } = await open(t, { ...table, cols: { ...table.cols, extra: { at: 3, w: 140 } } }, { touch: true });
    const tap = async target => {
      const [x, y] = await stillAt(page, center(target));
      await page.cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await page.cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    const rowHandle = query('[data-testid=table-row-handle]');
    const columnHandle = query('[data-testid=table-column-handle]');
    const cell = query('[data-wb-row=short][data-wb-col=right]');
    await tap(cell);
    assert.ok(await page.waitFor(`${rowHandle} && ${columnHandle} && !${edit}`, 4000), 'both grips stay visible');
    const [x, y] = await stillAt(page, center(cell));
    assert.ok(Math.abs((await page.evaluate(center(rowHandle)))[1] - y) < 2, 'row grip is beside the tapped cell');
    assert.ok(Math.abs((await page.evaluate(center(columnHandle)))[0] - x) < 2, 'column grip is above the tapped cell');
    await shot(page, 'whiteboard-touch-lines.png');
    const hit = grip => page.evaluate(`${grip}.contains(document.elementFromPoint(...${center(grip)}))`);
    assert.ok(await hit(rowHandle));
    assert.ok(await hit(columnHandle));
    await tap(rowHandle);
    assert.ok(await page.waitFor(`${query('[role="menu"] [role^="menuitem"]')} && !${edit}`, 4000));
    assert.deepEqual(page.problems, []);
  });

  it('shades a column of decimal fractions and pastes multiline cells into the table', async t => {
    const { page, saved } = await open(t, { ...table, heat: { cols: { right: 'green' } } });
    const left = query('[data-wb-row=short][data-wb-col=left]');
    const tint = row => `${query(`[data-wb-row=${row}][data-wb-col=right]`)}.dataset.wbTint`;
    const shades = await page.evaluate(`[${tint('short')}, ${tint('long')}]`);
    assert.ok(shades.every(Boolean));
    assert.notEqual(...shades);
    await page.clickTimes(...await stillAt(page, center(left)), 2);
    assert.ok(await page.waitFor(`${left}.contains(document.activeElement)`, 3000));
    await page.evaluate(`(() => {
      const transfer = new DataTransfer();
      transfer.setData('text/plain', 'Blue\\nLake\\t6,0');
      transfer.setData('text/html', '<table><tr><td>Blue<br>Lake</td><td>6,0</td></tr></table>');
      document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
    })()`);
    assert.ok(await until(() => saved().rows.short.left === 'Blue\nLake' && saved().rows.short.right === '6,0'), JSON.stringify(saved()));
    assert.equal(saved().rows.long.left, 'Valley');
    assert.deepEqual(page.problems, []);
  });
});
