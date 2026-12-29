// Direct manipulation, paste and keyboard focus in the Design editor.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { launch } from './lib/browser.mjs';
import { chromeSkip, clickOn, textIn } from './lib/editor.mjs';
import { cli } from './lib/cli.mjs';
import { copyFixture, install, removeTmp, skipFor, tmpDir, typePath } from './lib/target.mjs';
import { png, until } from './lib/http.mjs';

const wait = { timeout: 60_000 };
const modifier = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
const frame = `document.querySelector('iframe[data-board="Main.dc.html"]')`;
const inside = selector => `${frame}?.contentDocument?.querySelector(${JSON.stringify(selector)})`;
const panel = `document.querySelector('[data-properties-panel]')`;
const template = `<x-dc><helmet><style>body {margin:0}</style></helmet>
  <div style="position:relative; width:880px; height:560px; background:white">
    <div id="box" style="position:absolute; left:10%; top:80px; width:100px; height:80px; background:#2543ad"></div>
    <div id="first-chip" style="position:absolute;left:300.1px;top:80px;width:40px;height:60px;background:#4659ac"></div>
    <div id="last-chip" style="position:absolute;left:382.65px;top:80px;width:39.2px;height:60px;background:#4659ac"></div>
    <p id="words" style="position:absolute; left:50px; top:215px; margin:0; font-size:30px">Blue water</p>
    <p id="flow" style="margin:0;line-height:24px">First row</p>
    <p id="following" style="margin:0;line-height:24px">Following row</p>
    <p id="other" style="position:absolute; left:50px; top:325px; width:100px; height:28px; margin:0; font-size:2.75px">Other</p>
  </div></x-dc>`;

