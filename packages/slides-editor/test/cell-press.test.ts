import assert from 'node:assert/strict';
import { it } from 'node:test';
import { nearestInside } from '../src/lib/cell-press.ts';

it('a press beside the words of a cell lands on the nearest of them', () => {
  const words = { left: 100, top: 50, right: 200, bottom: 90 };
  assert.deepEqual(nearestInside(words, 150, 70), { x: 150, y: 70 });
  assert.deepEqual(nearestInside(words, 10, 10), { x: 101, y: 51 });
  assert.deepEqual(nearestInside(words, 500, 500), { x: 199, y: 89 });
  assert.deepEqual(nearestInside(words, 200, 50), { x: 199, y: 51 });
});
