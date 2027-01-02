import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clipTarget, isShare, keepInside, pinSpot, shareOf } from '../src/lib/comment-place.ts';

const page = { x: 0, y: 0, w: 1920, h: 1080 };
const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });

describe('a pin on an element', () => {
  const card = box(200, 100, 400, 200);
  const at = shareOf(card, { x: 300, y: 250 });

  it('is kept as a share of its box', () => {
    assert.deepEqual(at, [0.25, 0.75]);
    assert.deepEqual(shareOf(box(0, 0, 3, 0), { x: 1, y: 5 }), [0.3333, 0]);
  });

  it('goes along when the element moves or grows', () => {
    assert.deepEqual(pinSpot({ x: 300, y: 250, at }, page, card), { x: 300, y: 250 });
    assert.deepEqual(pinSpot({ x: 300, y: 250, at }, page, box(900, 500, 400, 200)), { x: 1000, y: 650 });
    assert.deepEqual(pinSpot({ x: 300, y: 250, at }, page, box(200, 100, 800, 400)), { x: 400, y: 400 });
  });

  it('falls back to its point when the element is not drawn, or the anchor has no share', () => {
    assert.deepEqual(pinSpot({ x: 300, y: 250, at }, page, null), { x: 300, y: 250 });
    assert.deepEqual(pinSpot({ x: 300, y: 250 }, page, box(900, 500, 400, 200)), { x: 300, y: 250 });
  });

  it('without a point sits in the top-right corner of the element, else of the slide', () => {
    assert.deepEqual(pinSpot({}, page, card), { x: 592, y: 108 });
    assert.deepEqual(pinSpot({}, page, null), { x: 1872, y: 48 });
  });

  it('reads only two shares from 0 to 1', () => {
    assert.equal(isShare([0, 1]), true);
    for (const bad of [null, 0.5, [0.5], [0.5, 1.2], [-0.1, 0], ['0', 0], [NaN, 0], [0, 0, 0]]) assert.equal(isShare(bad), false, JSON.stringify(bad));
  });
});

describe('a pin stays on the slide, then on its element', () => {
  it('for an element half beside the slide', () => {
    const half = box(1720, 400, 400, 200);
    assert.deepEqual(keepInside({ x: 2050, y: 500 }, page, half), { x: 1912, y: 500 });
    assert.deepEqual(pinSpot({}, page, half), { x: 1912, y: 408 });
    assert.deepEqual(keepInside({ x: -40, y: 1200 }, page), { x: 8, y: 1072 });
  });

  it('halfway across an element too thin to keep clear of its edges', () => {
    assert.deepEqual(keepInside({ x: 500, y: 300 }, page, box(500, 200, 10, 300)), { x: 505, y: 300 });
    assert.deepEqual(keepInside({ x: 500, y: 300 }, page, box(400, 300, 300, 0)), { x: 500, y: 300 });
  });
});

describe('the part of an element a comment is offered on', () => {
  it('ends at the edge of the slide', () => {
    assert.deepEqual(clipTarget(box(1720, 400, 400, 200), page, null), box(1720, 400, 200, 200));
    assert.deepEqual(clipTarget(box(-100, -50, 300, 100), page, null), box(0, 0, 200, 50));
  });

  it('is the whole element when all of it is beside the slide, while it is in view', () => {
    const beside = box(2000, 400, 100, 100);
    assert.deepEqual(clipTarget(beside, page, box(-200, -100, 2400, 1300)), beside);
    assert.equal(clipTarget(beside, page, box(0, 0, 1900, 1080)), null);
  });

  it('ends where the stage shows no more of it, and is nothing out of view', () => {
    const view = box(0, 300, 1920, 500);
    assert.deepEqual(clipTarget(box(100, 200, 400, 200), page, view), box(100, 300, 400, 100));
    assert.equal(clipTarget(box(100, 0, 400, 200), page, view), null);
    assert.equal(clipTarget(box(100, 400, 400, 0), page, view), null);
  });
});
