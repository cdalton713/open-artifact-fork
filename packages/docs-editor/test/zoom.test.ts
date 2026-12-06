import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ZOOM_STEPS, fitFactor, zoomFactor, zoomLabel } from '../src/page/zoom.ts';

describe('the page zoom', () => {
  it('offers the steps from half size to double', () => {
    assert.deepEqual(ZOOM_STEPS, [50, 75, 90, 100, 125, 150, 200]);
  });

  it('draws a step at its percent, and fit at what the room gives', () => {
    assert.equal(zoomFactor(125, 1), 1.25);
    assert.equal(zoomFactor('fit', 1.4), 1.4);
    assert.equal(zoomLabel(90, 1), '90%');
    assert.equal(zoomLabel('fit', 1.37), '137%');
  });

  it('fits the text to the room, between 50% and 200%', () => {
    assert.equal(fitFactor(1008, 672), 1.5);
    assert.equal(fitFactor(200, 672), 0.5);
    assert.equal(fitFactor(4000, 672), 2);
    assert.equal(fitFactor(0, 672), 1);
  });
});
