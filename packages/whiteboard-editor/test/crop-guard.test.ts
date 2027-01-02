/**
 * Cropping a picture someone else changes: which changes from elsewhere
 * stop crop mode.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { svgToBase64DataUrl, type Board, type BoardElement, type ImageElement } from '@openartifactsai/whiteboard-core';
import { drawnImageSrc } from '../src/export/drawn-svg.ts';
import { CROP_IMAGE_CHANGED_ELSEWHERE, cropPictureChanged, cropTargetChanged, framingIn, framingWithoutCrop, showsPicture, type ImageFraming } from '../src/selection/crop-guard.ts';

const image: ImageElement = { type: 'image', id: 'i1', x: 0, y: 0, w: 400, h: 300, src: '/_blob/a' };

/** A board of `elements`. */
function boardOf(...elements: BoardElement[]): Board {
  return { title: 'Board', content: { elements } } as unknown as Board;
}

describe('showsPicture', () => {
  const loaded = { src: 'https://example.com/a.png', complete: true, naturalWidth: 40, naturalHeight: 30 };

  it('waits for the picture to load', () => {
    assert.equal(showsPicture(loaded), true);
    assert.equal(showsPicture({ ...loaded, complete: false, naturalWidth: 0, naturalHeight: 0 }), false);
    assert.equal(showsPicture({ ...loaded, naturalWidth: 0, naturalHeight: 0 }), false);
  });

  it('does not take the grey box of a drawing that cannot be read for a picture, in any look', () => {
    const svg = (part: string): string => svgToBase64DataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100">${part}</svg>`);
    for (const style of ['plain', 'draft', 'watercolor'] as const) {
      assert.equal(showsPicture({ ...loaded, src: drawnImageSrc({ src: svg('<thing/>'), style }, 'ink') }), false);
      assert.equal(showsPicture({ ...loaded, src: drawnImageSrc({ src: svg('<rect width="90" height="50"/>'), style }, 'ink') }), true);
    }
  });
});

describe('cropPictureChanged', () => {
  it('stops cropping when the picture goes, is swapped or is resized', () => {
    assert.ok(cropPictureChanged(image, undefined));
    assert.ok(cropPictureChanged(image, { ...image, src: '/_blob/b' }));
    assert.ok(cropPictureChanged(image, { ...image, w: 200 }));
    assert.ok(cropPictureChanged(image, { ...image, h: 200 }));
    assert.ok(cropPictureChanged(image, { type: 'note', id: 'i1', x: 0, y: 0, w: 100, h: 100, color: 'yellow', text: '', tilt: 0 }));
  });

  it('goes on through moves, turns and crop changes', () => {
    assert.ok(!cropPictureChanged(image, image));
    assert.ok(!cropPictureChanged(image, { ...image, x: 50, y: 20 }));
    assert.ok(!cropPictureChanged(image, { ...image, crop: { zoom: 2, x: 0.5, y: 0.5 } }));
  });

  it('reads the picture out of both boards', () => {
    const other: BoardElement = { type: 'note', id: 'n1', x: 0, y: 0, w: 100, h: 100, color: 'yellow', text: '', tilt: 0 };
    assert.ok(!cropTargetChanged('i1', boardOf(image, { ...other, text: 'x' }), boardOf(image, other)));
    assert.ok(cropTargetChanged('i1', boardOf(other), boardOf(image, other)));
    assert.match(CROP_IMAGE_CHANGED_ELSEWHERE, /the crop was not kept/);
  });
});

describe('framingWithoutCrop', () => {
  const start: ImageFraming = { box: { x: 0, y: 0, w: 400, h: 300 }, crop: undefined };
  const cropped: ImageFraming = { box: { x: 40, y: 0, w: 300, h: 300 }, crop: { zoom: 1.4, x: 0.5, y: 0.5 } };

  it('takes back the crop where the change from elsewhere left it', () => {
    const swapped = cropped;
    assert.deepEqual(framingWithoutCrop(start, cropped, swapped), start);
  });

  it('keeps what the change from elsewhere changed', () => {
    const resized: ImageFraming = { box: { x: 40, y: 0, w: 200, h: 200 }, crop: cropped.crop };
    assert.deepEqual(framingWithoutCrop(start, cropped, resized), { box: { x: 0, y: 0, w: 200, h: 200 }, crop: undefined });
    const moved: ImageFraming = { box: { ...cropped.box, x: 90 }, crop: cropped.crop };
    assert.deepEqual(framingWithoutCrop(start, cropped, moved), { box: { ...start.box, x: 90 }, crop: undefined });
    const recropped: ImageFraming = { ...resized, crop: { zoom: 2, x: 0.5, y: 0.5 } };
    assert.deepEqual(framingWithoutCrop(start, cropped, recropped)?.crop, { zoom: 2, x: 0.5, y: 0.5 });
  });

  it('has nothing to take back when cropping changed nothing', () => {
    assert.equal(framingWithoutCrop(start, start, { ...start, box: { ...start.box, w: 200 } }), undefined);
  });

  it('reads the framing of a picture off a board', () => {
    assert.deepEqual(framingIn(boardOf({ ...image, crop: { zoom: 2, x: 0.5, y: 0.5 } }), 'i1'), { box: { x: 0, y: 0, w: 400, h: 300 }, crop: { zoom: 2, x: 0.5, y: 0.5 } });
    assert.equal(framingIn(boardOf(), 'i1'), undefined);
  });
});
