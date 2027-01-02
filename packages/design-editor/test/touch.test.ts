import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { previewScale, rejectContact, staysTap, TOUCH_TAP_SLOP } from '../src/lib/touch.ts';

it('only filters palms after stylus use and allows exact boundaries', () => {
  assert.equal(rejectContact(false, null, 130, 32), false);
  assert.equal(rejectContact(true, null, 4, 4), true);
  assert.equal(rejectContact(false, 499, 10, 10), true);
  assert.equal(rejectContact(false, 500, 90, 90), false);
  assert.equal(rejectContact(false, 600, 32, 91), true);
  assert.equal(rejectContact(false, 600, 91, 32), true);
  assert.equal(previewScale(330, 0), 1);
  assert.equal(previewScale(330, 660), 0.5);
});

describe('touch tap slop', () => {
  it('keeps a wobbling finger a tap and turns a real move into a pan', () => {
    const start = { x: 100, y: 100 };
    assert.equal(staysTap(start, start), true);
    assert.equal(staysTap(start, { x: 105, y: 104 }), true);
    assert.equal(staysTap(start, { x: 100 + TOUCH_TAP_SLOP, y: 100 }), true);
    assert.equal(staysTap(start, { x: 107, y: 107 }), false);
    assert.equal(staysTap(start, { x: 80, y: 100 }), false);
  });
});
