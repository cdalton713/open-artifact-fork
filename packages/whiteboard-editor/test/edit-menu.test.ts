import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { missesClipboardKeys, offerEditMenuCommands, runCommandsFromKeys, selectAllFromEditMenu, type EditMenuCommand } from '../src/lib/edit-menu.ts';

/** A page whose body is the page itself, so events sent to it are on the body. */
function fakePage(): Document & { focused: unknown } {
  const page = new EventTarget() as EventTarget & { body: unknown; activeElement: unknown; focused: unknown };
  page.body = page;
  page.focused = { name: 'surface' };
  Object.defineProperty(page, 'activeElement', { get: () => page.focused });
  return page as unknown as Document & { focused: unknown };
}

const send = (target: EventTarget, type: string, init: Record<string, unknown> = {}): Event => {
  const event = Object.assign(new Event(type, { cancelable: true }), init);
  target.dispatchEvent(event);
  return event;
};

describe("the browser's Edit menu on the board", () => {
  it('lets Copy, Cut and Paste run when the board takes them', () => {
    const page = new EventTarget();
    const asked: EditMenuCommand[] = [];
    const stop = offerEditMenuCommands(page, (command) => {
      asked.push(command);
      return command !== 'cut';
    });
    assert.equal(send(page, 'beforecopy').defaultPrevented, true);
    assert.equal(send(page, 'beforecut').defaultPrevented, false);
    assert.equal(send(page, 'beforepaste').defaultPrevented, true);
    assert.deepEqual(asked, ['copy', 'cut', 'paste']);
    stop();
    assert.equal(send(page, 'beforecopy').defaultPrevented, false);
  });

  it('turns a Select all that no key or pointer started into the select-all key on the focused element', async () => {
    const page = fakePage();
    const pressedOn: unknown[] = [];
    let taken = true;
    const stop = selectAllFromEditMenu(page, (focused) => {
      pressedOn.push(focused);
      return taken;
    });
    assert.equal(send(page, 'selectstart').defaultPrevented, true);
    assert.deepEqual(pressedOn, [{ name: 'surface' }]);
    taken = false;
    assert.equal(send(page, 'selectstart').defaultPrevented, false, 'a key the page did not take leaves the words to the browser');
    taken = true;
    // Started by a key or a pressed pointer in the same task: the person's own selection.
    send(page, 'keydown');
    assert.equal(send(page, 'selectstart').defaultPrevented, false);
    await new Promise((resolve) => setTimeout(resolve));
    send(page, 'pointermove', { buttons: 0 });
    assert.equal(send(page, 'selectstart').defaultPrevented, true, 'a hovering pointer does not count');
    send(page, 'pointerdown', { buttons: 1 });
    assert.equal(send(page, 'selectstart').defaultPrevented, false);
    await new Promise((resolve) => setTimeout(resolve));
    const handled = new Event('selectstart', { cancelable: true });
    handled.preventDefault();
    page.dispatchEvent(handled);
    assert.equal(pressedOn.length, 3, 'a selectstart already handled is left alone');
    stop();
    assert.equal(send(page, 'selectstart').defaultPrevented, false);
  });
});

describe('the clipboard keys of a keyboard attached to a tablet', () => {
  it('are only for the board to run on an Apple touch device', () => {
    assert.equal(missesClipboardKeys({ vendor: 'Apple Computer, Inc.', maxTouchPoints: 5 }), true);
    assert.equal(missesClipboardKeys({ vendor: 'Apple Computer, Inc.', maxTouchPoints: 0 }), false, 'a Mac');
    assert.equal(missesClipboardKeys({ vendor: 'Google Inc.', maxTouchPoints: 5 }), false);
  });

  it('run the command the board takes, once while held', () => {
    const page = new EventTarget();
    const ran: EditMenuCommand[] = [];
    let editable = true;
    const stop = runCommandsFromKeys(page, (command) => command === 'copy' || editable, (command) => ran.push(command));
    const press = (key: string, init: Record<string, unknown> = {}) => send(page, 'keydown', { key, metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, ...init }).defaultPrevented;
    assert.deepEqual([press('c'), press('X'), press('v')], [true, true, true]);
    assert.equal(press('v', { repeat: true }), true);
    assert.deepEqual(ran, ['copy', 'cut', 'paste']);
    assert.deepEqual([press('c', { shiftKey: true }), press('c', { altKey: true }), press('c', { ctrlKey: true }), press('c', { metaKey: false }), press('b')], [false, false, false, false, false]);
    ran.length = 0;
    assert.deepEqual([press('\u0441', { code: 'KeyC' }), press('\u0447', { code: 'KeyX' }), press('\u043C', { code: 'KeyV' })], [true, true, true], 'on a Russian keyboard');
    assert.deepEqual(ran, ['copy', 'cut', 'paste']);
    editable = false;
    assert.equal(press('x'), false);
    stop();
    assert.equal(press('c'), false);
    assert.equal(ran.length, 3);
  });

  it('are left alone when something else took them', () => {
    const page = new EventTarget();
    page.addEventListener('keydown', (event) => event.preventDefault());
    const ran: EditMenuCommand[] = [];
    runCommandsFromKeys(page, () => true, (command) => ran.push(command));
    send(page, 'keydown', { key: 'c', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, repeat: false });
    assert.deepEqual(ran, []);
  });
});
