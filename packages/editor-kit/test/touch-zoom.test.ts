/** Tests of what fingers on a canvas come to: a tap on a control, a pan, a pinch. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createFingers, FINGER_SLOP, type ScreenPoint } from '../src/touch-zoom.ts';

const moved = (...at: [number, number, number][]): Map<number, ScreenPoint> => new Map(at.map(([id, x, y]) => [id, { x, y }]));

describe('createFingers', () => {
  it('leaves a press on a button alone, also when the finger trembles', () => {
    const fingers = createFingers();
    fingers.down(1, { x: 100, y: 100 }, true);
    assert.equal(fingers.move(moved([1, 100 + FINGER_SLOP, 100])), null);
    fingers.up(1);
    assert.equal(fingers.count(), 0);
  });

  it('pans from a button once the finger has gone further than a tap', () => {
    const fingers = createFingers();
    fingers.down(1, { x: 100, y: 100 }, true);
    fingers.move(moved([1, 108, 100]));
    assert.deepEqual(fingers.move(moved([1, 120, 104])), { fingers: 1, from: { x: 108, y: 100 }, to: { x: 120, y: 104 }, spread: 1 });
    // Back where it started it is still no tap.
    assert.notEqual(fingers.move(moved([1, 100, 100])), null);
  });

  it('pinches as soon as a second finger is down, from a button too', () => {
    const fingers = createFingers();
    fingers.down(1, { x: 100, y: 100 }, true);
    fingers.down(2, { x: 200, y: 100 }, false);
    assert.deepEqual(fingers.move(moved([1, 50, 100], [2, 250, 100])), { fingers: 2, from: { x: 150, y: 100 }, to: { x: 150, y: 100 }, spread: 2 });
    assert.deepEqual(fingers.move(moved([2, 150, 100])), { fingers: 2, from: { x: 150, y: 100 }, to: { x: 100, y: 100 }, spread: 1 });
  });

  it('measures a new pinch from where the fingers are, and keeps a third finger out of it', () => {
    const fingers = createFingers();
    fingers.down(1, { x: 0, y: 0 }, false);
    fingers.down(2, { x: 100, y: 0 }, false);
    fingers.move(moved([2, 200, 0]));
    fingers.down(3, { x: 0, y: 500 }, false);
    assert.equal(fingers.move(moved([3, 0, 900]))?.spread, 1);
    fingers.up(1);
    assert.equal(fingers.move(moved([2, 200, 0]))?.spread, 1);
    fingers.up(3);
    assert.deepEqual(fingers.move(moved([2, 210, 5])), { fingers: 1, from: { x: 200, y: 0 }, to: { x: 210, y: 5 }, spread: 1 });
  });

  it('takes the first distance for the start when both fingers landed on one point', () => {
    const fingers = createFingers();
    fingers.down(1, { x: 10, y: 10 }, false);
    fingers.down(2, { x: 10, y: 10 }, false);
    assert.equal(fingers.move(moved([2, 60, 10]))?.spread, 1);
    assert.equal(fingers.move(moved([2, 110, 10]))?.spread, 2);
  });
});
