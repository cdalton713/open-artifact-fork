import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createSlideBleed, withSheetsOff } from '../src/services/bleed.ts';

const bleed = createSlideBleed();

describe('show bleed', () => {
  it('fills the room a slightly different window leaves, up to a sixth of the slide', () => {
    assert.deepEqual(bleed.room(1920, 1080, 1920, 1080), { x: 0, y: 0 });
    // 16:10 window around a 16:9 slide: 60 px above and below.
    assert.deepEqual(bleed.room(1920, 1200, 1920, 1080), { x: 0, y: 60 });
    // 4:3 window: 180 px each side is exactly a sixth of the height.
    assert.deepEqual(bleed.room(1440, 1080, 1920, 1080), { x: 0, y: 180 });
    // Much taller windows keep their bars.
    assert.deepEqual(bleed.room(1080, 1080, 1920, 1080), { x: 0, y: 0 });
    // Wider windows add room at the sides, measured in slide pixels.
    assert.deepEqual(bleed.room(2560, 1080, 1920, 1080), { x: 320, y: 0 });
    assert.deepEqual(bleed.room(0, 0, 1920, 1080), { x: 0, y: 0 });
  });

  it('grows only the sides that reach the slide edge', () => {
    const room = { x: 0, y: 60 };
    assert.deepEqual(bleed.reach({ l: 0, t: 0, r: 1920, b: 1080 }, 1920, 1080, room), [60, 0, 60, 0]);
    // A pixel short of the edge still counts, and grows across that pixel too.
    assert.deepEqual(bleed.reach({ l: 0, t: 1, r: 1920, b: 200 }, 1920, 1080, room), [61, 0, 0, 0]);
    // Already past the edge by 20: only the rest of the room.
    assert.deepEqual(bleed.reach({ l: 100, t: -20, r: 300, b: 200 }, 1920, 1080, room), [40, 0, 0, 0]);
    assert.equal(bleed.reach({ l: 100, t: 100, r: 300, b: 200 }, 1920, 1080, room), null);
  });

  it('notices objects parked off the slide where the room would show them', () => {
    const room = { x: 0, y: 60 };
    assert.equal(bleed.offSlide({ l: 100, t: -50, r: 300, b: -10 }, 1920, 1080, room), true);
    assert.equal(bleed.offSlide({ l: 100, t: -200, r: 300, b: -100 }, 1920, 1080, room), false);
    assert.equal(bleed.offSlide({ l: 100, t: 10, r: 300, b: 50 }, 1920, 1080, room), false);
  });

  it('closes over nothing, so a downloaded deck can embed it', () => {
    const copy = new Function(`return (${createSlideBleed.toString()})();`)() as ReturnType<typeof createSlideBleed>;
    assert.deepEqual(copy.room(1920, 1200, 1920, 1080), { x: 0, y: 60 });
  });
});

describe('measuring under a bleed', () => {
  it('switches the bleeds off for the measuring only', () => {
    const [bleeding, off] = [{ disabled: false }, { disabled: true }];
    const seen = withSheetsOff([bleeding, off], () => {
      // Measuring inside a measure leaves the outer one undisturbed.
      withSheetsOff([bleeding, off], () => undefined);
      return bleeding.disabled;
    });
    assert.equal(seen, true);
    assert.deepEqual([bleeding.disabled, off.disabled], [false, true]);
  });

  it('switches them on again when measuring fails', () => {
    const bleeding = { disabled: false };
    assert.throws(() => withSheetsOff([bleeding], () => {
      throw new Error('gone');
    }));
    assert.equal(bleeding.disabled, false);
  });
});
