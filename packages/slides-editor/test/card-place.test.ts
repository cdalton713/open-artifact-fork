import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, makeLayout, type Rect } from '@openartifactsai/slides-core';
import { awaitsContent, placeFrame, wholeSlide, type SlideObject } from '../src/lib/card-place.ts';

const rect = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const centre = rect(400, 225, 1120, 630);
const live = (at: Rect, more: Partial<SlideObject> = {}): SlideObject => ({ path: [0], rect: at, live: 'artifact', ...more });
const other = (at: Rect, more: Partial<SlideObject> = {}): SlideObject => ({ path: [9], rect: at, ...more });
const slideOf = (body: string) => compileSlide(`<section id="a">${body}</section>`, { id: 'a' }).slide;

describe('where an artifact goes on a slide', () => {
  it('counts a slide of empty places as empty', () => {
    assert.equal(awaitsContent(makeLayout('blank', 'a')), true);
    assert.equal(awaitsContent(slideOf('<p></p><div><h2> </h2><img alt=""></div><div style="position:absolute;left:10px;top:10px;width:90px;height:90px"></div>')), true);
    assert.equal(awaitsContent(makeLayout('title', 'a')), false);
    assert.equal(awaitsContent(slideOf('<div data-artifact="open-artifacts://artifact/art_a1234567890"><p></p></div>')), false);
    assert.equal(awaitsContent(slideOf('<hr>')), false);
  });

  it('takes the middle, over text, while no live frame is there', () => {
    assert.deepEqual(placeFrame([]), { rect: centre });
    assert.deepEqual(placeFrame([other(rect(128, 128, 1600, 700))]), { rect: centre });
    assert.deepEqual(placeFrame([live(rect(40, 880, 300, 160))]), { rect: centre });
  });

  it('goes right of, left of or below the live frame, as large as there is room for', () => {
    assert.deepEqual(placeFrame([live(rect(40, 300, 700, 400))]).rect, rect(788, 300, 808, 455));
    assert.deepEqual(placeFrame([live(rect(1100, 300, 780, 400))]).rect, rect(244, 300, 808, 455));
    assert.deepEqual(placeFrame([live(rect(500, 60, 900, 500))]).rect, rect(500, 608, 560, 420));
    assert.deepEqual(placeFrame([live(rect(1100, 300, 780, 400), { live: 'embed' })]).rect, rect(244, 300, 808, 455));
  });

  it('stays level with its neighbour but on the slide', () => {
    assert.equal(placeFrame([live(rect(40, 800, 700, 240))]).rect.y, 1040 - 455);
    assert.equal(placeFrame([live(rect(40, 0, 700, 800))]).rect.y, 40);
  });

  it('keeps off the other objects, and off the room a column of text may grow into', () => {
    const frame = live(rect(40, 300, 700, 400));
    assert.deepEqual(placeFrame([frame, other(rect(1400, 300, 300, 100))]).rect, rect(788, 300, 560, 420));
    assert.deepEqual(placeFrame([frame, other(rect(1400, 200, 300, 50))]).rect, rect(788, 300, 808, 455));
    assert.deepEqual(placeFrame([frame, other(rect(1400, 200, 300, 50), { grows: true })]).rect, rect(788, 300, 560, 420));
  });

  it('halves the slide with one large centred frame', () => {
    assert.deepEqual(placeFrame([live(centre)]), { rect: rect(984, 225, 808, 455), moved: { path: [0], rect: rect(128, 225, 808, 455) } });
    assert.equal(placeFrame([live(centre, { locked: true })]).moved, undefined);
    assert.equal(placeFrame([live({ ...centre, x: 403 })]).moved, undefined);
    assert.equal(placeFrame([live(centre), other(rect(1500, 300, 200, 200))]).moved, undefined);
  });

  it('only moves a tall narrow frame over', () => {
    assert.deepEqual(placeFrame([live(rect(760, 100, 400, 860))]), {
      rect: rect(984, 100, 808, 455), moved: { path: [0], rect: rect(332, 100, 400, 860) },
    });
  });

  it('steps down from frames in the way when there is no room', () => {
    const locked = live(centre, { locked: true });
    assert.deepEqual(placeFrame([locked]).rect, rect(512, 337, 1120, 630));
    assert.deepEqual(placeFrame([locked, live(rect(512, 337, 1120, 630))]).rect, rect(624, 449, 1120, 630));
    assert.deepEqual(placeFrame([locked, live(rect(512, 337, 1120, 630)), live(rect(624, 449, 1120, 630))]).rect, centre);
    assert.deepEqual(placeFrame([live(wholeSlide())]).rect, centre);
  });
});
