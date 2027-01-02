import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setSlideSize, type Rect } from '@openartifactsai/slides-core';
import { fitFrame, heightStands } from '../src/lib/card-height.ts';
import type { SlideObject } from '../src/lib/card-place.ts';

const frame: Rect = { x: 400, y: 225, w: 1120, h: 630 };
const shows = (height: number | null) => ({ height, shown: 626 });
const object = (x: number, y: number, w: number, h: number, live?: SlideObject['live']): SlideObject => ({ path: [1], rect: { x, y, w, h }, ...(live ? { live } : {}) });

describe('fitting a frame to its artifact', () => {
  it('waits longer for a page that only fills', () => {
    assert.deepEqual([heightStands(400), heightStands(null), heightStands(0)], [750, 3000, 3000]);
  });

  it('shrinks about its middle, never below the least height', () => {
    assert.deepEqual(fitFrame(frame, shows(396), []), { ...frame, y: 339, h: 402 });
    assert.deepEqual(fitFrame(frame, shows(20), []), { ...frame, y: 470, h: 140 });
  });

  it('leaves a frame that nearly fits', () => {
    assert.equal(fitFrame(frame, shows(626), []), null);
    assert.equal(fitFrame(frame, shows(616), []), null);
  });

  it('grows to the foot of a taller slide', () => {
    const low = { ...frame, y: 500 };
    assert.deepEqual(fitFrame(low, shows(700), []), null, 'it stands lower than a wide slide has room for');
    setSlideSize('9:16');
    try {
      assert.deepEqual(fitFrame(low, shows(700), []), { ...low, h: 706 });
    } finally {
      setSlideSize(undefined);
    }
  });

  it('grows down to what is below it or the foot of the slide', () => {
    assert.deepEqual(fitFrame(frame, shows(700), []), { ...frame, h: 706 });
    assert.deepEqual(fitFrame(frame, shows(700), [object(500, 940, 200, 60)]), { ...frame, h: 667 });
    assert.equal(fitFrame(frame, shows(700), [object(500, 900, 200, 60)]), null, 'no room to grow');
    assert.deepEqual(fitFrame(frame, shows(700), [object(1600, 900, 200, 60)]), { ...frame, h: 706 }, 'not under it');
    assert.deepEqual(fitFrame({ x: 128, y: 400, w: 808, h: 455 }, { height: 2000, shown: 451 }, [object(984, 400, 808, 455, 'artifact')]), { x: 128, y: 400, w: 808, h: 637 });
  });

  it('takes the width of the slide for a page much longer than the frame, where nothing is in the way', () => {
    assert.deepEqual(fitFrame(frame, shows(null), []), { x: 128, y: 225, w: 1664, h: 815 });
    assert.deepEqual(fitFrame(frame, shows(4000), [object(128, 100, 800, 60)]), { x: 128, y: 225, w: 1664, h: 815 });
    assert.deepEqual(fitFrame(frame, shows(4000), [object(140, 300, 200, 60)]), { ...frame, h: 815 });
    assert.deepEqual(fitFrame(frame, shows(4000), [object(140, 300, 200, 60, 'embed')]), { ...frame, h: 815 });
  });

  it('matches a tall frame beside it', () => {
    const half: Rect = { x: 984, y: 100, w: 808, h: 455 };
    assert.deepEqual(fitFrame(half, { height: 900, shown: 451 }, [object(332, 100, 400, 860, 'artifact')]), { ...half, h: 860 });
  });

  it('leaves a frame someone resized', () => {
    assert.equal(fitFrame({ ...frame, w: 1000 }, shows(300), []), null);
  });
});
