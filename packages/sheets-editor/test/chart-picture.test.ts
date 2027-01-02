import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pictureSize } from '../src/chart-frame/picture.ts';
import { pixelsFromFrame, zoomOnScreen } from '../src/charts/frame-messages.ts';

describe('the picture of a copied chart', () => {
  it('has twice the pixels of the size on screen, and never under twice the size the chart is laid out at', () => {
    assert.deepEqual(pictureSize(320, 200, 1), { width: 640, height: 400 });
    assert.deepEqual(pictureSize(320, 200, 1.5), { width: 960, height: 600 });
    assert.deepEqual(pictureSize(320, 200, 0.5), { width: 640, height: 400 });
  });

  it('is one the page takes: no side of a large chart passes its bound', () => {
    const size = pictureSize(4000, 40, 2);
    assert.deepEqual(size, { width: 4096, height: 41 });
    assert.notEqual(pixelsFromFrame({ ...size, pixels: new ArrayBuffer(size.width * size.height * 4) }), null);
  });

  it('is asked for at the size the frame shows at, the zoom of what holds it included', () => {
    const frame = (clientWidth: number, shownWidth: number) => ({ clientWidth, getBoundingClientRect: () => ({ width: shownWidth }) as DOMRect });
    assert.equal(zoomOnScreen(frame(320, 480)), 1.5);
    assert.equal(zoomOnScreen(frame(0, 0)), 1);
  });
});
