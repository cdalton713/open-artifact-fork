import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isShiftMeant, shiftHeldAfter } from '../src/lib/soft-shift.ts';

const ipad = { platform: 'MacIntel', maxTouchPoints: 5 };
const mac = { platform: 'MacIntel', maxTouchPoints: 0 };
const tab = { key: 'Tab', shiftKey: true };
const enter = { key: 'Enter', shiftKey: true };
const written = { empty: false, selecting: false };

describe('Shift held by the on-screen keyboard', () => {
  it('does not turn Tab around', () => {
    assert.equal(isShiftMeant(tab, ipad, false, written), false);
  });

  it('leaves Enter alone in an empty cell or on selected text, and still breaks the line after text', () => {
    assert.equal(isShiftMeant(enter, ipad, false, { empty: true, selecting: false }), false);
    assert.equal(isShiftMeant(enter, ipad, false, { empty: false, selecting: true }), false);
    assert.equal(isShiftMeant(enter, ipad, false, written), true);
  });

  it('counts once a real Shift is held, and on a Mac always', () => {
    assert.equal(isShiftMeant(tab, ipad, true, written), true);
    assert.equal(isShiftMeant(tab, mac, false, written), true);
    assert.equal(isShiftMeant({ key: 'Tab', shiftKey: false }, ipad, true, written), false);
  });

  it('follows the real key', () => {
    const down = shiftHeldAfter(false, { type: 'keydown', key: 'Shift', shiftKey: true });
    assert.equal(down, true);
    assert.equal(shiftHeldAfter(down, { type: 'keydown', key: 'Tab', shiftKey: true }), true);
    assert.equal(shiftHeldAfter(down, { type: 'touchstart', shiftKey: true }), true);
    assert.equal(shiftHeldAfter(down, { type: 'keydown', key: 'a', shiftKey: false }), false);
    assert.equal(shiftHeldAfter(down, { type: 'keyup', key: 'Shift', shiftKey: false }), false);
    assert.equal(shiftHeldAfter(down, { type: 'blur' }), false);
    assert.equal(shiftHeldAfter(false, { type: 'keydown', key: 'Tab', shiftKey: true }), false);
  });
});
