import assert from 'node:assert/strict';
import { test } from 'node:test';
import { watchPagePresence, type PresenceWindow } from '../src/page-presence.ts';

function fakeWindow() {
  const listeners = new Map<string, (event: { pointerType: string }) => void>();
  const timers = new Map<number, () => void>();
  const state = { focus: false, inFrame: false };
  let ids = 0;
  const target = {
    addEventListener: (name: string, listener: (event: { pointerType: string }) => void) => void listeners.set(name, listener),
    removeEventListener: (name: string) => void listeners.delete(name),
  };
  const win: PresenceWindow = {
    ...target,
    setTimeout: (run) => {
      timers.set(++ids, run);
      return ids;
    },
    clearTimeout: (timer) => void timers.delete(timer),
    document: {
      hasFocus: () => state.focus,
      get activeElement() {
        return { tagName: state.inFrame ? 'IFRAME' : 'BODY' };
      },
      documentElement: target,
    },
  };
  const send = (name: string, pointerType = 'mouse') => listeners.get(name)!({ pointerType });
  /** Runs the timers now waiting. */
  const pass = () => {
    const due = [...timers.values()];
    timers.clear();
    for (const run of due) run();
  };
  return { win, state, listeners, timers, send, pass };
}

function watched() {
  const page = fakeWindow();
  let here = true;
  const stop = watchPagePresence((now) => (here = now), page.win);
  return { ...page, stop, here: () => here };
}

test('the person is in the page while the pointer is over it or it has the focus', () => {
  const page = watched();
  assert.equal(page.here(), false);
  page.send('pointerenter');
  assert.equal(page.here(), true);
  page.state.focus = true;
  page.send('pointerleave');
  assert.equal(page.here(), true, 'the focus is still in it');
  page.state.focus = false;
  page.send('blur');
  page.pass();
  assert.equal(page.here(), false);
  page.stop();
  assert.equal(page.listeners.size + page.timers.size, 0);
});

test('a finger passing over the page is not the pointer resting on it', () => {
  const page = watched();
  page.send('pointerenter', 'touch');
  assert.equal(page.here(), false);
  page.stop();
});

test('leaving from a frame inside the page is noticed without an event', () => {
  const page = watched();
  Object.assign(page.state, { focus: true, inFrame: true });
  page.send('focus');
  page.pass();
  assert.equal(page.here(), true);
  page.pass();
  assert.equal(page.here(), true);
  page.state.focus = false;
  page.pass();
  assert.equal(page.here(), false);
  assert.equal(page.timers.size, 0, 'nothing is watched once the person is elsewhere');
  page.stop();
});
