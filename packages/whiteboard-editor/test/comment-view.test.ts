import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cameraForComment, widthBesideList, type CommentView } from '../src/lib/comment-view.ts';

const view: CommentView = { w: 1200, h: 800, insets: { top: 56, bottom: 88 }, zoom: { min: 0.05, max: 8 }, cardRoom: 380 };
const camera = { x: 0, y: 0, zoom: 1 };
const note = { x: 100, y: 200, w: 220, h: 160 };

/** Where a board point is on the screen. */
const at = (from: { x: number; y: number; zoom: number }, x: number, y: number) => [Math.round((x - from.x) * from.zoom), Math.round((y - from.y) * from.zoom)];

describe('cameraForComment', () => {
  it('leaves the view when the item, its pin and the card\u2019s room show', () => {
    assert.equal(cameraForComment(camera, note, { x: 320, y: 200 }, view), camera);
  });

  it('centers an item that is out of sight', () => {
    const next = cameraForComment(camera, { ...note, x: 5000 }, { x: 5220, y: 200 }, view);
    assert.equal(next.zoom, 1);
    assert.deepEqual(at(next, 5110, 280), [600, 384]);
  });

  it('moves an item at the right edge left, so its card fits beside the pin', () => {
    const next = cameraForComment(camera, { ...note, x: 900 }, { x: 1120, y: 200 }, view);
    assert.ok(at(next, 1120, 200)[0]! + 380 <= 1200);
    assert.ok(at(next, 900, 200)[0]! >= 24);
  });

  it('keeps the item clear of the open list', () => {
    const w = widthBesideList(view.w, 324, view.cardRoom);
    assert.equal(w, 876);
    const next = cameraForComment(camera, { ...note, x: 900 }, { x: 1120, y: 200 }, { ...view, w });
    assert.ok(at(next, 1120, 200)[0]! + 380 <= 876);
  });

  it('zooms in on what is too small to read, as far as it still shows whole', () => {
    assert.equal(cameraForComment({ ...camera, zoom: 0.2 }, note, { x: 320, y: 200 }, view).zoom, 1);
    assert.equal(cameraForComment({ ...camera, zoom: 2 }, { x: 0, y: 0, w: 4000, h: 300 }, { x: 4000, y: 0 }, view).zoom, 2);
    assert.equal(cameraForComment({ ...camera, zoom: 0.2 }, { x: 0, y: 0, w: 4000, h: 300 }, { x: 4000, y: 0 }, view).zoom, (1200 - 2 * 48) / 4000);
  });

  it('goes to the pin of something too large to show whole', () => {
    const next = cameraForComment(camera, { x: 0, y: 0, w: 5000, h: 4000 }, { x: 4000, y: 3000 }, view);
    const [x, y] = at(next, 4000, 3000);
    assert.ok(x! > 0 && x! + 380 <= 1200 && y! > 56 && y! < 712);
  });
});

describe('widthBesideList', () => {
  it('takes the list off only when a card still fits beside it', () => {
    assert.equal(widthBesideList(1200, 0, 380), 1200);
    assert.equal(widthBesideList(704, 324, 380), 380);
    assert.equal(widthBesideList(703, 324, 380), 703);
  });
});
