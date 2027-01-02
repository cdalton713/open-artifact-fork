import assert from 'node:assert/strict';
import { test } from 'node:test';
import { placeAt, placeText, placeTogether } from '../src/lib/insert-place.ts';

const SLIDE = { w: 1920, h: 1080 };

test('a clicked text box starts at the click and stops at the edge', () => {
  assert.deepEqual(placeText({ x: 1800, y: 500 }, 48, SLIDE), { x: 1800, y: 476, w: 120, h: 48 });
  assert.deepEqual(placeText({ x: 1900, y: 1075 }, 48, SLIDE), { x: 1800, y: 1032, w: 120, h: 48 });
  assert.deepEqual(placeText({ x: 300, y: 10 }, 48, SLIDE), { x: 300, y: 0, w: 800, h: 48 });
});

test('a right-to-left slide grows the box leftward from the click', () => {
  const box = placeText({ x: 1800, y: 500 }, 48, SLIDE, undefined, true);
  assert.equal(box.x + box.w, 1800);
  assert.equal(box.w, 800);
  assert.deepEqual(placeText({ x: 60, y: 500 }, 48, SLIDE, undefined, true), { x: 0, y: 476, w: 120, h: 48 });
});

test('a drag sets the width', () => {
  assert.deepEqual(placeText({ x: 900, y: 500 }, 48, SLIDE, 400), { x: 400, y: 476, w: 500, h: 48 });
});

test('a click off the slide puts the box there', () => {
  assert.equal(placeText({ x: 900, y: 1160 }, 48, SLIDE).y, 1136);
  assert.deepEqual(placeText({ x: 2000, y: 500 }, 48, SLIDE), { x: 2000, y: 476, w: 800, h: 48 });
  // 500 px of board to the left of the slide: the box fills them and stops at the edge.
  assert.deepEqual(placeText({ x: -500, y: 500 }, 48, SLIDE), { x: -500, y: 476, w: 500, h: 48 });
  assert.deepEqual(placeText({ x: -100, y: 500 }, 48, SLIDE), { x: -400, y: 476, w: 400, h: 48 });
});

test('several things put down together stay on the slide, each at its own place', () => {
  const size = { w: 600, h: 400 };
  const placed = Array.from({ length: 10 }, (_, n) => placeAt({ x: 1900, y: 1060 }, size, SLIDE, n, 10));
  assert.equal(new Set(placed.map((r) => `${r.x} ${r.y}`)).size, 10);
  for (const r of placed) assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 1920 && r.y + r.h <= 1080);
  assert.equal(placed[1]!.x - placed[0]!.x, 32);
  const tall = Array.from({ length: 10 }, (_, n) => placeAt({ x: 960, y: 540 }, { w: 600, h: 990 }, SLIDE, n, 10).y);
  assert.deepEqual([tall[0], tall[1], tall[9]], [0, 10, 90]);
});

test('off the slide things keep the place they were dropped at', () => {
  assert.deepEqual(placeAt({ x: 2200, y: 500 }, { w: 300, h: 200 }, SLIDE, 1, 3), { x: 2082, y: 432, w: 300, h: 200 });
});

test('the first of several takes the place it goes in instead of, the others go around the middle', () => {
  const [middle, box] = [{ x: 960, y: 540 }, { x: 1400, y: 100, w: 300, h: 300 }];
  const size = { w: 600, h: 400 };
  const placed = Array.from({ length: 3 }, (_, n) => placeTogether(middle, size, SLIDE, n, 3, box));
  assert.deepEqual(placed[0], { x: 1400, y: 150, w: 300, h: 200 });
  assert.deepEqual(placed.slice(1), [placeAt(middle, size, SLIDE, 0, 2), placeAt(middle, size, SLIDE, 1, 2)]);
  assert.deepEqual(placeTogether(middle, size, SLIDE, 1, 3), placeAt(middle, size, SLIDE, 1, 3));
});

test('a small picture grows to fill the place it goes into', () => {
  assert.deepEqual(placeTogether({ x: 0, y: 0 }, { w: 60, h: 40 }, SLIDE, 0, 1, { x: 100, y: 100, w: 600, h: 600 }), { x: 100, y: 200, w: 600, h: 400 });
});
