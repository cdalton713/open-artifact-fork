import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { followPress } from '../src/lib/pointer-end.ts';

function scenario(mode: 'cancel' | 'commit' | 'zoom' = 'cancel') {
  let now = 0;
  let count = 0;
  const tasks = new Map<number, { fn(): void; at: number }>();
  const view = Object.assign(new EventTarget(), {
    setTimeout(fn: () => void, delay: number) {
      tasks.set(++count, { fn, at: now + delay });
      return count;
    },
    clearTimeout(id: number) { tasks.delete(id); },
  });
  const tick = (ms: number) => {
    now += ms;
    for (const [id, task] of tasks) if (now >= task.at) {
      tasks.delete(id);
      task.fn();
    }
  };
  const owner = Object.assign(new EventTarget() as Element, {
    isConnected: true,
    ownerDocument: { defaultView: view, hasFocus: () => false, hidden: false },
    contains: () => true,
    setPointerCapture() {},
    hasPointerCapture: () => false,
  });
  const log: string[] = [];
  const event = (name: string, x: number, buttons = 1, extras: Partial<PointerEvent> = {}) =>
    Object.assign(new Event(name), { pointerId: 1, pointerType: 'mouse', clientX: x, buttons, shiftKey: false }, extras);
  const stop = followPress(event('pointerdown', 0) as PointerEvent, owner, {
    keepLast: mode === 'commit',
    captureOnly: mode === 'zoom',
    move: sample => log.push('move ' + sample.clientX),
    release: sample => log.push('end ' + sample.clientX),
    cancel: () => log.push('cancel'),
  });
  return {
    tick, log, stop, owner,
    send: (...args: Parameters<typeof event>) => view.dispatchEvent(event(...args)),
    key: (key: string, repeat = false) => view.dispatchEvent(Object.assign(new Event('keydown'), { key, repeat })),
  };
}

describe('finishing a drag', () => {
  for (const pointerType of ['mouse', 'pen']) {
    for (const shiftKey of [true, false]) {
      it(`checks the last ${pointerType} modifiers after a missed button (Shift ${shiftKey})`, () => {
        const { send, tick, log } = scenario();
        send('pointermove', 10, 1, { pointerType });
        send('pointermove', 17, 0, { pointerType });
        send('pointermove', 26, 0, { pointerType });
        tick(199);
        assert.deepEqual(log, ['move 10']);
        send('pointerup', 24, 0, { pointerType, shiftKey });
        send('lostpointercapture', 24, 0);
        tick(200);
        assert.deepEqual(log, shiftKey ? ['move 10', 'end 10'] : ['move 10', 'move 24', 'end 24']);
      });
    }
  }

  it('lets touch through and resumes after a button returns', () => {
    const { send, tick, log } = scenario();
    send('pointermove', 7, 0, { pointerType: 'touch' });
    send('pointermove', 11, 0);
    send('pointermove', 13, 1);
    tick(200);
    send('pointerup', 14, 0);
    assert.deepEqual(log, ['move 7', 'move 13', 'end 14']);
  });

  for (const action of ['timeout', 'new press', 'keyboard', 'blur', 'cancel', 'detached', 'stop']) {
    it(`ends once on ${action}`, () => {
      const { send, log, owner, stop, key, tick } = scenario();
      send('pointermove', 12, 1);
      send('pointermove', 17, 0);
      switch (action) {
        case 'timeout': tick(200); break;
        case 'new press': send('pointerdown', 22); break;
        case 'keyboard': key('a'); break;
        case 'blur': send('blur', 0); send('focus', 0); break;
        case 'cancel': send('pointercancel', 23, 0); break;
        case 'detached': owner.isConnected = false; send('pointermove', 24); break;
        case 'stop': stop(); break;
      }
      send('pointerup', 30, 0);
      tick(10000);
      assert.deepEqual(log, action === 'stop' ? ['move 12'] : ['move 12', 'cancel']);
    });
  }

  it('retains a column width after a missed release or a long blur', () => {
    for (const event of ['pointermove', 'blur']) {
      const { log, tick, send } = scenario('commit');
      send('pointermove', 11);
      send(event, 99, 0);
      tick(event === 'blur' ? 3000 : 200);
      assert.deepEqual(log, ['move 11', 'end 11']);
    }
  });

  it('accepts an outside zoom release while waiting and ignores a different pointer and repeated keys', () => {
    const { log, tick, send, key } = scenario('zoom');
    send('pointermove', 4);
    send('lostpointercapture', 10, 0);
    key('Shift');
    key('x', true);
    send('pointerup', 13, 0, { pointerId: 2 });
    tick(199);
    send('pointerup', 18, 0);
    assert.deepEqual(log, ['move 4', 'end 18']);
  });
});
