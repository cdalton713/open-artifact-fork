import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resized, shownHeight, shownWidth } from '../src/embeds/size.ts';

const box = { width: 672, height: 380 };
const room = { widest: 672, natural: 380 };

test('a box is as wide as the text unless a width was set, which the text still bounds', () => {
  assert.equal(shownWidth(0, 672), 672);
  assert.equal(shownWidth(420, 672), 420);
  assert.equal(shownWidth(900, 672), 672);
  assert.equal(shownWidth(100, 672), 240);
  assert.equal(shownWidth(420, 200), 200);
});

test('a box is as high as its page asks unless a height was set', () => {
  assert.equal(shownHeight(0, 441), 441);
  assert.equal(shownHeight(0, 40), 120);
  assert.equal(shownHeight(0, 9000), 2000);
  assert.equal(shownHeight(300, 441), 300);
  assert.equal(shownHeight(60, 441), 120);
  assert.equal(shownHeight(5000, 441), 2000);
});

test('a drag sets the sides it holds, within bounds', () => {
  assert.deepEqual(resized(box, { x: -200, y: 50 }, 'width', room), { width: 472 });
  assert.deepEqual(resized(box, { x: -200, y: 50.4 }, 'height', room), { height: 430 });
  assert.deepEqual(resized(box, { x: -200, y: 50 }, 'both', room), { width: 472, height: 430 });
  assert.deepEqual(resized(box, { x: -900, y: -900 }, 'both', room), { width: 240, height: 120 });
  assert.deepEqual(resized(box, { x: 0, y: 5000 }, 'height', room), { height: 2000 });
});

test('near the text\u2019s width or the page\u2019s own height the size goes back to following it', () => {
  assert.deepEqual(resized({ width: 420, height: 300 }, { x: 246, y: 74 }, 'both', room), { width: 0, height: 0 });
  assert.deepEqual(resized({ width: 420, height: 300 }, { x: 240, y: 72 }, 'both', room), { width: 660, height: 372 });
  assert.deepEqual(resized(box, { x: 3, y: 0 }, 'width', room), {}, 'a full width that was not moved away from stays as written');
});
