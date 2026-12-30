import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guardPress } from '../src/objects/press.ts';

const mouse = { pointerId: 4, pointerType: 'mouse', buttons: 1, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false };
const gap = { ...mouse, buttons: 0 };

function drag(retain = false) {
  const view = new EventTarget();
  let ended = 0;
  const guard = guardPress(mouse, () => ended++, retain, view);
  const send = (name: string, fields = {}) => view.dispatchEvent(Object.assign(new Event(name), fields));
  return { guard, send, ended: () => ended };
}

test('missing buttons get one 200ms grace period, even as the pointer continues to move', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { guard, ended, send } = drag();
  assert.ok(guard.accepts(mouse));
  assert.equal(guard.accepts(gap), false);
  t.mock.timers.tick(199);
  assert.equal(guard.accepts(gap), false);
  send('keydown', { key: 'Shift' });
  send('keydown', { key: 'a', repeat: true });
  assert.equal(ended(), 0);
  t.mock.timers.tick(1);
  assert.equal(ended(), 1);
  assert.equal(guard.useEnd(gap), false);
  send('pagehide');
  assert.equal(ended(), 1);
});

test('a release fills in a missing move only with the original modifiers', () => {
  for (const changed of ['shiftKey', 'ctrlKey', 'metaKey', 'altKey', '']) {
    const { guard, ended } = drag();
    assert.ok(guard.accepts(mouse));
    assert.equal(guard.accepts(gap), false);
    assert.equal(guard.useEnd({ ...gap, [changed]: true }), changed === '');
    assert.equal(ended(), 0);
  }
  const { guard } = drag();
  guard.accepts(gap);
  assert.ok(guard.useEnd({ ...gap, altKey: true }));
});

test('touch and a new pressed move both clear the gap, other input ends an outstanding wait', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const point of [mouse, { ...gap, pointerType: 'touch' }]) {
    const { guard, ended } = drag();
    guard.accepts(gap);
    assert.ok(guard.accepts(point));
    t.mock.timers.tick(300);
    assert.equal(ended(), 0);
    assert.equal(guard.useEnd(point), false);
  }
  for (const type of ['keydown', 'pointerdown']) {
    const { guard, send, ended } = drag();
    send('pointerdown', { pointerType: 'pen', pointerId: 6, isPrimary: true });
    assert.equal(ended(), 0);
    guard.accepts(gap);
    send(type, { key: 'A', pointerId: 2 });
    assert.equal(ended(), 1);
    t.mock.timers.tick(500);
    assert.equal(ended(), 1);
  }
});

test('resizing a panel keeps its position and ends after three seconds away', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const panel = drag(true);
  panel.send('blur');
  t.mock.timers.tick(2999);
  assert.equal(panel.ended(), 0);
  panel.send('focus');
  t.mock.timers.tick(2);
  assert.equal(panel.ended(), 0);
  panel.guard.accepts(mouse);
  panel.send('blur');
  t.mock.timers.tick(3000);
  assert.equal(panel.ended(), 1);
  const layer = drag();
  layer.send('blur');
  layer.send('focus');
  assert.equal(layer.ended(), 1);
});
