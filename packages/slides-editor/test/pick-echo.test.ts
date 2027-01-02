import assert from 'node:assert/strict';
import { it } from 'node:test';
import { isEcho, NO_PICKS, picked, type PickTrail } from '../src/lib/pick-echo.ts';

const [A, B, C, D] = ['#110000', '#220000', '#330000', '#440000'];
const trail = [A, B, C].reduce(picked, NO_PICKS);
const ended: PickTrail = { ...trail, endedAt: 1000 };

it('passes over the earlier colors of a drag for half a second after it', () => {
  assert.equal(isEcho(ended, A, 1200), true);
  assert.equal(isEcho(ended, 'rgb(34, 0, 0)', 1200), true);
  assert.equal(isEcho(ended, A, 1600), false);
});

it('follows the last color, and one the drag never went through', () => {
  assert.equal(isEcho(ended, C, 1200), false);
  assert.equal(isEcho(ended, D, 1200), false);
  assert.equal(isEcho(NO_PICKS, A, 0), false);
});

it('passes over them however long the drag takes', () => {
  assert.equal(isEcho(trail, A, 1e9), true);
});

it('counts a color picked again as the latest', () => {
  const back = picked(ended, A);
  assert.deepEqual(back, { colors: [B, C, A], endedAt: null });
  assert.equal(isEcho(back, A, 1200), false);
  assert.equal(isEcho(back, C, 1200), true);
});
