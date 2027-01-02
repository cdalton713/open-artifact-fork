import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { edgePan, edgePush, type EdgePanStage } from '../src/components/stage/edge-pan.ts';
import { dragSlop, track, type DragPoint, type DragView, type Press } from '../src/components/stage/track.ts';

const press = (over: Partial<Press> = {}): Press => ({ clientX: 100, clientY: 100, pointerId: 1, pointerType: 'mouse', isPrimary: true, ...over });

class Input extends Event {
  constructor(type: string, fields: object) {
    super(type, { cancelable: true });
    Object.assign(this, fields);
  }
}

const NO_KEYS = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };
const pointer = (type: string, clientX: number, clientY: number, pointerId = 1): boolean =>
  window.dispatchEvent(new Input(type, { clientX, clientY, pointerId, ...NO_KEYS }));
const key = (type: string, name: string, held: Partial<typeof NO_KEYS>, repeat = false): boolean =>
  window.dispatchEvent(new Input(type, { key: name, repeat, ...NO_KEYS, ...held }));

describe('following a pointer', () => {
  const global = globalThis as { window?: unknown };
  let heard: string[] = [];
  const handlers = {
    move: (e: DragPoint) => heard.push(`move ${e.clientX},${e.clientY}${e.shiftKey ? ' shift' : ''}${e.altKey ? ' alt' : ''}`),
    up: () => heard.push('up'),
    cancel: () => heard.push('cancel'),
  };
  beforeEach(() => {
    global.window = new EventTarget();
    heard = [];
  });
  afterEach(() => delete global.window);

  it('hears only the pointer that was pressed', () => {
    track(press(), handlers);
    pointer('pointermove', 300, 300, 2);
    pointer('pointerup', 300, 300, 2);
    pointer('pointercancel', 300, 300, 2);
    pointer('pointermove', 110, 120);
    pointer('pointerup', 110, 120);
    pointer('pointermove', 120, 120);
    assert.deepEqual(heard, ['move 110,120', 'up']);
  });

  it('does not start with a second finger', () => {
    track(press({ pointerType: 'touch', isPrimary: false }), handlers);
    pointer('pointermove', 110, 120);
    assert.deepEqual(heard, []);
  });

  it('starts a drag once the pointer has gone far enough across and down together', () => {
    assert.deepEqual(['touch', 'pen', 'mouse'].map(dragSlop), [9, 4, 1.5]);
    track(press({ pointerType: 'touch' }), handlers, { slop: true });
    pointer('pointermove', 104, 104);
    pointer('pointermove', 104, 105);
    pointer('pointermove', 101, 100);
    assert.deepEqual(heard, ['move 104,105', 'move 101,100']);
  });

  it('runs again when a key is pressed or let go, but not before the drag', () => {
    track(press(), handlers);
    key('keydown', 'Shift', { shiftKey: true });
    pointer('pointermove', 110, 120);
    key('keydown', 'Shift', { shiftKey: true });
    key('keydown', 'Shift', { shiftKey: true }, true);
    key('keydown', 'a', { shiftKey: true });
    key('keyup', 'Shift', {});
    assert.equal(key('keydown', 'Alt', { altKey: true }), false);
    assert.deepEqual(heard, ['move 110,120', 'move 110,120 shift', 'move 110,120', 'move 110,120 alt']);
  });

  it('runs again where the pointer is when the view scrolls or zooms, until it ends', () => {
    const scroller = new EventTarget() as HTMLElement;
    let zoomed = (): void => {};
    let watching = true;
    const view: DragView = {
      scroller,
      area: () => ({ left: 0, top: 0, right: 1000, bottom: 1000 }),
      onZoom(listener) {
        zoomed = listener;
        return () => { watching = false; };
      },
    };
    track(press(), handlers, { view });
    pointer('pointermove', 110, 120);
    scroller.dispatchEvent(new Event('scroll'));
    zoomed();
    key('keydown', 'Escape', {});
    scroller.dispatchEvent(new Event('scroll'));
    assert.deepEqual(heard, ['move 110,120', 'move 110,120', 'move 110,120', 'cancel']);
    assert.equal(watching, false);
  });
});

describe('scrolling at the edge', () => {
  it('pushes harder the deeper the pointer is in the strip', () => {
    assert.deepEqual([500, 32, 16, 0, -40, 984, 1200].map((at) => edgePush(at, 0, 1000)), [0, 0, -0.5, -1, -1, 0.5, 1]);
    assert.deepEqual([10, 5].map((at) => edgePush(at, 0, 40)), [0, -0.5]);
    assert.equal(edgePush(0, 0, 0), 0);
  });

  it('waits until the pointer has traveled and rested there', () => {
    const scrolled: [number, number][] = [];
    let frame: ((now: number) => void) | null = null;
    const stage: EdgePanStage = {
      area: () => ({ left: 0, top: 0, right: 1000, bottom: 1000 }),
      scrollBy: (dx, dy) => scrolled.push([dx, dy]),
      requestFrame(step) {
        frame = step;
        return 1;
      },
      cancelFrame() { frame = null; },
    };
    const run = (now: number): void => {
      const step = frame;
      frame = null;
      step?.(now);
    };
    const pan = edgePan(stage, { clientX: 500, clientY: 995 });
    pan.follow({ clientX: 500, clientY: 1000 });
    assert.equal(frame, null);
    pan.follow({ clientX: 500, clientY: 1010 });
    for (const now of [1000, 1050, 1100]) run(now);
    assert.deepEqual(scrolled, []);
    for (const now of [1150, 1200]) run(now);
    assert.deepEqual(scrolled, [[0, 36], [0, 36]]);
    pan.follow({ clientX: 500, clientY: 500 });
    run(1250);
    assert.equal(frame, null);
    assert.equal(scrolled.length, 2);
  });
});
