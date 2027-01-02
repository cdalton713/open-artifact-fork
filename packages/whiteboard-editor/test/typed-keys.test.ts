import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isTouchAppleDevice, meantChord, watchShiftKey } from '../src/elements/typed-keys.ts';

describe('isTouchAppleDevice', () => {
  it('is an iPhone, or an iPad under its Mac name', () => {
    assert.equal(isTouchAppleDevice({ platform: 'iPhone', maxTouchPoints: 5 }), true);
    assert.equal(isTouchAppleDevice({ platform: 'MacIntel', maxTouchPoints: 5 }), true);
  });

  it('is no Mac, and no touch screen of another platform', () => {
    assert.equal(isTouchAppleDevice({ platform: 'MacIntel', maxTouchPoints: 0 }), false);
    assert.equal(isTouchAppleDevice({ platform: 'Win32', maxTouchPoints: 10 }), false);
    assert.equal(isTouchAppleDevice({ platform: 'Linux armv81', maxTouchPoints: 5 }), false);
  });
});

describe('meantChord', () => {
  const caret = { empty: false, selected: false };
  const empty = { empty: true, selected: false };
  const selected = { empty: false, selected: true };

  it('takes Return as Return where the keyboard capitalized by itself', () => {
    assert.equal(meantChord('Shift+Return', empty, false, true), 'Return');
    assert.equal(meantChord('Shift+Return', selected, false, true), 'Return');
  });

  it('leaves Shift+Return after words as it came', () => {
    assert.equal(meantChord('Shift+Return', caret, false, true), 'Shift+Return');
  });

  it('takes Shift+Tab as Tab wherever no Shift key is down', () => {
    for (const field of [caret, empty, selected]) assert.equal(meantChord('Shift+Tab', field, false, true), 'Tab');
  });

  it('believes a Shift key that is down, and other devices', () => {
    assert.equal(meantChord('Shift+Return', empty, true, true), 'Shift+Return');
    assert.equal(meantChord('Shift+Tab', caret, true, true), 'Shift+Tab');
    assert.equal(meantChord('Shift+Return', empty, false, false), 'Shift+Return');
    assert.equal(meantChord('Shift+Tab', caret, false, false), 'Shift+Tab');
  });

  it('leaves other chords alone', () => {
    for (const chord of ['Return', 'Tab', 'Mod+Return', 'Mod+Shift+Return', 'Alt+Shift+Tab', 'Escape']) assert.equal(meantChord(chord, empty, false, true), chord);
  });
});

describe('watchShiftKey', () => {
  /** A window that takes listeners, and what fires them. */
  function fakeWindow() {
    const target = new EventTarget();
    const fire = (type: string, fields: { key?: string; shiftKey?: boolean } = {}) => target.dispatchEvent(Object.assign(new Event(type), fields));
    return { view: target as Window, fire };
  }

  it('counts only Shift itself going down, until it is let go', () => {
    const { view, fire } = fakeWindow();
    const watch = watchShiftKey(view);
    fire('keydown', { key: 'Enter', shiftKey: true });
    assert.equal(watch.held(), false);
    fire('keydown', { key: 'Shift', shiftKey: true });
    assert.equal(watch.held(), true);
    fire('keydown', { key: 'Enter', shiftKey: true });
    assert.equal(watch.held(), true);
    fire('keyup', { key: 'Enter', shiftKey: true });
    assert.equal(watch.held(), true);
    fire('keyup', { key: 'Shift', shiftKey: false });
    assert.equal(watch.held(), false);
  });

  it('forgets a Shift let go unseen: a touch or key without it, or a window left', () => {
    const { view, fire } = fakeWindow();
    const watch = watchShiftKey(view);
    for (const [type, fields] of [['touchstart', { shiftKey: false }], ['keydown', { key: 'a', shiftKey: false }], ['blur', {}]] as const) {
      fire('keydown', { key: 'Shift', shiftKey: true });
      assert.equal(watch.held(), true);
      fire(type, fields);
      assert.equal(watch.held(), false, type);
    }
  });

  it('is one watch per window', () => {
    const { view } = fakeWindow();
    assert.equal(watchShiftKey(view), watchShiftKey(view));
    assert.notEqual(watchShiftKey(view), watchShiftKey(fakeWindow().view));
  });
});
