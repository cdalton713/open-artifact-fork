import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sizeInBoard, stackedSpot } from '../src/lib/drop-layout.ts';

const far = { x: 9999, y: 9999 };
const xs = (size: { w: number; h: number }, board: { w: number; h: number }, total: number) =>
  Array.from({ length: total }, (_, i) => stackedSpot(far, size, board, i, total).x);

describe('several files dropped into an artboard', () => {
  it('sizes one to 60% of the width at most, keeping its shape', () => {
    assert.deepEqual(sizeInBoard({ w: 2000, h: 1000 }, 390), { w: 234, h: 117 });
    assert.deepEqual(sizeInBoard({ w: 100, h: 50 }, 390), { w: 100, h: 50 });
    assert.deepEqual(sizeInBoard({ w: 2000, h: 1000 }, 40), { w: 48, h: 24 });
  });

  it('centres one on the point and keeps it inside', () => {
    const size = { w: 100, h: 50 };
    const board = { w: 400, h: 300 };
    assert.deepEqual(stackedSpot({ x: 200, y: 100 }, size, board, 0, 1), { x: 150, y: 75 });
    assert.deepEqual(stackedSpot(far, size, board, 0, 1), { x: 300, y: 250 });
    assert.deepEqual(stackedSpot({ x: -50, y: 0 }, size, board, 0, 1), { x: 0, y: 0 });
  });

  it('steps a stack within the room it has', () => {
    assert.deepEqual(xs({ w: 240, h: 100 }, { w: 400, h: 400 }, 3), [112, 136, 160]);
    assert.deepEqual(xs({ w: 240, h: 100 }, { w: 400, h: 400 }, 11), [0, 16, 32, 48, 64, 80, 96, 112, 128, 144, 160]);
    assert.deepEqual(xs({ w: 390, h: 100 }, { w: 400, h: 400 }, 3), [0, 5, 10]);
    assert.deepEqual(xs({ w: 500, h: 100 }, { w: 400, h: 400 }, 3), [0, 0, 0]);
  });
});
