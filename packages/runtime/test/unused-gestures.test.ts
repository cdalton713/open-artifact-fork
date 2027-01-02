import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { CardGesture, CardTakes } from '@openartifactsai/protocol';
import { scrollRoom } from '../src/scroll-room.ts';
import { unusedGestures, type UnusedGestures } from '../src/unused-gestures.ts';
import { Box, FakePage } from './fake-page.ts';

const NONE: CardTakes = { keys: false, wheel: false, zoom: false, drag: false };

let page: FakePage;
let said: CardGesture[];
let gestures: UnusedGestures;
beforeEach(() => {
  page = new FakePage();
  page.install();
  said = [];
  gestures = unusedGestures((gesture) => said.push(gesture), true);
});
afterEach(() => page.uninstall());
const heard = (): CardGesture[] => said.splice(0);

describe('how far a box can scroll', () => {
  const roomOf = (box: object, across: boolean) => scrollRoom(box as Element, across);
  const list = (over: Partial<Box>, style: Box['style'] = {}): Box => {
    const box = Object.assign(new Box(page.body), { scrollHeight: 300, scrollWidth: 250 }, over);
    Object.assign(box.style, { overflow: 'auto' }, style);
    return box;
  };

  it('from its start', () => {
    assert.deepEqual(roomOf(list({ scrollTop: 50 }), false), { toStart: 50, toEnd: 150 });
    assert.deepEqual(roomOf(list({ scrollLeft: 0 }), true), { toStart: 0, toEnd: 150 });
    assert.equal(roomOf(list({}, { overflow: 'visible' }), false), null);
    assert.equal(roomOf(list({}, { overflowY: 'hidden' }), false), null);
  });

  it('where its content begins at the far edge, and the position falls below 0', () => {
    for (const style of [{ direction: 'rtl' }, { display: 'flex', flexDirection: 'row-reverse' }, { writingMode: 'vertical-rl' }]) {
      assert.deepEqual(roomOf(list({}, style), true), { toStart: 150, toEnd: 0 }, JSON.stringify(style));
      assert.deepEqual(roomOf(list({ scrollLeft: -40 }, style), true), { toStart: 110, toEnd: 40 });
      assert.deepEqual(roomOf(list({}, style), false), { toStart: 0, toEnd: 200 });
    }
    assert.deepEqual(roomOf(list({}, { display: 'flex', flexDirection: 'row-reverse', direction: 'rtl' }), true), { toStart: 0, toEnd: 150 });
    assert.deepEqual(roomOf(list({}, { display: 'inline-flex', flexDirection: 'column-reverse' }), false), { toStart: 200, toEnd: 0 });
    assert.deepEqual(roomOf(list({}, { writingMode: 'vertical-lr' }), true), { toStart: 0, toEnd: 150 });
    assert.deepEqual(roomOf(list({}, { writingMode: 'sideways-lr' }), false), { toStart: 200, toEnd: 0 }, 'its lines go up');
  });

  it('the window, by the overflow of the root or of the body', () => {
    page.root.scrollHeight = 900;
    assert.deepEqual(roomOf(page.root, false), { toStart: 0, toEnd: 800 });
    page.body.style.overflow = 'hidden';
    assert.equal(roomOf(page.root, false), null);
    assert.equal(roomOf(page.body, false), null, 'the body gave its overflow away');
    page.root.style.overflow = 'auto';
    assert.deepEqual(roomOf(page.root, false), { toStart: 0, toEnd: 800 });
  });
});

