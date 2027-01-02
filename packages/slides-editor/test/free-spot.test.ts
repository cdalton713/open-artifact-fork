import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clearCenter, clearRect, SHRINKS } from '../src/lib/free-spot.ts';

const slide = { w: 1920, h: 1080 };
const size = { w: 120, h: 120 };
const middle = { x: 960, y: 540 };

describe('a clear spot for something new', () => {
  it('is the usual one while nothing is near it', () => {
    assert.deepEqual(clearCenter([], size, middle, slide), middle);
    assert.deepEqual(clearCenter([{ x: 100, y: 100, w: 300, h: 100 }], size, middle, slide), middle);
  });

  it('keeps 24 px away from what is there', () => {
    const beside = (gap: number) => [{ x: 960 + 60 + gap, y: 500, w: 200, h: 80 }];
    assert.deepEqual(clearCenter(beside(24), size, middle, slide), middle);
    assert.notDeepEqual(clearCenter(beside(23), size, middle, slide), middle);
  });

  it('is the nearest one, a whole number of 16 px steps away', () => {
    const spot = clearCenter([{ x: 900, y: 480, w: 120, h: 120 }], size, middle, slide);
    assert.ok(spot);
    assert.equal(Math.hypot(spot.x - middle.x, spot.y - middle.y), 144);
  });

  it('keeps 64 px off the edges, and is none when the slide is full', () => {
    const left = [{ x: 0, y: 0, w: 1730, h: 1080 }];
    assert.equal(clearCenter(left, size, middle, slide), undefined);
    const spot = clearRect([{ x: 0, y: 0, w: 1600, h: 1080 }], size, middle, slide);
    assert.ok(spot && spot.x >= 1624 && spot.x + spot.w <= 1856);
  });

  it('the nearest clear place keeps 24 px off what is there', () => {
    const taken = [{ x: 810, y: 390, w: 300, h: 300 }];
    const spot = clearRect(taken, { w: 300, h: 300 }, middle, slide);
    assert.deepEqual(spot, { x: 474, y: 390, w: 300, h: 300 });
    const beside = clearCenter([{ x: 700, y: 64, w: 520, h: 952 }], { w: 300, h: 300 }, middle, slide)!;
    assert.equal(beside.y, 540);
    assert.ok(700 - (beside.x + 150) >= 24);
  });

  it('two shapes put in one after the other do not overlap', () => {
    const shape = { w: 300, h: 300 };
    const first = clearRect([], shape, middle, slide)!;
    const second = clearRect([first], shape, middle, slide)!;
    assert.ok(second.x >= first.x + first.w + 24 || second.x + second.w + 24 <= first.x || second.y >= first.y + first.h + 24 || second.y + second.h + 24 <= first.y);
  });

  it('a picture shrinks step by step until it fits, and gives up after half', () => {
    const column = { x: 700, y: 0, w: 1220, h: 1080 };
    // 676 px stay clear of the column, 612 of them off the edge.
    assert.equal(clearRect([column], { w: 700, h: 400 }, middle, slide), undefined);
    assert.equal(clearRect([column], { w: 700, h: 400 }, middle, slide, SHRINKS)!.w, 560);
    assert.equal(clearRect([column], { w: 1200, h: 600 }, middle, slide, SHRINKS)!.w, 600);
    assert.equal(clearRect([{ x: 0, y: 0, w: 1920, h: 1080 }], { w: 700, h: 400 }, middle, slide, SHRINKS), undefined);
  });
});
