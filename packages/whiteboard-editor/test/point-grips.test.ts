import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pointGripHitPx } from '../src/lib/point-grips.ts';

describe('the press area of the grips on an arrow', () => {
  const across = (length: number) => [{ x: 10, y: 5 }, { x: 10 + length, y: 5 }, { x: 10 + length / 2, y: 5 }];

  it('is 24 px on a long arrow and shrinks to the grip itself on a short one', () => {
    assert.equal(pointGripHitPx(across(300), 1, false), 24);
    assert.equal(pointGripHitPx(across(48), 1, false), 24);
    assert.equal(pointGripHitPx(across(30), 1, false), 15);
    assert.equal(pointGripHitPx(across(30), 2, false), 24);
    assert.equal(pointGripHitPx(across(4), 1, false), 10);
    assert.equal(pointGripHitPx([], 1, false), 10);
  });

  it('goes by the longer way across the points', () => {
    assert.equal(pointGripHitPx([{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 4, y: -36 }], 1, false), 18);
  });

  it('is 40 px for a finger, however short the arrow', () => {
    assert.equal(pointGripHitPx(across(4), 1, true), 40);
  });
});
