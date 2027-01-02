import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { boardShown, clickOn, settledMiddleOf } from './lib/editor.mjs';
import { png, until } from './lib/http.mjs';
import { browserOff, install, removeTmp, skipFor, tmpDir, typePath } from './lib/target.mjs';
import { openWhiteboard } from './lib/whiteboard.mjs';

const shot = screenshots();
const primary = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
const slot = { type: 'shape', kind: 'rect', text: '', color: 'yellow', x: 40, y: 60, w: 180, h: 120 };
const blue = { ...slot, kind: 'rounded', color: 'blue', x: 415, y: 240 };
const replaceItem = `[...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.includes('Paste to replace'))`;
const undo = page => page.press('z', primary);
const redo = page => page.press('z', { ...primary, shift: true });
const choose = (page, id) => clickOn(page, query('#wb-' + id));
const copy = page => page.evaluate(`(() => {
  const event = new ClipboardEvent('copy', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
  document.activeElement.dispatchEvent(event);
  return event.defaultPrevented;
})()`);
const rightClick = async (p, id) => {
  const at = await settledMiddleOf(p, query('#wb-' + id));
  await p.rightClick(at.x, at.y);
  assert.ok(await p.waitFor(replaceItem, 4000), 'the selection menu offers replacement');
};
const data = (folder, id) => {
  const file = path.join(folder, 'db/elements', id + '.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : undefined;
};

describe('whiteboard selection and in-place editing', { skip: skipFor('whiteboard') || browserOff || !findChrome(), timeout: 120000 }, () => {
  let browser, run;
  before(async () => {
    const { dir } = install(typePath('whiteboard'));
    run = cli(dir, { HOME: tmpDir('wb-copy-home'), OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('wb-copy-state') });
    browser = await launch({ width: 1200, height: 800 });
  });
  after(async () => {
    await browser?.close();
    removeTmp();
  });
  const open = (t, items, options) => openWhiteboard(browser, run, t, items, '#wb-slot', options);

  it('keeps the edges of notes, shapes, sections and tables in forced colors', async t => {
    const { page: p } = await open(t, {
      garden: { type: 'container', text: 'Trail conditions', x: 0, y: 0, w: 780, h: 340, color: 'green' },
      slot: { ...slot, text: 'East loop' },
      memo: { type: 'note', x: 254, y: 45, color: 'yellow', text: 'Loose gravel', w: 202, h: 160, tilt: 0 },
      grid: {
        type: 'table', x: 490, y: 60, cols: { a: { at: 1, w: 120 }, b: { at: 2, w: 128 } },
        rows: { h: { at: 1, a: 'Path', b: 'Status' }, n: { at: 2, a: 'Ridge', b: 'Open' } },
        fills: { n: { b: 'green' } },
      },
      next: { type: 'text', x: 44, y: 250, text: '', placeholder: 'Next inspection' },
    });
    await p.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
    assert.ok(await p.waitFor(`matchMedia('(forced-colors: active)').matches && ${query('#wb-next .wb-text-hint')}`));
    await shot(p, 'whiteboard-contrast.png');
    const outlines = await p.evaluate(`(() => {
      const style = sel => getComputedStyle(document.querySelector(sel));
      const ink = style('#wb-grid').color;
      return [
        ...['#wb-memo .wb-note-paper', '#wb-next'].map(sel => style(sel).outlineStyle),
        getComputedStyle(document.querySelector('#wb-grid'), '::after').borderBottomStyle,
        ...['#wb-slot .wb-shape-svg > path', '#wb-garden .wb-shape-svg > path'].map(sel => style(sel).stroke === ink),
        style('#wb-grid td:last-child').borderLeftStyle,
        style('#wb-garden .wb-container-title').backgroundColor === style('#wb-grid').backgroundColor,
      ];
    })()`);
    assert.deepEqual(outlines, ['solid', 'solid', 'solid', true, true, 'solid', true]);
    assert.deepEqual(p.problems, []);
  });

  it('can use a short last row in the shapes menu when the browser needs array and timeout support', async t => {
    const { page: p } = await open(t, { slot }, { beforeLoad: `
      for (const name of ['toSpliced','with','toReversed','toSorted']) delete Array.prototype[name];
      delete AbortSignal.timeout;
    ` });
    const methods = await p.evaluate(`[ [1,2].toReversed(), [9,5].toSorted(), [1,2,3].toSpliced(1), [1,2].with(-1,6) ]`);
    assert.deepEqual(methods, [[2,1], [5,9], [1], [1,6]]);
    assert.equal(await p.evaluate(`new Promise(done => {
      const signal = AbortSignal.timeout(1);
      signal.onabort = () => done(signal.reason.name);
    })`), 'TimeoutError');
    await clickOn(p, query('[aria-label="More shapes"]'));
    const rectangle = query('[role="dialog"] button[aria-label="Rectangle"]');
    assert.ok(await p.waitFor(rectangle));
    await p.evaluate(`${rectangle}.focus()`);
    for (const [key, label] of [['ArrowDown', 'Parallelogram'], ['ArrowDown', 'Person'], ['ArrowUp', 'Parallelogram']]) {
      await p.press(key);
      assert.equal(await p.evaluate('document.activeElement.getAttribute("aria-label")'), label);
    }
    await shot(p, 'whiteboard-shapes-keys.png');
    await p.press('Escape');
    assert.deepEqual(p.problems, []);
  });

  it('updates a connector name when the label on its destination changes', async t => {
    const { page: p, folder } = await open(t, {
      slot: { ...slot, text: 'Start' }, target: { ...blue, text: 'Review' },
      edge: { type: 'arrow', from: 'slot', to: 'target', color: 'ink', head: 'end' },
    });
    const label = `${query('#wb-edge')}?.getAttribute('aria-label')`;
    assert.match(await p.evaluate(label), /Start.*Review/);
    for (const text of ['Ship', 'Review']) {
      await run.json(['write-db', folder, JSON.stringify([{ op: 'update', path: 'elements/target', data: { text } }])]);
      assert.ok(await p.waitFor(`/Start.*${text}/.test(${label})`, 5000));
    }
    assert.deepEqual(p.problems, []);
  });

  it('returns to the previous selection on Escape and to the end of it after sending', async t => {
    const { page: p, folder, item } = await open(t, { slot: { ...slot, text: 'Pine forest' }, source: blue });
    const waiting = await run.start(['wait', folder, '--timeout', '45'], { firstLine: false });
    t.after(async () => {
      waiting.child?.kill('SIGTERM');
      await waiting.exited;
    });
    const ask = query('[data-wb-ask]');
    const editor = `document.activeElement.isContentEditable && ${query('#wb-slot')}.contains(document.activeElement)`;
    const field = query('.wb-ask-panel textarea');
    assert.ok(await p.waitFor(ask, 15000));
    const point = await settledMiddleOf(p, query('#wb-slot'));
    await p.clickTimes(point.x, point.y, 2);
    assert.ok(await p.waitFor(editor));
    await p.evaluate(`(() => {
      const text = document.createTreeWalker(document.activeElement, NodeFilter.SHOW_TEXT).nextNode();
      getSelection().setBaseAndExtent(text, 2, text, 5);
    })()`);
    const selected = `getSelection().toString() === 'ne '`;
    assert.ok(await p.evaluate(selected));
    await clickOn(p, ask);
    assert.ok(await p.waitFor(`document.activeElement === ${field}`), 'panel takes focus');
    await p.type('How does the trail end?');
    await p.press('Escape');
    assert.ok(await p.waitFor(`${editor} && ${selected}`, 2500), 'selection restored without sending');
    await clickOn(p, ask);
    assert.ok(await p.waitFor(`${field}?.value === 'How does the trail end?'`));
    await p.press('Enter');
    assert.ok(await p.waitFor(`${editor} && getSelection().isCollapsed && getSelection().focusOffset === 5`, 2500), 'selection collapsed after send');
    await p.type('old ');
    assert.ok(await until(() => item('slot').text === 'Pine old forest'));
    assert.deepEqual(p.problems, []);
  });

  it('returns to selected embed source after leaving Ask', async t => {
    const html = '<main>Trail map</main>';
    const { page: p, folder, item } = await open(t, { slot: { type: 'html', x: 40, y: 50, w: 420, h: 270, html } });
    const waiting = await run.start(['wait', folder, '--timeout', '45'], { firstLine: false });
    t.after(async () => {
      waiting.child?.kill('SIGTERM');
      await waiting.exited;
    });
    const ask = query('[data-wb-ask]');
    const source = `document.activeElement.matches('.wb-edit-mono')`;
    assert.ok(await p.waitFor(ask, 15000));
    await clickOn(p, query('#wb-slot .wb-html-tab'));
    await p.press('F2');
    assert.ok(await p.waitFor(source), 'editing the embed source');
    await p.evaluate(`(() => {
      const words = document.createTreeWalker(document.activeElement, NodeFilter.SHOW_TEXT).nextNode();
      getSelection().setBaseAndExtent(words, 6, words, 11);
    })()`);
    await clickOn(p, ask);
    assert.ok(await p.waitFor(`document.activeElement === ${query('.wb-ask-panel textarea')}`));
    await p.press('Escape');
    assert.ok(await p.waitFor(`${source} && getSelection().toString() === 'Trail'`, 2500), 'source range restored');
    await p.type('Peak');
    assert.ok(await until(() => item('slot').html === '<main>Peak map</main>'));
    assert.deepEqual(p.problems, []);
  });

  it('pastes a board object outside an active field if the clipboard carries no words', async t => {
    const { page: p, get, item } = await open(t, { slot: { ...slot, text: 'Start' }, source: blue });
    await choose(p, 'source');
    const html = await p.evaluate(`(() => {
      const data = new DataTransfer();
      document.activeElement.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
      return data.getData('text/html');
    })()`);
    assert.ok(html);
    await choose(p, 'slot');
    await p.press('F2');
    assert.ok(await p.waitFor('document.activeElement.isContentEditable'));
    await p.evaluate(`(() => {
      const data = new DataTransfer();
      data.setData('text/html', ${JSON.stringify(html)});
      data.setData('text/plain', '  ');
      document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    })()`);
    assert.ok(await p.waitFor('!document.activeElement.isContentEditable', 2500), 'typing ended');
    assert.ok(await until(() => get('board/meta').order.length === 3));
    const added = get('board/meta').order.find(key => key !== 'slot' && key !== 'source');
    assert.equal(item(added).kind, 'rounded');
    assert.equal(item('slot').text, 'Start');
    assert.deepEqual(p.problems, []);
  });

  it('replaces a connected rectangle from the local clipboard and reattaches the arrow in both directions', async t => {
    const { page: p, folder, item } = await open(t, {
      slot, source: blue, last: { ...slot, text: 'Finish', x: 415 },
      edge: { type: 'arrow', from: 'slot', fromSide: 'right', to: 'last', head: 'end', dash: false, color: 'ink' },
    });
    await choose(p, 'source');
    assert.ok(await copy(p));
    await choose(p, 'slot');
    await rightClick(p, 'slot');
    assert.match(await p.evaluate(`${replaceItem}.textContent`), /R/);
    await shot(p, 'whiteboard-paste-menu.png');
    await p.press('Escape');
    assert.ok(await p.waitFor(`!(${replaceItem})`));
    assert.ok(await p.waitFor(`document.activeElement === ${query('#wb-slot')}`));
    await p.press('r', { ...primary, shift: true });
    assert.ok(await until(() => item('slot').color === 'blue'), 'the target takes on the new shape');
    const replacement = item('edge').from;
    const record = item(replacement);
    assert.equal(replacement, 'slot');
    assert.equal(record.kind, 'rounded');
    assert.deepEqual([record.x, record.y, record.w, record.h, record.color], [slot.x, slot.y, slot.w, slot.h, 'blue']);
    assert.equal(item('edge').to, 'last');
    await undo(p);
    assert.ok(await until(() => item('edge').from === 'slot' && data(folder, 'slot')?.color === 'yellow'));
    await redo(p);
    assert.ok(await until(() => item('edge').from === replacement && data(folder, replacement)?.color === 'blue'));
    assert.deepEqual(p.problems, []);
  });

  it('asks for an external paste once and keeps the styling and identity of a text target', async t => {
    const { page: p, item } = await open(t, { slot: { ...slot, text: 'Brief' }, source: blue });
    await choose(p, 'slot');
    await rightClick(p, 'slot');
    assert.doesNotMatch(await p.evaluate(`${replaceItem}.textContent`), /[\u21e7+]R/);
    await clickOn(p, replaceItem);
    assert.ok(await p.waitFor(`document.body.innerText.includes('to replace what')`));
    const paste = value => p.evaluate(`(() => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', ${JSON.stringify(value)});
      document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    })()`);
    assert.ok(await p.waitFor(`document.activeElement === ${query('#wb-slot')}`));
    await paste('New direction');
    assert.ok(await until(() => item('slot').text === 'New direction'));
    assert.equal(item('slot').color, slot.color);
    await paste('Next caption');
    assert.ok(await p.waitFor('document.querySelectorAll(".wb-el").length >= 3'));
    assert.equal(item('slot').text, 'New direction');
    assert.deepEqual(p.problems, []);
  });

  it('fills the destination with the first pasted file and adds the remaining pictures separately', async t => {
    const { page: p, get, item } = await open(t, { slot });
    await choose(p, 'slot');
    await rightClick(p, 'slot');
    await clickOn(p, replaceItem);
    assert.ok(await p.waitFor(`document.body.innerText.includes('to replace what') && document.activeElement === ${query('#wb-slot')}`));
    const images = [[234, 38, 65], [54, 80, 176]].map(rgb => png(rgb, { width: 48, height: 32 }).toString('base64'));
    await p.evaluate(`(() => {
      const clipboardData = new DataTransfer();
      ${JSON.stringify(images)}.forEach((data, index) => {
        const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
        clipboardData.items.add(new File([bytes], 'figure-' + index + '.png', { type: 'image/png' }));
      });
      document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    })()`);
    const items = () => get('board/meta').order.map(item);
    assert.ok(await until(() => items().filter(image => image.type === 'image').length === 2, 8000));
    assert.equal(items().length, 2);
    assert.equal(item('slot').type, 'image');
    assert.deepEqual([item('slot').x, item('slot').y, item('slot').w, item('slot').h], [slot.x, slot.y, slot.w, slot.h]);
    const first = query('#wb-slot img');
    assert.ok(await p.waitFor(`${first}?.naturalWidth > 0`));
    const red = await p.evaluate(`(() => {
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.drawImage(${first}, 0, 0);
      return ctx.getImageData(8, 8, 1, 1).data[0];
    })()`);
    assert.ok(red > 200, 'the first image fills the shape');
    await undo(p);
    await undo(p);
    assert.ok(await until(() => get('board/meta').order.length === 1 && item('slot').type === 'shape'));
    assert.deepEqual(p.problems, []);
  });

  it('drops missing photos on cross-board paste but keeps the link on a temporary failure', async t => {
    const id = '1f'.repeat(16);
    const photo = { type: 'image', x: 55, y: 45, w: 260, h: 260, alt: 'Harbor', src: '/_blob/' + id };
    const image = [id, 'image/png', png([51, 85, 136])];
    const { page: from } = await open(t, { slot: photo }, { blobs: [image] });
    await choose(from, 'slot');
    const html = await from.evaluate(`(() => {
      const clipboardData = new DataTransfer();
      document.activeElement.dispatchEvent(new ClipboardEvent('copy', { clipboardData, bubbles: true, cancelable: true }));
      return clipboardData.getData('text/html');
    })()`);
    assert.ok(html.includes('<!--') || html.includes('data-'), 'a structured board copy');
    const { page: p, get, item } = await open(t, { slot }, {
      blobs: [image],
      beforeLoad: `(() => {
        const read = window.fetch;
        window.probes = [];
        window.fetch = (url, options) => {
          if (typeof url !== 'string' || !url.endsWith('${id}') || !window.reply) return read(url, options);
          window.probes.push(url);
          return Promise.resolve(new Response('', { status: window.reply }));
        };
      })()`,
    });
    const paste = status => p.evaluate(`(() => {
      window.reply = ${status};
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/html', ${JSON.stringify(html)});
      document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    })()`);
    await choose(p, 'slot');
    await paste(404);
    assert.ok(await p.waitFor(`document.body.innerText.includes('One image was left out')`));
    assert.deepEqual(await p.evaluate('window.probes'), [photo.src, photo.src.slice(1)]);
    assert.deepEqual(get('board/meta').order, ['slot']);
    await paste(503);
    assert.ok(await p.waitFor(`document.body.innerText.includes('1 item couldn\u2019t be loaded right now')`));
    assert.ok(await until(() => get('board/meta').order.length === 2));
    const pasted = item(get('board/meta').order.find(name => name !== 'slot'));
    assert.equal(pasted.src, photo.src);
    assert.equal(pasted.alt, 'Harbor');
    assert.equal(item('slot').type, 'shape');
    assert.deepEqual(p.problems, []);
  });

  it('maps incoming values onto the existing table formatting even when the keys differ', async t => {
    const table = {
      type: 'table', x: 48, y: 72, head: true, rowH: 56, color: 'blue',
      cols: { title: { at: 1, w: 88 }, amount: { at: 2, w: 172 } },
      rows: { a: { at: 1, title: 'Label', amount: 'Total' }, b: { at: 2, title: 'Old', amount: '21' } },
      aligns: { amount: 'right' }, fills: { b: { title: 'pink' } },
    };
    const source = {
      type: 'table', x: 415, y: 180, head: false, color: 'white',
      cols: { x: { at: 1, w: 120 }, y: { at: 2, w: 120 } },
      rows: { first: { at: 1, x: 'Town', y: 'Visitors' }, last: { at: 2, x: 'Leeds', y: '57' } },
    };
    const { page: p, folder, get } = await open(t, { slot: table, source });
    await choose(p, 'source');
    assert.ok(await copy(p));
    await choose(p, 'slot');
    await p.press('r', { ...primary, shift: true });
    const placed = () => data(folder, get('board/meta').order.find(id => id !== 'source'));
    assert.ok(await until(() => placed()?.rows?.last?.x === 'Leeds'));
    const result = placed();
    assert.deepEqual([result.color, result.head, result.rowH], ['blue', true, 56]);
    assert.deepEqual([result.cols.x.w, result.cols.y.w], [88, 172]);
    assert.deepEqual(result.fills, { last: { x: 'pink' } });
    assert.deepEqual(result.aligns, { y: 'right' });
    await undo(p);
    assert.ok(await until(() => data(folder, 'slot')?.rows?.b?.title === 'Old'));
    assert.deepEqual(p.problems, []);
  });

  it('leaves the last crop in place if the mouse starts hovering without a release', async t => {
    const id = 'b3'.repeat(16);
    const photo = { type: 'image', x: 0, y: 0, w: 260, h: 260, src: '/_blob/' + id };
    const { page: p, item } = await open(t, { slot: photo }, { blobs: [[id, 'image/png', png([24, 80, 51], { width: 128, height: 128 })]] });
    assert.ok(await p.waitFor(`${query('#wb-slot img')}?.naturalWidth === 128`));
    const at = await settledMiddleOf(p, query('#wb-slot'));
    await p.clickTimes(at.x, at.y, 2);
    const east = query('.wb-crop-handle[data-handle=e]');
    assert.ok(await p.waitFor(east));
    const { x, y } = await settledMiddleOf(p, east);
    await p.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await p.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x - 40, y, button: 'left', buttons: 1 });
    assert.ok(await until(() => item('slot').w < 255));
    const step = item('slot');
    await p.evaluate(`(() => {
      const target = ${east};
      target.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, pointerType: 'mouse', bubbles: true, buttons: 0 }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', altKey: true, cancelable: true }));
    })()`);
    await new Promise(resolve => setTimeout(resolve, 250));
    await p.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x - 40, y, button: 'left', buttons: 0, clickCount: 1 });
    await p.press('Enter');
    assert.ok(await p.waitFor(`!${east}`, 3000));
    assert.equal(item('slot').w, step.w);
    assert.equal(item('slot').x, step.x);
    assert.equal(step.crop.zoom, 1);
    assert.deepEqual(p.problems, []);
  });

  it('updates the opposite crop edge on Alt down and up without moving the mouse', async t => {
    const id = '2c'.repeat(16);
    const photo = { type: 'image', x: 55, y: 45, w: 260, h: 260, src: '/_blob/' + id };
    const { page: p, item } = await open(t, { slot: photo }, { blobs: [[id, 'image/png', png([32, 120, 74], { width: 26, height: 52 })]] });
    assert.ok(await p.waitFor(`${query('#wb-slot img')}?.naturalWidth === 26`));
    const at = await settledMiddleOf(p, query('#wb-slot'));
    await p.clickTimes(at.x, at.y, 2);
    const knob = key => query('.wb-crop-handle[data-handle=' + key + ']');
    const edge = key => p.evaluate(`(r => r.x + r.width / 2)(${knob(key)}.getBoundingClientRect())`);
    assert.ok(await p.waitFor(knob('e')));
    const { x, y } = await settledMiddleOf(p, knob('e'));
    const left = await edge('w');
    const mouse = (type, dx, buttons, modifiers = 0) => p.cdp('Input.dispatchMouseEvent', { type, x: x + dx, y, button: 'left', buttons, modifiers, clickCount: 1 });
    const alt = down => p.cdp('Input.dispatchKeyEvent', { type: down ? 'rawKeyDown' : 'keyUp', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: down ? 1 : 0 });
    const close = async (key, value) => Math.abs(await edge(key) - value) < 1.1;
    await mouse('mousePressed', 0, 1);
    await mouse('mouseMoved', -26, 1);
    assert.ok(await until(() => close('e', x - 26)));
    assert.ok(await close('w', left));
    await alt(true);
    assert.ok(await until(() => close('w', left + 26)));
    assert.ok(await close('e', x - 26));
    await alt(false);
    assert.ok(await until(() => close('w', left)));
    await alt(true);
    await mouse('mouseMoved', -32, 1, 1);
    assert.ok(await until(() => close('w', left + 32)));
    await shot(p, 'whiteboard-crop-center.png');
    await mouse('mouseReleased', -32, 0, 1);
    await alt(false);
    await p.press('Enter');
    assert.ok(await until(() => item('slot').crop?.zoom > 1));
    const saved = item('slot');
    assert.ok(Math.abs(saved.x + saved.w / 2 - (photo.x + photo.w / 2)) < 0.1);
    assert.ok(Math.abs(saved.crop.zoom - photo.w / saved.w) < 0.001);
    await undo(p);
    assert.ok(await until(() => item('slot').w === photo.w && !item('slot').crop));
    assert.deepEqual(p.problems, []);
  });

  it('keeps the caret during a resize and takes back the whole drag in one step', async t => {
    const { page: p, item } = await open(t, { slot: { ...slot, text: 'Start' }, source: blue });
    const at = await settledMiddleOf(p, query('#wb-slot'));
    await p.clickTimes(at.x, at.y, 2);
    const focus = `document.activeElement.isContentEditable && ${query('#wb-slot')}.contains(document.activeElement)`;
    const knob = query('.wb-handle[data-handle=se]');
    assert.ok(await p.waitFor(`${focus} && ${knob}`), 'the frame is still resizable');
    await p.evaluate('getSelection().selectAllChildren(document.activeElement)');
    await p.type('New');
    assert.ok(await until(() => item('slot').text === 'New'));
    const original = item('slot');
    const handle = await settledMiddleOf(p, knob);
    await p.dragMouse([handle.x, handle.y], [handle.x + 72, handle.y + 48]);
    assert.ok(await until(() => item('slot').w > original.w));
    assert.ok(await p.evaluate(focus));
    await shot(p, 'whiteboard-resize-writing.png');
    await undo(p);
    assert.ok(await until(() => item('slot').w === original.w && item('slot').text === 'New'));
    await redo(p);
    assert.ok(await until(() => item('slot').w > original.w));
    await p.type(' plan');
    assert.ok(await until(() => item('slot').text === 'New plan'));
    assert.deepEqual(p.problems, []);
  });

  it('carries a sticker through a remote move and undo of a one-sided resize while typing', async t => {
    const box = { ...slot, x: 100, y: 120, w: 320, h: 220, text: 'Plan' };
    const star = { type: 'sticker', glyph: '\u2b50', x: 150, y: 200, w: 24, h: 24, on: ['slot', 100, 120, 150, 200] };
    const { page: p, folder, item } = await open(t, { slot: box, star });
    const at = await settledMiddleOf(p, query('#wb-slot'));
    await p.clickTimes(at.x, at.y, 2);
    const west = query('.wb-handle[data-handle=w]');
    const focus = 'document.activeElement.isContentEditable';
    assert.ok(await p.waitFor(`${focus} && ${west}`));
    const handle = await settledMiddleOf(p, west);
    await p.dragMouse([handle.x, handle.y], [handle.x - 30, handle.y]);
    assert.ok(await until(() => item('slot').w > box.w + 8));
    const changed = item('slot');
    const geometry = () => p.evaluate(`window.__openArtifactsWhiteboard.elements(['slot','star']).map(o=>[o.x,o.y,o.w,o.h].map(n=>Math.round(n*100)/100))`);
    const enlarged = await geometry();
    const patch = { x: changed.x + 45, y: changed.y + 67, color: 'purple' };
    await run.json(['write-db', folder, JSON.stringify([{ op: 'update', path: 'elements/slot', data: patch }])]);
    const shifted = enlarged.map(([x,y,w,h]) => [Math.round((x + 45)*100)/100, Math.round((y + 67)*100)/100, w, h]);
    const restored = [[145, 187, 320, 220], [195, 267, 24, 24]];
    assert.ok(await until(async () => (await geometry())[0][0] === shifted[0][0]));
    assert.deepEqual(await geometry(), shifted);
    assert.ok(await p.evaluate(focus));
    const check = async expected => {
      await until(async () => JSON.stringify(await geometry()) === JSON.stringify(expected), 2200);
      assert.deepEqual(await geometry(), expected);
      assert.equal(item('slot').color, 'purple');
    };
    await undo(p);
    await check(restored);
    await redo(p);
    await check(shifted);
    await p.press('Escape');
    assert.ok(await p.waitFor(`!${focus}`, 2000));
    await undo(p);
    await check(restored);
    await redo(p);
    await check(shifted);
    assert.deepEqual(p.problems, []);
  });

  it('keeps a sticker on the page it was dropped on when another page has something in the same spot', async t => {
    // The first page's item covers the whole view, so wherever a sticker lands on the second page, that one is "under" it.
    const { page: p, folder, item, get, entry } = await open(t, {
      slot: { ...slot, x: -3000, y: -3000, w: 6000, h: 6000 },
      other: { type: 'note', x: 0, y: 0, w: 640, h: 160, color: 'yellow', tilt: 0, text: 'Second page', page: 'p2' },
    }, { pages: { p1: { name: 'One', at: 1 }, p2: { name: 'Two', at: 2 } } });
    await p.evaluate(`location.hash = '#page-p2'`);
    assert.ok(await p.waitFor(query('#wb-other'), 5000), 'the second page is open');
    const known = new Set();
    const drop = async (x, y) => {
      if (!await p.evaluate(`!!${query('button[data-sticker-drag]')}`)) await clickOn(p, query('[aria-label="Board tools"] button[aria-label="Stickers"]'));
      const from = await settledMiddleOf(p, query('button[data-sticker-drag]'));
      await p.dragMouse([from.x, from.y], [x, y]);
      const added = () => get('board/meta').order.find(id => id !== 'slot' && id !== 'other' && !known.has(id) && fs.existsSync(path.join(folder, 'db/elements', id + '.json')));
      assert.ok(await until(added, 5000), 'the sticker is saved');
      known.add(added());
      return [...known].at(-1);
    };
    await settledMiddleOf(p, query('#wb-other'));
    // Both clear of the picker, which stays open in the middle: above the note, and on its left end.
    const [left, top] = await p.evaluate(`(r => [r.left, r.top])(${query('#wb-other')}.getBoundingClientRect())`);
    const loose = await drop(left + 60, top - 90);
    const stuck = await drop(left + 60, top + 80);
    assert.deepEqual([loose, stuck].map(id => [item(id).type, item(id).page, item(id).on?.[0]]), [['sticker', 'p2', undefined], ['sticker', 'p2', 'other']]);

    const both = [loose, stuck].map(id => query('#wb-' + id)).join(' && ');
    entry.hash = '#page-p2';
    const again = await browser.load(entry.href, { ready: boardShown(query('#wb-other')) });
    try {
      assert.ok(await again.waitFor(both, 5000), 'opened again, both are still on the second page');
      await shot(again, 'whiteboard-sticker-pages.png');
      await again.evaluate(`location.hash = '#page-p1'`);
      assert.ok(await again.waitFor(query('#wb-slot'), 5000));
      assert.equal(await again.evaluate(`document.querySelectorAll('.wb-elements .wb-sticker').length`), 0, 'and none is on the first');
      assert.deepEqual(again.problems, []);
    } finally { await again.close(); }
    assert.deepEqual(p.problems, []);
  });

  it('opens a sticker on its own page when it was saved as sitting on something on another page', async t => {
    // As boards saved it before a sticker looked for what is under it on its own page only.
    const { page: p, item, entry } = await open(t, {
      slot: { ...slot, x: -3000, y: -3000, w: 6000, h: 6000 },
      other: { type: 'note', x: 0, y: 0, w: 320, h: 160, color: 'yellow', tilt: 0, text: 'Second page', page: 'p2' },
      strayed: { type: 'sticker', x: 100, y: 260, w: 64, h: 64, glyph: '👍', on: ['slot', -3000, -3000, 100, 260], page: 'p2' },
    }, { pages: { p1: { name: 'One', at: 1 }, p2: { name: 'Two', at: 2 } } });
    assert.ok(await p.waitFor(query('#wb-slot'), 5000));
    assert.equal(await p.evaluate(`!!${query('#wb-strayed')}`), false, 'it is not on the page of what it was recorded on');
    await p.evaluate(`location.hash = '#page-p2'`);
    assert.ok(await p.waitFor(`${query('#wb-other')} && ${query('#wb-strayed')}`, 5000), 'it is on its own page');

    // An edit to something else saves the board without the record.
    const at = await settledMiddleOf(p, query('#wb-other'));
    await p.dragMouse([at.x, at.y], [at.x + 60, at.y - 40]);
    assert.ok(await until(() => item('other').x !== 0 && item('strayed').on === undefined, 5000), 'the record is gone');
    assert.deepEqual([item('strayed').page, item('strayed').x, item('strayed').y], ['p2', 100, 260]);

    entry.hash = '#page-p2';
    const again = await browser.load(entry.href, { ready: boardShown(query('#wb-other')) });
    try {
      assert.ok(await again.waitFor(query('#wb-strayed'), 5000), 'opened again, it is still there');
      assert.deepEqual(again.problems, []);
    } finally { await again.close(); }
    assert.deepEqual(p.problems, []);
  });

  it('ends a text edit when a picture takes its place under the same id', async t => {
    const { page: p, item, folder } = await open(t, { slot: { ...slot, text: 'Hillside' } });
    const point = await settledMiddleOf(p, query('#wb-slot'));
    await p.clickTimes(point.x, point.y, 2);
    assert.ok(await p.waitFor('document.activeElement.isContentEditable'));
    const src = 'data:image/png;base64,' + png().toString('base64');
    const picture = { type: 'image', x: 20, y: 110, w: 90, h: 90, src };
    await run.json(['write-db', folder, JSON.stringify([{ op: 'set', path: 'elements/slot', data: picture }])]);
    assert.ok(await p.waitFor(`${query('#wb-slot img')}?.naturalWidth === 2`));
    assert.ok(await p.waitFor(`document.body.innerText.includes('The item you were typing in was deleted by someone else.')`, 5000));
    assert.equal(await p.evaluate('document.activeElement.isContentEditable'), false);
    assert.equal(item('slot').src, src);
    assert.deepEqual(p.problems, []);
  });

  it('retains the external position and color across a slow edit and a later undo', async t => {
    const { page: p, item, folder } = await open(t, { slot: { ...slot, text: 'Plan' }, source: blue });
    const at = await settledMiddleOf(p, query('#wb-slot'));
    await p.clickTimes(at.x, at.y, 2);
    assert.ok(await p.waitFor('document.activeElement.isContentEditable'));
    await p.evaluate('getSelection().selectAllChildren(document.activeElement)');
    await p.type('Friday');
    assert.ok(await until(() => item('slot').text === 'Friday'));
    await run.json(['write-db', folder, JSON.stringify([{ op: 'update', path: 'elements/slot', data: { x: 113, y: 210, color: 'purple' } }])]);
    assert.ok(await p.waitFor(`${query('#wb-slot')}?.getAttribute('data-wb-fill') === 'purple'`, 12000));
    await p.evaluate('new Promise(done => setTimeout(done, 1600))');
    await p.type(' morning');
    assert.ok(await until(() => item('slot').text === 'Friday morning'));
    await p.press('Escape');
    await undo(p);
    const matches = text => {
      const current = item('slot');
      return current.text === text && current.x === 113 && current.y === 210 && current.color === 'purple';
    };
    assert.ok(await until(() => matches('Plan')));
    await redo(p);
    assert.ok(await until(() => matches('Friday morning')));
    assert.deepEqual(p.problems, []);
  });
});
