import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { newTablePlace } from '../src/lib/new-table.ts';

const overlaps = (a: { x: number; y: number; w: number; h: number }, b: typeof a): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe('where an added table goes', () => {
  it('stands against the left margin, halfway down', () => {
    assert.deepEqual(newTablePlace([], 3, 3), { x: 128, y: 426, w: 900, h: 228 });
  });

  it('is no wider than the slide between its margins', () => {
    assert.equal(newTablePlace([], 2, 5).w, 1500);
    assert.equal(newTablePlace([], 2, 8).w, 1664);
  });

  it('keeps clear of what is on the slide while there is room', () => {
    const title = { x: 128, y: 64, w: 1664, h: 500 };
    const place = newTablePlace([title], 3, 3);
    assert.equal(overlaps(place, title), false);
    assert.ok(place.y >= 564 && place.y + place.h <= 1080);
    const uneven = newTablePlace([{ x: 100.4, y: 300.6, w: 300.3, h: 420.9 }], 3, 3);
    assert.deepEqual([uneven.x, uneven.y], [Math.round(uneven.x), Math.round(uneven.y)]);
    assert.deepEqual(newTablePlace([{ x: 0, y: 0, w: 1920, h: 1080 }], 3, 3), newTablePlace([], 3, 3));
  });

  it('starts at the top when it is taller than the slide', () => {
    assert.equal(newTablePlace([], 20, 3).y, 0);
  });
});
