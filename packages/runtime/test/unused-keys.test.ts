import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { isPlainPress, watchUnusedKeys } from '../src/unused-keys.ts';
import { Box, FakePage } from './fake-page.ts';

const FIELD = 'textarea';

describe('a key the page made nothing of', () => {
  let page: FakePage;
  let told: string[];
  let wanted: boolean;
  let act: (event: { defaultPrevented: boolean }) => void;
  const press = async (key: string, target?: Box, fields?: object): Promise<string[]> => {
    told = [];
    await page.press(key, target, fields);
    return told;
  };

  beforeEach(() => {
    page = new FakePage();
    page.document.activeElement = page.button;
    page.install();
    told = [];
    wanted = true;
    act = () => {};
    watchUnusedKeys({ escape: () => told.push('Escape'), key: (key) => told.push(key), wanted: () => wanted });
  });
  afterEach(() => page.uninstall());

  it('is told, each time it is pressed', async () => {
    assert.deepEqual(await press('Escape'), ['Escape']);
    assert.deepEqual(await press('Escape'), ['Escape']);
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', ' ']) assert.deepEqual(await press(key, page.body), [key]);
    for (const key of ['Enter', 'Home', 'a', 'Tab', 'toString']) assert.deepEqual(await press(key, page.body), [], key);
  });

  it('is only an Escape while nobody takes the others', async () => {
    wanted = false;
    assert.deepEqual(await press('ArrowRight'), []);
    assert.deepEqual(await press('Escape'), ['Escape']);
  });

  it("is a plain press of the person: no modifier, not held down, not of an input method, not a script's", async () => {
    for (const over of [{ shiftKey: true }, { metaKey: true }, { ctrlKey: true }, { altKey: true }, { repeat: true }, { isComposing: true }, { keyCode: 229 }, { isTrusted: false }]) {
      const pressed: object = { key: 'Escape', keyCode: 27, isTrusted: true, ...over };
      assert.equal(isPlainPress(pressed as KeyboardEvent), false, JSON.stringify(over));
      assert.deepEqual(await press('Escape', undefined, over), []);
      assert.deepEqual(await press('ArrowDown', undefined, over), []);
    }
  });

  it("is the page's in a field, and in an element whose keys cannot be seen", async () => {
    const editable = new Box(page.body);
    editable.isContentEditable = true;
    const drawsText = Object.assign(new Box(page.body), { editContext: {} });
    const closed = Object.assign(new Box(page.body), { localName: 'my-map' });
    const unmarked = Object.assign(new Box(page.body), { tabIndex: -1 });
    for (const target of [new Box(page.body, FIELD), editable, drawsText, closed, unmarked]) {
      assert.deepEqual(await press('Escape', target), []);
      assert.deepEqual(await press('PageDown', target), []);
    }
    // An open shadow root shows what is in it, and a tabindex says why the element has the focus.
    closed.shadowRoot = {};
    unmarked.is.push('[tabindex]');
    assert.deepEqual(await press('Escape', closed), ['Escape']);
    assert.deepEqual(await press('PageDown', unmarked), ['PageDown']);
  });

  it("is the page's while a dialog, a popover or full screen has it", async () => {
    for (const selector of ['dialog:modal', '[popover]:not([popover=manual]):popover-open']) {
      page.open = [selector];
      assert.deepEqual(await press('Escape'), []);
    }
    page.open = [];
    page.document.fullscreenElement = page.button;
    assert.deepEqual([...(await press('Escape')), ...(await press('ArrowRight', page.body))], []);
  });

  it("is a control's that answers it, also one around the target", async () => {
    const answers = async (...is: string[]): Promise<string[]> => {
      const passed: string[] = [];
      for (const key of [' ', 'ArrowDown', 'PageDown', 'Escape']) passed.push(...(await press(key, new Box(new Box(page.body, ...is)))));
      return passed;
    };
    assert.deepEqual(await answers('[role=slider]'), ['Escape']);
    assert.deepEqual(await answers('video'), ['Escape']);
    assert.deepEqual(await answers('a[href]'), ['ArrowDown', 'PageDown', 'Escape']);
    assert.deepEqual(await answers('[role=radio]'), ['PageDown', 'Escape']);
    assert.deepEqual(await answers('input', 'input[type=radio]'), ['PageDown', 'Escape']);
  });

  it('is not one that scrolls something around the target, or around where the mouse was pressed', async () => {
    const list = Object.assign(new Box(page.body), { scrollHeight: 300 });
    list.style.overflowY = 'auto';
    const row = new Box(list);
    assert.deepEqual(await press('ArrowDown', row), []);
    assert.deepEqual(await press(' ', row), []);
    assert.deepEqual(await press('ArrowUp', row), ['ArrowUp'], 'at its top');
    assert.deepEqual(await press('ArrowRight', row), ['ArrowRight'], 'it does not scroll sideways');
    list.scrollTop = 200;
    assert.deepEqual(await press('PageDown', row), ['PageDown'], 'at its end');
    assert.deepEqual(await press('PageUp', row), []);
    page.document.activeElement = page.body;
    assert.deepEqual(await press('PageUp'), ['PageUp']);
    page.send('pointerdown', row);
    assert.deepEqual(await press('PageUp'), []);
    row.isConnected = false;
    assert.deepEqual(await press('PageUp'), ['PageUp']);
  });

  it('is no space that goes with typing', async () => {
    await press('x', page.body);
    page.now += 1900;
    assert.deepEqual(await press(' ', page.body), []);
    page.now += 200;
    assert.deepEqual(await press(' ', page.body), [' ']);
  });

  it("is the page's when a listener prevents it, moves the focus or changes the page, also one added after the last press", async () => {
    await press('Escape');
    page.add('keydown', (event) => act(event));
    act = (event) => (event.defaultPrevented = true);
    assert.deepEqual([...(await press('Escape')), ...(await press('ArrowLeft', page.body))], []);
    act = () => (page.document.activeElement = page.body);
    assert.deepEqual(await press('Escape'), []);
    act = () => page.changes.push({ attributeName: null, target: page.button });
    assert.deepEqual([...(await press('Escape')), ...(await press('ArrowLeft', page.body))], []);
    act = () => page.changes.push({ attributeName: 'aria-expanded', target: page.button });
    assert.deepEqual(await press('Escape'), []);
    act = () => page.changes.push({ attributeName: 'data-focus-visible', target: page.button }, { attributeName: 'class', target: page.body });
    assert.deepEqual(await press('Escape'), ['Escape']);
  });

  it('is an Escape also from a field, where Tab did not lead out of it', async () => {
    const code = new Box(page.body, FIELD);
    page.document.activeElement = code;
    await press('Tab');
    assert.deepEqual(await press('Escape'), [], 'Tab was free to leave');
    page.add('keydown', (event) => act(event));
    act = (event) => (event.defaultPrevented = event.defaultPrevented || (event as { key?: string }).key === 'Tab');
    await press('Tab');
    assert.deepEqual(await press('Escape'), ['Escape']);
    page.open = ['dialog:modal'];
    assert.deepEqual(await press('Escape'), [], 'it closes the dialog');
    page.open = [];
    page.send('focusout', code);
    assert.deepEqual(await press('Escape'), [], 'the focus went away since');
  });
});
