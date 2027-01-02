import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeUndoOffers } from '../src/engine/undo-notices.ts';
import { viewNotices } from '../src/versions/view-notices.ts';
import { withKey } from '../src/versions/page-typeahead.ts';
import { UndoStack, type UndoEntry } from '../src/engine/undo-stack.ts';

const entry = (label: string): UndoEntry => ({ label, undo() {}, redo() {} });

test('a deletion borrows Undo once, only while its notification is current', () => {
  const stack = new UndoStack();
  const state = makeUndoOffers();
  const update = () => state.step(stack.top, stack.next, (e) => stack.holds(e));
  const log: string[] = [];
  const dismiss = state.add(() => log.push('earlier'), stack.top);
  state.add(() => log.push('recent'), stack.top);
  stack.push(entry('newer change'));
  update();
  assert.equal(state.take(), false);
  stack.undo();
  update();
  assert.equal(state.take(), true);
  dismiss();
  assert.equal(state.take(), false);
  assert.deepEqual(log, ['recent']);
  state.add(() => log.push('edit'), stack.top);
  state.type();
  assert.equal(state.take(), false);
  state.clear();
  assert.equal(state.take(), false);
});

test('early page names allow corrections, Enter and AltGr while leaving shortcuts and composition alone', () => {
  const key = { key: 'A', ctrlKey: false, altKey: false, metaKey: false, isComposing: false };
  const initial = { text: '', submit: false };
  const name = withKey(initial, key)!;
  assert.equal(name.text, 'A');
  assert.equal(withKey(name, { ...key, isComposing: true }), name);
  assert.equal(withKey(name, { ...key, keyCode: 229 }), name);
  assert.equal(withKey(name, { ...key, key: 'Enter', keyCode: 229 }), name);
  assert.equal(withKey(name, { ...key, metaKey: true }), null);
  assert.equal(withKey(name, { ...key, key: 'Enter' })?.submit, true);
  assert.deepEqual(withKey(name, { ...key, key: 'Backspace' }), initial);
  assert.equal(withKey(name, { ...key, key: '@', ctrlKey: true, altKey: true })?.text, 'A@');
  assert.equal(withKey(initial, { ...key, key: 'Escape' }), null);
});

test('a view switch queues notifications in order with a single three-second deadline', () => {
  let expire = () => {};
  let timers = 0;
  const events: string[] = [];
  const queue = viewNotices((release, ms) => {
    assert.equal(ms, 3000);
    expire = release;
    timers++;
    return () => timers--;
  });
  queue.hold();
  queue.after(() => events.push('opened'));
  queue.hold();
  queue.after(() => events.push('deleted'));
  assert.equal(timers, 1);
  assert.equal(events.length, 0);
  queue.finish();
  assert.deepEqual(events, ['opened', 'deleted']);
  assert.equal(timers, 0);
  queue.hold();
  queue.after(() => events.push('returned'));
  expire();
  queue.after(() => events.push('ready'));
  queue.hold();
  queue.after(() => events.push('discarded'));
  queue.stop();
  assert.deepEqual(events, ['opened', 'deleted', 'returned', 'ready']);
});
