import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { needsDecode, type PictureOnPreview } from '../src/lib/thumbnail-images.ts';

const picture: PictureOnPreview = { visible: true, width: 500, dpr: 2, naturalWidth: 2000, skip: false, capture: false };

describe('pictures a preview decodes', () => {
  it('decodes what is drawn at half its width or more, or has no box yet', () => {
    assert.equal(needsDecode(picture), true);
    assert.equal(needsDecode({ ...picture, width: 499 }), false);
    assert.equal(needsDecode({ ...picture, width: 0 }), true);
  });

  it('leaves hidden pictures and those that ask to be skipped', () => {
    assert.equal(needsDecode({ ...picture, visible: false }), false);
    assert.equal(needsDecode({ ...picture, skip: true, capture: true }), false);
  });

  it('decodes everything else when the whole page is captured', () => {
    assert.equal(needsDecode({ ...picture, visible: false, width: 10, capture: true }), true);
  });
});
