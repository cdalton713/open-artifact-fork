import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { followTouch, PICK_UP_MS } from '../src/components/stage/touch-press.ts';

const press = { clientX: 100, clientY: 100, pointerId: 1, pointerType: 'touch', isPrimary: true };

const send = (type: string, fields: object = {}): Event => {
  const event = Object.assign(new Event(type, { cancelable: true }), { pointerId: 1, clientX: 100, clientY: 100, ...fields });
  window.dispatchEvent(event);
  return event;
};

describe('a finger on the stage', () => {
  const global = globalThis as { window?: unknown };
  let heard: string[] = [];
  const says = (word: string) => () => void heard.push(word);
  beforeEach(() => {
    global.window = new EventTarget();
    heard = [];
    mock.timers.enable({ apis: ['setTimeout'] });
  });
  afterEach(() => {
    mock.timers.reset();
    delete global.window;
  });

  it('taps when it is let go near where it went down', () => {
    followTouch(press, { tap: says('tap'), pickUp: says('up') });
    send('pointermove', { clientX: 104, clientY: 104 });
    send('pointerup', { clientX: 104, clientY: 104 });
    mock.timers.tick(PICK_UP_MS);
    assert.deepEqual(heard, ['tap']);
  });

  it('picks up what it rests on, and is no tap after that', () => {
    followTouch(press, { tap: says('tap'), pickUp: says('up') });
    mock.timers.tick(PICK_UP_MS - 1);
    assert.deepEqual(heard, []);
    mock.timers.tick(1);
    send('pointerup');
    assert.deepEqual(heard, ['up']);
  });

  it('leaves the view to scroll under it unless there is something to drag', () => {
    followTouch(press, { tap: says('tap'), pickUp: says('up') });
    assert.equal(send('touchmove').defaultPrevented, false);
    send('pointermove', { clientX: 109 });
    mock.timers.tick(PICK_UP_MS);
    send('pointerup', { clientX: 109 });
    assert.deepEqual(heard, []);

    followTouch(press, { tap: says('tap'), pickUp: says('up'), drag: says('drag') });
    assert.equal(send('touchmove').defaultPrevented, true);
    send('pointermove', { clientX: 105, clientY: 96 });
    mock.timers.tick(PICK_UP_MS);
    assert.deepEqual(heard, ['drag']);
    assert.equal(send('touchmove').defaultPrevented, false);
  });

  it('is still a tap after a rest where nothing can be picked up', () => {
    followTouch(press, { tap: says('tap') });
    mock.timers.tick(PICK_UP_MS * 2);
    send('pointerup');
    assert.deepEqual(heard, ['tap']);
  });

  it('gives way to a second finger and to the browser', () => {
    followTouch(press, { tap: says('tap'), pickUp: says('up'), drag: says('drag') });
    send('pointerdown', { pointerId: 2 });
    send('pointerup');
    followTouch(press, { tap: says('tap'), pickUp: says('up') });
    send('pointercancel');
    followTouch({ ...press, isPrimary: false }, { tap: says('tap'), pickUp: says('up') });
    mock.timers.tick(PICK_UP_MS);
    send('pointerup');
    assert.deepEqual(heard, []);
  });
});
