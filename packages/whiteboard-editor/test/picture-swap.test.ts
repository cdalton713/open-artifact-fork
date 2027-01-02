import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dropPicture, endWipe, lostPicture, NO_PICTURE, showsWhole, standIn, swapPicture, wipingPen, type PictureSwap, type WantedPicture } from '../src/lib/picture-swap.ts';

const wanted = (changes: Partial<WantedPicture> = {}): WantedPicture => {
  const look = 'look' in changes ? changes.look : 'marker';
  return { url: `blob:${String(look)}`, painting: `drawing|${String(look)}`, look, pen: 'ink', w: 200, h: 100, crop: '', ...changes };
};
/** What the view shows after each of `pictures` in turn. */
const after = (...pictures: WantedPicture[]): PictureSwap => pictures.reduce((swap, picture) => swapPicture(swap, picture, false), NO_PICTURE);
const waiting = (changes: Partial<WantedPicture> = {}): WantedPicture => wanted({ look: 'watercolor', url: undefined, painting: undefined, ...changes });

describe('the picture of a drawing while the next one is painted', () => {
  it('shows the first one as it comes, without a wipe', () => {
    assert.equal(after(waiting()), NO_PICTURE);
    assert.equal(standIn(NO_PICTURE, waiting(), false), undefined);
    const first = after(waiting(), wanted({ look: 'watercolor' }));
    assert.equal(first.wipe, undefined);
    assert.equal(first.shown?.url, 'blob:watercolor');
    assert.equal(first.turn, 0);
  });

  it('keeps the last look until the new one is painted', () => {
    const swap = after(wanted());
    assert.equal(swapPicture(swap, waiting(), false), swap);
    assert.equal(standIn(swap, waiting(), false)?.url, 'blob:marker');
    assert.equal(standIn(swap, wanted({ look: 'watercolor' }), false), undefined);
  });

  it('keeps it whole in a frame of another shape', () => {
    const last = standIn(after(wanted()), waiting({ look: 'marker', w: 400 }), false);
    assert.ok(last);
    assert.equal(showsWhole(last, { w: 400, h: 100 }), true);
    assert.equal(showsWhole(last, { w: 200, h: 100 }), false);
  });

  it('does not keep one drawn for the other tone of board, or cropped otherwise', () => {
    const swap = after(wanted());
    assert.equal(standIn(swap, waiting({ pen: 'chalk' }), false), undefined);
    assert.equal(standIn(swap, waiting({ crop: '{"zoom":2}' }), false), undefined);
    assert.ok(standIn(after(wanted({ pen: 'chalk' })), waiting({ pen: 'graphite' }), false));
  });

  it('gives up one that cannot be drawn any more', () => {
    const swap = after(wanted());
    assert.equal(lostPicture(swap, new Map([['drawing|marker', 'blob:marker']])), undefined);
    assert.equal(lostPicture(swap, new Map()), 'blob:marker');
    assert.equal(standIn(dropPicture(swap, 'blob:marker'), waiting(), false), undefined);
    assert.equal(lostPicture(after(wanted({ look: 'blueprint', painting: undefined })), new Map()), undefined);
  });

  it('never keeps one in a page captured frame by frame', () => {
    assert.equal(standIn(after(wanted()), waiting(), true), undefined);
  });
});

describe('a new look wiping over the last one', () => {
  const swap = after(wanted(), wanted({ look: 'watercolor' }));

  it('starts once the new picture is there', () => {
    assert.equal(swap.wipe?.from.url, 'blob:marker');
    assert.deepEqual([swap.wipe?.look, swap.turn], ['watercolor', 1]);
    assert.equal(swapPicture(swap, wanted({ look: 'watercolor' }), false), swap);
    const over = endWipe(swap);
    assert.deepEqual([over.wipe, over.shown?.url, over.turn], [undefined, 'blob:watercolor', 1]);
  });

  it('wipes between two pens of the dark board that draw differently, and holds the coming one', () => {
    const chalk = wanted({ look: 'blueprint', painting: undefined, pen: 'chalk', url: 'data:chalk' });
    const graphite = after(chalk, { ...chalk, pen: 'graphite', url: 'data:graphite' });
    assert.equal(graphite.wipe?.pen, 'graphite');
    assert.equal(wipingPen(graphite, 'chalk'), 'graphite');
    assert.equal(wipingPen(graphite, 'ink'), 'ink');
    assert.equal(wipingPen(endWipe(graphite), 'chalk'), 'chalk');
    assert.equal(after(chalk, { ...chalk, pen: 'graphite' }).wipe, undefined);
  });

  it('is left out for another frame, crop or tone of board, a drawing that could not be painted, and a captured page', () => {
    for (const change of [{ w: 300 }, { crop: '{"zoom":2}' }, { pen: 'chalk' as const }, { look: undefined }]) {
      const next = after(wanted(), wanted({ look: 'watercolor', ...change }));
      assert.equal(next.wipe, undefined);
      assert.equal(next.turn, 0);
    }
    assert.equal(swapPicture(after(wanted()), wanted({ look: 'watercolor' }), true).wipe, undefined);
    assert.equal(after(wanted(), wanted({ painting: 'drawing|marker|2x', url: 'blob:sharper' })).wipe, undefined);
  });

  it('stops at once when the frame or the crop changes on the way, or its picture is no longer ready', () => {
    for (const change of [{ h: 120 }, { crop: '{"zoom":2}' }, { pen: 'chalk' as const }]) {
      const next = swapPicture(swap, wanted({ look: 'watercolor', ...change }), false);
      assert.equal(next.wipe, undefined);
      assert.equal(next.turn, 1);
    }
    const changed = swapPicture(swap, waiting(), false);
    assert.equal(changed.wipe, undefined);
    assert.equal(standIn(changed, waiting(), false)?.url, 'blob:watercolor');
  });

  it('stops when the old picture is gone', () => {
    const next = dropPicture(swap, 'blob:marker');
    assert.deepEqual([next.wipe, next.shown?.url], [undefined, 'blob:watercolor']);
    assert.equal(dropPicture(swap, 'blob:other'), swap);
  });

  it('settles: the same picture asked for again changes nothing, whatever came before', () => {
    const asked = [wanted(), wanted({ look: 'watercolor' }), wanted({ look: undefined }), wanted({ pen: 'chalk', url: 'blob:chalk' }), wanted({ pen: 'graphite', url: 'blob:graphite' }), wanted({ w: 400 }), wanted({ crop: '{"zoom":2}' }), waiting(), waiting({ w: 400 })];
    const settles = (from: PictureSwap): void => {
      for (const picture of asked) for (const still of [false, true]) {
        const next = swapPicture(from, picture, still);
        assert.equal(swapPicture(next, { ...picture }, still), next, JSON.stringify([from, picture, still]));
      }
    };
    for (const first of asked) for (const second of asked) {
      const now = after(first, second);
      for (const from of [now, endWipe(now), dropPicture(now, now.shown?.url ?? ''), dropPicture(now, now.wipe?.from.url ?? '')]) settles(from);
    }
  });

  it('starts anew from what showed last', () => {
    const next = swapPicture(endWipe(swap), wanted({ look: 'blueprint', painting: undefined, url: 'data:blueprint' }), false);
    assert.deepEqual([next.wipe?.from.url, next.wipe?.look, next.turn], ['blob:watercolor', 'blueprint', 2]);
  });
});