describe('design editor input and focus', { skip: skipFor('design') || chromeSkip() }, () => {
  let browser, commands;
  before(async () => {
    const { dir } = install(typePath('design'), 'design-input');
    commands = cli(dir, {
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('design-input-server'),
      HOME: tmpDir('design-input-home'),
      OPEN_ARTIFACTS_USER: 'E2E',
    });
    browser = await launch();
  });
  after(async () => {
    await browser?.close();
    await commands?.run(['stop']).catch(() => {});
    removeTmp();
  });

  async function check(run, content = template) {
    const root = path.join(tmpDir('input-board'), 'artifact');
    copyFixture('design', root);
    const file = path.join(root, 'project/Main.dc.html');
    const read = () => fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, read().replace(/<x-dc>[\s\S]*?<\/x-dc>/, () => content)
      .replace('"accent":', '"title":{"editor":"text","default":"Draft"},"accent":'));
    const { url } = await commands.json(['open', root, '--json']);
    const page = await browser.load(new URL('index.html', url).href, { ready: inside('#box'), settle: 650 });
    const center = selector => page.evaluate(`(() => {
      const frame = ${frame}, box = frame.getBoundingClientRect();
      const node = ${inside(selector)}.getBoundingClientRect(), zoom = box.width / frame.offsetWidth;
      return [box.x + (node.x + node.width / 2) * zoom, box.y + (node.y + node.height / 2) * zoom];
    })()`);
    const choose = async selector => {
      await page.click(...await center(selector), modifier);
      assert.ok(await page.waitFor(`document.querySelector('[data-selection-bar]')`, 4000), 'a layer is selected');
    };
    const properties = async () => {
      if (!await page.evaluate(`Boolean(${panel})`)) await clickOn(page, `document.querySelector('[data-selection-bar] button[aria-label="Properties"]')`);
      assert.ok(await page.waitFor(`${panel}?.querySelector('[role=treeitem]')`, 4000), 'the layer tree opened');
    };
    try {
      const canvas = () => JSON.parse(fs.readFileSync(path.join(root, 'project/canvas.json'), 'utf8'));
      await run({ page, read, choose, center, properties, canvas });
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  }

  it('toggles opacity, resolves a percentage before moving and writes a full-width length', wait, () => check(async ({ page, choose, read, properties }) => {
    await choose('#box');
    await page.type('6');
    assert.ok(await page.waitFor(`${inside('#box')}.style.opacity === '0.6'`, 4000), 'digit six sets the opacity');
    await page.press('0');
    assert.ok(await page.waitFor(`${inside('#box')}.style.opacity === '0'`, 4000), 'first zero hides the box');
    await page.press('0');
    assert.ok(await page.waitFor(`Number(${inside('#box')}.style.opacity || '1') === 1`, 4000), 'second zero restores it');
    await page.press('ArrowRight');
    assert.ok(await page.waitFor(`${inside('#box')}.style.left === '89px'`, 4000), '10% of 880 plus one pixel');
    await properties();
    const left = `${panel}.querySelector('input[aria-label="left"]')`;
    await page.evaluate(`${left}.focus(); ${left}.select()`);
    await page.type('\uff11\uff12,\uff16');
    await page.press('Enter');
    assert.ok(await until(() => /left:\s*12\.6px/.test(read()), 8000), read());
  }));

  it('contains the right edge of a child after rounding the offsets in a group', wait, () => check(async ({ page, choose, center, read }) => {
    await choose('#first-chip');
    await page.click(...await center('#last-chip'), { ...modifier, shift: true });
    await page.press('g', modifier);
    assert.ok(await page.waitFor(`${inside('#last-chip')}?.parentElement.style.width === '123px'`, 4000), read());
    assert.equal(await page.evaluate(`${inside('#last-chip')}.style.left`), '83px');
  }));

  it('finishes a drag once when a move arrives with no pressed buttons', wait, () => check(async ({ page, choose, center, read }) => {
    await choose('#box');
    const [x, y] = await center('#box');
    const move = (offset, buttons) => page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + offset, y, button: 'left', buttons });
    await page.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, x, y, clickCount: 1 });
    await move(37, 1);
    await page.evaluate(`(() => {
      const canvas = document.querySelector('[data-canvas-surface]');
      canvas.dispatchEvent(new PointerEvent('pointermove', {
        pointerId: 1, pointerType: 'mouse', view: window, buttons: 0, clientX: ${x + 43}, clientY: ${y}, bubbles: true,
      }));
    })()`);
    await page.press('a');
    await page.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, x: x + 150, y, clickCount: 1 });
    assert.ok(await page.waitFor(`${inside('#box')}.style.left.endsWith('px')`, 4000), read());
    const left = await page.evaluate(`parseFloat(${inside('#box')}.style.left)`);
    assert.ok(left > 94 && left < 190, 'the released point did not extend the drag to ' + left);
    await page.press('z', modifier);
    assert.ok(await page.waitFor(`${inside('#box')}.style.left === '10%'`), read());
  }));

  it('moves a positioned layer and a normal sibling in one undo step', wait, () => check(async ({ page, choose, center, read }) => {
    await choose('#box');
    await page.click(...await center('#flow'), { ...modifier, shift: true });
    assert.ok(await page.waitFor(`document.body.textContent.includes('2 layers selected in artboard')`, 4000), 'the announcement identifies the artboard');
    await page.press('ArrowRight');
    const moved = `${inside('#box')}.style.left === '89px' && ${inside('#following')}.nextElementSibling?.id === 'flow'`;
    assert.ok(await page.waitFor(moved, 4000), read());
    await page.press('z', modifier);
    assert.ok(await page.waitFor(`${inside('#box')}.style.left === '10%' && ${inside('#flow')}.nextElementSibling?.id === 'following'`), read());
  }));

  it('switches out of an open drawing toolbar and preserves a single row at narrow widths', wait, () => check(async ({ page, choose }) => {
    await page.press('l', { shift: true });
    const option = `document.querySelector('[role=toolbar][aria-label="Shapes and lines"] button')`;
    assert.ok(await page.waitFor(option, 4000), 'a drawing toolbar opened');
    await page.evaluate(`${option}.focus()`);
    await page.press('v');
    assert.ok(await page.waitFor(`!${option} && document.querySelector('[aria-label="Select"][aria-pressed=true]')`), 'Select closed the drawing options');
    await choose('#words');
    const bar = `document.querySelector('[data-selection-bar] [role=toolbar]')`;
    const original = await page.evaluate(`${bar}.offsetHeight`);
    assert.ok(original > 0);
    for (const width of [900, 768, 600, 599, 390, 320, 1440]) {
      await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 840, mobile: false, deviceScaleFactor: 1 });
      assert.ok(await page.waitFor(`innerWidth === ${width} && ${bar}?.offsetWidth <= innerWidth && ${bar}.offsetHeight === ${original}`, 4000), 'one row at ' + width);
      if (width === 320 || width === 1440) {
        assert.ok(await page.waitFor(`${bar}.hasAttribute('data-folded') === ${width === 320}`), 'fold status at ' + width);
      }
    }
    assert.equal(await page.evaluate(`${bar}.querySelectorAll('button[aria-label="Properties"]').length`), 1);
  }));

  it('steps tiny type by whole pixels before reaching the first preset', wait, () => check(async ({ page, choose }) => {
    await choose('#other');
    await page.press('.', { ...modifier, shift: true });
    assert.ok(await page.waitFor(`${inside('#other')}.style.fontSize === '3px'`), 'a fractional size below the presets rounds up');
    await page.press(',', { ...modifier, shift: true });
    assert.ok(await page.waitFor(`${inside('#other')}.style.fontSize === '2px'`), 'decrease by one pixel');
  }));

  it('keeps a multiline property focused and saves the draft when leaving its panel', wait, () => check(async ({ page, read }) => {
    await page.evaluate(`document.querySelector('[data-board-title="Main.dc.html"] [data-board-action=tweaks]').click()`);
    const field = `${panel}?.querySelector('[data-inspector-words][aria-label=title]')`;
    assert.ok(await page.waitFor(field, 5000), 'a text property was declared');
    await page.evaluate(`${field}.focus(); ${field}.select()`);
    await page.press('Backspace');
    assert.deepEqual(await page.evaluate(`[${field}.value, ${field}.placeholder]`), ['', 'Draft']);
    await page.evaluate(`(() => {
      const input = ${field};
      input.focus(); input.select();
      const data = new DataTransfer();
      data.setData('text/plain', 'alpha\\nbeta');
      input.dispatchEvent(new ClipboardEvent('paste', {clipboardData: data, bubbles: true, cancelable: true}));
    })()`);
    assert.ok(await page.waitFor(`${field}?.tagName === 'TEXTAREA' && document.activeElement === ${field}`), 'the replacement kept focus');
    assert.deepEqual(await page.evaluate(`[${field}.selectionStart, ${field}.selectionEnd]`), [10, 10]);
    await page.evaluate(`${panel}.querySelector('[aria-label="Close panel"]').click()`);
    assert.ok(await until(() => read().includes('alpha\\nbeta'), 10000), read());
  }));

  it('keeps code, escaped separators and newlines in pasted tables', wait, () => check(async ({ page, choose, read }) => {
    await choose('#words');
    const paste = (text, html = '') => page.evaluate(`(() => {
      const data = new DataTransfer();
      data.setData('text/plain', ${JSON.stringify(text)});
      data.setData('text/html', ${JSON.stringify(html)});
      document.body.dispatchEvent(new ClipboardEvent('paste', {clipboardData:data, bubbles:true, cancelable:true}));
    })()`);
    await paste('|Names|Sample|\n|---|---|\n|a\\|b|`*code*`<br>tail|');
    assert.ok(await until(() => read().includes('<td>a|b</td>') && read().includes('<code>*code*</code><br>tail'), 8000), read());
    await choose('#other');
    await paste('A\tB\nx\nz\ty', '<table><tr><td>A</td><td>B</td></tr><tr><td>x<br>z</td><td>&eacute;<sup>2</sup></td></tr></table>');
    assert.ok(await until(() => read().includes('x<br>z') && read().includes('\u00e9<sup>2</sup>'), 8000), read());
  }));

  it('gets back to an edited paragraph after the page is hidden and shown', wait, () => check(async ({ page, read, center }) => {
    const editing = inside('#words[contenteditable="true"]');
    await page.clickTimes(...await center('#words'), 2);
    assert.ok(await page.waitFor(editing), 'editing started');
    await page.type('Harbor');
    const visible = hidden => page.evaluate(`(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: ${hidden} });
      document.dispatchEvent(new Event('visibilitychange'));
    })()`);
    await visible(true);
    assert.ok(await until(() => read().includes('Harbor'), 6000), read());
    assert.equal(await page.evaluate(`Boolean(${editing})`), false);
    await visible(false);
    assert.ok(await page.waitFor(editing, 5000), 'the same paragraph was reopened');
    await page.type(' lights');
    await page.press('Escape');
    assert.ok(await until(() => read().includes('Harbor lights'), 6000), read());
  }));

  it('keeps the edited words and inserts the uploaded pictures together in order', wait, () => check(async ({ page, read, center }) => {
    await page.clickTimes(...await center('#words'), 2);
    assert.ok(await page.waitFor(inside('#words[contenteditable="true"]')));
    await page.type('Harbor');
    await page.evaluate(`(async () => {
      const doc = ${frame}.contentDocument;
      const p = doc.getElementById('words');
      const bitmap = document.createElement('canvas');
      bitmap.height = 24;
      const data = new DataTransfer();
      for (const [name, width] of [['one.png', 48], ['two.png', 32]]) {
        bitmap.width = width;
        const image = await new Promise(done => bitmap.toBlob(done, 'image/png'));
        data.items.add(new File([image], name, {type:'image/png'}));
      }
      p.dispatchEvent(new ClipboardEvent('paste', {clipboardData:data, bubbles:true, cancelable:true}));
    })()`);
    const order = /id="words"[^>]*>[^<]*Harbor[^<]*<\/p>\s*<img [^>]*width:48px[^>]*>\s*<img [^>]*width:32px[^>]*>/;
    assert.ok(await until(() => order.test(read()), 12000), read());
    assert.doesNotMatch(read(), /<img [^>]*\balt=/, 'the file names are not descriptions');
    const pair = `[...${frame}.contentDocument.querySelectorAll('#words + img, #words + img + img')]`;
    assert.ok(await page.waitFor(`${pair}.every(image => image.naturalWidth > 0) && ${pair}.length === 2`, 5000));
    assert.deepEqual(await page.evaluate(`${pair}.map(image => image.naturalWidth)`), [48, 32]);
  }));

  it('keeps an authored description when the replacement is a bare file', wait, () => check(async ({ page, read, center }) => {
    const point = await center('#bridge');
    await page.click(...point);
    await page.rightClick(...point);
    await clickOn(page, `[...document.querySelectorAll('[role=menuitem]')].find(row => row.textContent.trim().startsWith('Paste to replace'))`);
    assert.ok(await page.waitFor(textIn('to replace what\u2019s selected.'), 3500));
    assert.ok(await page.waitFor('!document.querySelector("[role=menu]")'));
    await page.evaluate(`(() => {
      const data = new DataTransfer();
      const bytes = Uint8Array.from(atob('${png([14, 152, 74]).toString('base64')}'), char => char.charCodeAt(0));
      data.items.add(new File([bytes], 'new-photo-of-harbor.png', {type: 'image/png'}));
      data.setData('text/plain', 'new-photo-of-harbor.png');
      document.body.dispatchEvent(new ClipboardEvent('paste', {clipboardData: data, bubbles: true, cancelable: true}));
    })()`);
    assert.ok(await until(() => !read().includes('data:image/png'), 8000), read());
    assert.match(read(), /<img [^>]*alt="Canal bridge"/);
    assert.doesNotMatch(read(), /new[- ]photo/);
  }, `<x-dc><div id="box" style="width:880px;height:560px;padding:40px">
    <img id="bridge" src="data:image/png;base64,${png([7, 40, 152]).toString('base64')}" width="180" height="120" alt="Canal bridge">
  </div></x-dc>`));

  it('typing resumes in the paragraph after setting a link', wait, () => check(async ({ page, read, center }) => {
    await page.clickTimes(...await center('#words'), 2);
    assert.ok(await page.waitFor(inside('#words[contenteditable="true"]')));
    await page.evaluate(`(() => {
      const doc = ${frame}.contentDocument;
      const p = doc.getElementById('words');
      const range = doc.createRange();
      range.selectNodeContents(p);
      const selected = doc.getSelection();
      selected.removeAllRanges(); selected.addRange(range);
      const data = new DataTransfer();
      data.setData('text/plain', 'https://harbor.test/');
      p.dispatchEvent(new ClipboardEvent('paste', {clipboardData:data, bubbles:true, cancelable:true}));
    })()`);
    await page.press('Escape');
    assert.ok(await until(() => read().includes('href="https://harbor.test/"'), 7000), read());
    await page.type('!');
    assert.ok(await page.waitFor(inside('#words[contenteditable="true"]'), 4000), 'the paragraph takes the next keystroke');
    await page.press('Escape');
    assert.ok(await until(() => read().includes('Blue water</a>!'), 7000), read());
  }));

  it('restores a deleted focused layer on undo, and leaves inputs in charge of digits', wait, () => check(async ({ page, choose, properties, read }) => {
    await choose('#box');
    await properties();
    const selected = `${panel}.querySelector('[role=treeitem][aria-selected=true][data-outline-tid]')`;
    assert.ok(await page.waitFor(selected, 4000), 'the selected layer has a row');
    const key = await page.evaluate(`(() => { const row = ${selected}; row.focus(); return row.dataset.rowKey; })()`);
    await page.type('4');
    assert.equal(await page.evaluate(`${inside('#box')}.style.opacity`), '');
    await page.press('Delete');
    assert.ok(await until(() => !read().includes('id="box"'), 7000), read());
    assert.ok(await page.waitFor(`document.activeElement?.matches('[role=treeitem]')`, 3000), 'the tree retained focus');
    await page.press('z', modifier);
    assert.ok(await page.waitFor(`${inside('#box')} && document.activeElement.dataset.rowKey === ${JSON.stringify(key)}`, 4000),
      'expected ' + key + ', got ' + await page.evaluate('document.activeElement.outerHTML.slice(0, 300)'));
  }));

  it('retains the backward selection while formatting mixed direction text in a note', wait, () => check(async ({ page }) => {
    await page.press('s');
    await page.click(86, 356);
    const field = `document.querySelector('textarea[aria-label="Edit note text"]')`;
    assert.ok(await page.waitFor(`${field} && document.activeElement === ${field}`, 5000), 'the sticky took focus');
    await page.evaluate(`(() => {
      const area = ${field};
      area.focus();
      document.execCommand('insertText', false, '\u05d0\u05d1 23\\nSea');
      area.setSelectionRange(0, 2, 'backward');
      area.dispatchEvent(new Event('select', {bubbles:true}));
    })()`);
    await clickOn(page, `document.querySelector('[data-note-typing-strip] button[aria-label="Bold"]')`);
    assert.ok(await page.waitFor(`${field}.value.startsWith('**\u05d0\u05d1**') && ${field}.selectionDirection === 'backward'`, 5000),
      JSON.stringify(await page.evaluate(`[${field}?.value, ${field}?.selectionDirection]`)));
    await page.press('Escape');
  }));

  it('drops text into a sticky note without turning a skipped number into the next number', wait, () => check(async ({ page, canvas }) => {
    await page.press('s');
    await page.click(86, 356);
    const field = `document.querySelector('textarea[aria-label="Edit note text"]')`;
    assert.ok(await page.waitFor(`${field} && document.activeElement === ${field}`, 5000), 'an editable sticky was added');
    await page.evaluate(`(() => {
      const area = ${field};
      const at = area.getBoundingClientRect();
      const data = new DataTransfer();
      data.setData('text/plain', '1. One\\n3. Three');
      area.dispatchEvent(new DragEvent('drop', { dataTransfer:data, clientX:at.left + 2, clientY:at.top + 3, bubbles:true, cancelable:true }));
    })()`);
    assert.ok(await page.waitFor(`${field}.selectionStart === 15 && document.activeElement === ${field}`, 4000), 'the cursor follows the drop');
    await page.press('Escape');
    assert.ok(await until(() => Object.values(canvas().notes).some(note => note.text === '1\\. One\n3\\. Three'), 7000), JSON.stringify(canvas().notes));
  }));

  it('does not write on a scrolling or cancelled slider contact and applies a track tap on release', wait, () => check(async ({ page, choose, properties }) => {
    await choose('#box');
    await properties();
    const slider = `${panel}.querySelector('.design-slider-track')`;
    assert.ok(await page.waitFor(slider), 'the opacity slider is visible');
    const emit = (type, offsets = [0, 0]) => page.evaluate(`(() => {
      const track = ${slider};
      track.scrollIntoView({block:'center'});
      const rect = track.getBoundingClientRect();
      track.dispatchEvent(new PointerEvent('${type}', {
        pointerId: 81, pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true,
        clientX: rect.left + rect.width * 0.4 + ${offsets[0]}, clientY: rect.top + ${offsets[1]},
      }));
    })()`);
    for (const end of ['pointerup', 'pointercancel']) {
      await emit('pointerdown');
      await emit('pointermove', end === 'pointerup' ? [4, 23] : [24, 0]);
      await emit(end);
      assert.equal(await page.evaluate(`${inside('#box')}.style.opacity`), '');
    }
    await emit('pointerdown');
    assert.equal(await page.evaluate(`${inside('#box')}.style.opacity`), '');
    await emit('pointerup');
    assert.ok(await page.waitFor(`Number(${inside('#box')}.style.opacity) > 0.2 && Number(${inside('#box')}.style.opacity) < 0.6`));
  }));
});