describe('a turn of the wheel the page made nothing of', () => {
  const turn = (fields: object, target = page.body): boolean => {
    page.now += 1000;
    return page.send('wheel', target, { clientX: 250, clientY: 250, deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false, ...fields }).defaultPrevented;
  };
  beforeEach(() => {
    Object.defineProperty(globalThis, 'WheelEvent', { value: class {}, configurable: true, writable: true });
    gestures.take({ ...NONE, wheel: true });
  });
  afterEach(() => Reflect.deleteProperty(globalThis, 'WheelEvent'));

  it('is passed on, and does nothing else', () => {
    assert.equal(turn({ deltaX: 3, deltaY: 40 }), true);
    assert.deepEqual(heard(), [{ kind: 'wheel', x: 0.25, y: 0.5, dx: 3, dy: 40 }]);
    turn({ deltaY: 2, deltaMode: 1 });
    turn({ deltaY: 1, deltaMode: 2 });
    turn({ deltaY: 40, shiftKey: true });
    assert.deepEqual(heard(), [
      { kind: 'wheel', x: 0.25, y: 0.5, dx: 0, dy: 32 },
      { kind: 'wheel', x: 0.25, y: 0.5, dx: 0, dy: 500 },
      { kind: 'wheel', x: 0.25, y: 0.5, dx: 40, dy: 0 },
    ]);
  });

  it('stays with the page that scrolls by it, to the end of the movement', () => {
    const list = Object.assign(new Box(page.body), { scrollHeight: 300, scrollTop: 100 });
    list.style.overflow = 'auto';
    assert.equal(turn({ deltaY: 40 }, new Box(list)), false);
    list.scrollTop = 200;
    page.now -= 900;
    assert.equal(turn({ deltaY: 40 }, new Box(list)), false, 'within the same movement');
    assert.deepEqual(heard(), []);
    assert.equal(turn({ deltaY: 40 }, new Box(list)), true, 'a new one, at the end of the list');
    assert.equal(turn({ deltaX: 3 }, new Box(list)), false, 'a hand that drifts sideways over it');
    assert.equal(turn({ deltaX: 30 }, new Box(list)), true);
    assert.equal(heard().length, 2);
  });

  it("is the page's that prevents it", () => {
    page.add('wheel', (event: Event) => event.preventDefault());
    turn({ deltaY: 40 });
    assert.deepEqual(heard(), []);
  });
  it("is nobody's in full screen, when a script sends it or when it cannot be prevented", () => {
    page.document.fullscreenElement = page.button;
    turn({ deltaY: 40 });
    page.document.fullscreenElement = null;
    turn({ deltaY: 40, isTrusted: false });
    turn({ deltaY: 40, cancelable: false });
    assert.deepEqual(heard(), []);
  });

  it('zooms with Ctrl held, only where the board takes that', () => {
    assert.equal(turn({ deltaY: -5, ctrlKey: true }), false);
    gestures.take({ ...NONE, zoom: true });
    assert.equal(turn({ deltaY: -5, ctrlKey: true }), true);
    assert.equal(turn({ deltaY: -5 }), false);
    assert.deepEqual(heard(), [{ kind: 'zoom', x: 0.25, y: 0.5, dy: -5 }]);
    gestures.take(NONE);
    assert.equal(turn({ deltaY: -5, ctrlKey: true }), false);
  });
});

describe('a drag that starts where the page has nothing', () => {
  const mouse = (type: string, x: number, fields: object = {}, target = page.body): { defaultPrevented: boolean } =>
    page.send(type, target, { pointerType: 'mouse', pointerId: 1, button: 0, buttons: 1, clientX: x, clientY: 50, offsetX: x, offsetY: 50, screenX: 500 + x, screenY: 300, ...fields });
  const press = (x: number, target?: Box, fields?: object): void => {
    mouse('pointerdown', x, fields, target);
    mouse('mousedown', x, fields, target);
  };
  const move = (x: number, target?: Box): void => {
    mouse('pointermove', x, {}, target);
    mouse('mousemove', x, {}, target);
  };
  const kinds = (): string[] => heard().map((one) => one.kind);
  beforeEach(() => gestures.take({ ...NONE, drag: true }));

  it('is passed on from its fourth pixel, and its click is swallowed', () => {
    press(50);
    move(53);
    assert.deepEqual(heard(), []);
    move(54);
    assert.deepEqual(page.root.captured, [1]);
    move(60);
    mouse('pointerup', 62, { buttons: 0 });
    assert.deepEqual(heard(), [
      { kind: 'drag-start', x: 0.05, y: 0.1, screenX: 550, screenY: 300 },
      { kind: 'drag-move', screenX: 554, screenY: 300 },
      { kind: 'drag-move', screenX: 560, screenY: 300 },
      { kind: 'drag-end', screenX: 562, screenY: 300 },
    ]);
    assert.equal(mouse('click', 62).defaultPrevented, true);
    assert.equal(mouse('click', 62).defaultPrevented, false, "the next one is the page's");
  });

  it("is the page's on a control, on what can be dragged or edited, on a scroll bar and with another button", () => {
    const editable = new Box(page.body);
    editable.isContentEditable = true;
    const handle = new Box(page.body);
    handle.style.cursor = 'grab';
    for (const target of [new Box(new Box(page.body, 'button')), new Box(page.body, '[role=slider]'), new Box(page.body, 'canvas'), editable, handle]) {
      press(50, target);
      move(80, target);
    }
    press(100);
    move(130);
    press(50, undefined, { button: 2 });
    move(80);
    press(50, undefined, { pointerType: 'touch' });
    move(80);
    assert.deepEqual(heard(), []);
  });

  it("is the page's when a listener prevents or stops the press or the move, or takes the pointer", () => {
    const uses: Record<string, (event: Event) => void> = { mousedown: (event) => event.preventDefault(), mousemove: (event) => event.stopImmediatePropagation(), pointerdown: (event) => event.preventDefault() };
    for (const [type, use] of Object.entries(uses)) {
      page.add(type, use);
      press(50);
      move(80);
      page.remove(type, use);
      assert.deepEqual(heard(), [], type);
    }
    press(50);
    page.send('gotpointercapture', page.body);
    move(80);
    assert.deepEqual(heard(), []);
  });

  it('ends where the button came up unseen, and when the board takes no more', () => {
    press(50);
    move(60);
    mouse('pointermove', 70, { buttons: 0 });
    assert.deepEqual(kinds(), ['drag-start', 'drag-move', 'drag-end']);
    press(50);
    move(60);
    gestures.take(NONE);
    assert.deepEqual(kinds(), ['drag-start', 'drag-move', 'drag-cancel']);
    press(50);
    move(60);
    assert.deepEqual(heard(), []);
  });
});
