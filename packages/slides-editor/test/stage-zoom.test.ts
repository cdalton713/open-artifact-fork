import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { boundedZoom, maxStageScale, minStageScale, steppedZoom, type Zoom } from '../src/lib/stage-zoom.ts';

/** Where `steps` from `zoom` lead, one after another. */
function walk(zoom: Zoom, steps: (1 | -1)[], fit: number, phone = false): Zoom[] {
  let at = zoom;
  return steps.map((direction) => (at = steppedZoom(at === 'fit' ? fit : at, direction, fit, phone)));
}

describe('how far the stage zooms', () => {
  it('goes out to a quarter of the fitted slide, and no farther than the fit on a phone', () => {
    assert.deepEqual([minStageScale(0.5, false), minStageScale(0.5, true)], [0.125, 0.5]);
    assert.deepEqual([maxStageScale(0.05), maxStageScale(0.5)], [1, 8]);
    assert.deepEqual([boundedZoom(0.01, 0.5, false), boundedZoom(0.3, 0.5, false), boundedZoom(100, 0.5, false)], [0.125, 0.3, 8]);
    assert.equal(boundedZoom(0.3, 0.5, true), 'fit');
  });

  it('keeps following the window only at the fit itself', () => {
    assert.deepEqual([boundedZoom(0.5, 0.5, false), boundedZoom('fit', 0.5, false), boundedZoom(0.499, 0.5, false)], ['fit', 'fit', 0.499]);
    assert.equal(boundedZoom(1, 1.2, false), 1);
  });
});

describe('a zoom step', () => {
  it('goes on below the fit and stops there on the way back', () => {
    assert.deepEqual(walk('fit', [-1, -1, -1], 0.5), [0.25, 0.125, 0.125]);
    assert.deepEqual(walk(0.25, [1, 1], 0.5), ['fit', 0.75]);
  });

  it('never passes a fit between two stops', () => {
    assert.deepEqual(walk(0.75, [-1, -1, 1, 1], 0.6), ['fit', 0.5, 'fit', 0.75]);
  });

  it('counts a zoom that reads as the fit as being there', () => {
    assert.deepEqual(walk(0.603, [1], 0.6), [0.75]);
    assert.deepEqual(walk(0.603, [-1], 0.6), [0.5]);
  });

  it('stops at the fit on a phone', () => {
    assert.deepEqual(walk(0.75, [-1, -1], 0.6, true), ['fit', 'fit']);
  });
});
