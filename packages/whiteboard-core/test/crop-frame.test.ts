import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  adjustedImageCrop, centeredImageClips, DEFAULT_IMAGE_CROP, imageCropRect, limitCropFrame, MAX_ELEMENT_SIZE,
  normalizeImageCrop, resizeCropViewport, resizeImageCropFromCorner, savedImageCrop, supportsImageCrop,
} from '../src/index.ts';

const square = { w: 100, h: 100 };
const fill = { zoom: 2, x: 0.5, y: 0.5 };

describe('crop handles', () => {
  it('moves both opposite edges with Alt and limits both to the picture', () => {
    const drag = (dx: number, centered: boolean) => resizeCropViewport(square, square, fill, 'e', dx, 0, 1, centered).frame;
    assert.deepEqual(drag(-20, false), { x: 0, y: 0, w: 80, h: 100 });
    assert.deepEqual(drag(-20, true), { x: 20, y: 0, w: 60, h: 100 });
    assert.deepEqual(drag(110, true), { x: -50, y: 0, w: 200, h: 100 });
  });

  it('scales an off-center image without exposing the empty paper', () => {
    const larger = resizeImageCropFromCorner(square, square, DEFAULT_IMAGE_CROP, 'se', 25, 25, true);
    assert.deepEqual(larger, { zoom: 1.5, x: 0.5, y: 0.5 });
    const smaller = resizeImageCropFromCorner(square, square, { ...fill, x: 0.8 }, 'ne', -500, 500, true);
    const rect = imageCropRect(square, square, smaller);
    assert.ok(rect.x <= 0 && rect.x + rect.w >= 100 && rect.y <= 0 && rect.y + rect.h >= 100);
  });

  it('interpolates the origin at the element limit', () => {
    const size = MAX_ELEMENT_SIZE;
    const actual = limitCropFrame({ x: -700, y: -12, w: size + 600, h: 800 }, { x: 100, y: 5, w: size - 200, h: 450 });
    assert.deepEqual(actual, { x: -100, y: -12, w: size, h: 800 });
  });

  it('round-trips a centered crop when the default fit removes pixels', () => {
    const wide = { w: 200, h: 100 };
    assert.deepEqual(normalizeImageCrop(DEFAULT_IMAGE_CROP), DEFAULT_IMAGE_CROP);
    assert.equal(adjustedImageCrop(DEFAULT_IMAGE_CROP), undefined);
    assert.equal(centeredImageClips(wide, { w: 800, h: 400 }), false);
    assert.deepEqual(savedImageCrop(wide, square, DEFAULT_IMAGE_CROP), DEFAULT_IMAGE_CROP);
    assert.equal(savedImageCrop(wide, wide, DEFAULT_IMAGE_CROP), undefined);
    assert.equal(normalizeImageCrop({ ...fill, zoom: NaN }), undefined);
    assert.deepEqual(normalizeImageCrop({ zoom: 100, x: 1.01, y: 0.135729 }), { zoom: 50, x: 1, y: 0.13573 });
  });

  it('leaves drawings and sketches to their own tools', () => {
    assert.equal(supportsImageCrop({ src: 'data:image/svg+xml;base64,PHN2Zy8+' }), false);
    assert.equal(supportsImageCrop({ src: 'sample', sketch: '<input>' }), false);
    assert.equal(supportsImageCrop({ src: 'sample' }), true);
  });
});
