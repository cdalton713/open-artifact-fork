import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ImageElement } from '@openartifactsai/whiteboard-core';
import { replacedImage } from '../src/lib/image-replace.ts';
import { mediaReplaceRefusalMessage, REPLACE_MEDIA_MESSAGES } from '../src/lib/media.ts';

const SVG = 'data:image/svg+xml;base64,PHN2Zy8+';
const picture = (extra: Partial<ImageElement> = {}): ImageElement => ({ type: 'image', id: 'p1', x: 100, y: 50, w: 300, h: 200, src: '/_blob/old', ...extra });
const placed = (src: string, w: number, h: number, extra: Partial<ImageElement> = {}): number[] => {
  const next = replacedImage(picture(extra), { src, size: { w, h } });
  return [next.x, next.y, next.w, next.h];
};

describe('replacing a picture', () => {
  it('fits a drawing into the old frame, centred, larger or smaller than its own size', () => {
    assert.deepEqual(placed(SVG, 1600, 400), [100, 112.5, 300, 75]);
    assert.deepEqual(placed(SVG, 400, 1600), [225, 50, 50, 200]);
    assert.deepEqual(placed(SVG, 30, 20), [100, 50, 300, 200]);
    assert.deepEqual(placed(SVG, 4000, 3), [100, 149.5, 300, 1]);
  });

  it('leaves the frame\u2019s border around a photo, unless the old frame is too thin for one', () => {
    assert.deepEqual(placed('/_blob/new', 1600, 400), [100, 108, 300, 84]);
    assert.deepEqual(placed('/_blob/new', 400, 1600), [220.5, 50, 59, 200]);
    assert.deepEqual(placed('/_blob/new', 30, 20), [103, 50, 294, 200]);
    assert.deepEqual(placed('/_blob/new', 4000, 3), [100, 143.5, 300, 13]);
    assert.deepEqual(placed('/_blob/new', 100, 100, { h: 12 }), [244, 50, 12, 12]);
  });

  it('keeps the frame when the new one\u2019s size is not known', () => {
    for (const size of [null, { w: 0, h: 0 }]) {
      const next = replacedImage(picture(), { src: '/_blob/new', size });
      assert.deepEqual([next.x, next.y, next.w, next.h, next.src], [100, 50, 300, 200, '/_blob/new']);
    }
  });

  it('keeps the link and the turn, and drops the crop, the author and the old video', () => {
    const next = replacedImage(picture({ crop: { zoom: 2, x: 0.5, y: 0.5 }, href: 'https://example.com', turn: 30, video: '/_blob/film' }), { src: '/_blob/new', size: null });
    assert.deepEqual([next.crop, next.by, next.video], [undefined, undefined, undefined]);
    assert.deepEqual([next.href, next.turn], ['https://example.com', 30]);
    assert.equal(replacedImage(picture({ video: '/_blob/film' }), { src: '/_blob/new', video: '/_blob/next', size: null }).video, '/_blob/next');
  });

  it('keeps alt text someone wrote, not a file name', () => {
    const altAfter = (alt: string): string | undefined => replacedImage(picture({ alt }), { src: '/_blob/new', size: null }).alt;
    assert.equal(altAfter('A red barn'), 'A red barn');
    assert.ok(!('alt' in replacedImage(picture({ alt: 'IMG_2043.jpg' }), { src: '/_blob/new', size: null })));
  });

  it('says what it did and why it would not', () => {
    assert.equal(REPLACE_MEDIA_MESSAGES.done(false), 'Image replaced');
    assert.equal(REPLACE_MEDIA_MESSAGES.done(true), 'Video replaced');
    assert.equal(REPLACE_MEDIA_MESSAGES.wrongKind(true), 'Pick a video file to replace a video.');
    assert.equal(mediaReplaceRefusalMessage('unplayable', true), 'This browser can’t play that video, so the video wasn’t replaced. Try an H.264 .mp4.');
    assert.equal(mediaReplaceRefusalMessage('unavailable', true), 'Uploads aren’t available in this view, so the video can’t be replaced.');
  });
});
