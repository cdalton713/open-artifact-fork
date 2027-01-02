import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dragFrameEdge, zoomFromCorner } from '../src/lib/note-crop.ts';
import { dragCrop } from '../src/lib/crop.ts';

describe('resizing from the crop center', () => {
  const frame = { x: 0, y: 0, w: 100, h: 100 };
  it('moves the opposite side by the same amount until it reaches the picture', () => {
    assert.deepEqual(dragFrameEdge(frame, frame, 'e', -10, 0, true), { x: 10, y: 0, w: 80, h: 100 });
    assert.deepEqual(dragFrameEdge(frame, frame, 'e', -10, 0), { x: 0, y: 0, w: 90, h: 100 });
    assert.deepEqual(dragFrameEdge(frame, { x: -10, y: 0, w: 160, h: 100 }, 'se', 80, 5, true), { x: -10, y: 0, w: 120, h: 100 });
  });
  it('projects an off-axis pull onto the image diagonal without changing the center', () => {
    assert.deepEqual(zoomFromCorner(frame, frame, frame, 'se', 120, 100, undefined, true), { x: -10, y: -10, w: 120, h: 120 });
    assert.deepEqual(zoomFromCorner(frame, frame, frame, 'nw', 500, 500, undefined, true), frame);
  });
  it('applies the gesture to an inset and ignores Alt when panning', () => {
    const inset = { top: 4, left: 0, bottom: 4, right: 20 };
    assert.deepEqual(dragCrop(inset, 'e', -8, 0, 100, 80, false, true), { ...inset, left: 8, right: 28 });
    assert.deepEqual(dragCrop(inset, 'move', 5, 3, 100, 80, false, true), dragCrop(inset, 'move', 5, 3, 100, 80));
  });
});
