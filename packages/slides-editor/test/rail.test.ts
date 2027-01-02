import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dropLineShift, STRIP, stripScroll, thumbAcross, widestInColumn, widestInStrip, widthPerHeight, type StripMoment } from '../src/lib/rail-strip.ts';

const WIDE = { width: 1920, height: 1080 };
const CLASSIC = { width: 1440, height: 1080 };
const SQUARE = { width: 1080, height: 1080 };
const TALL = { width: 1080, height: 1920 };
const PAPER = { width: 794, height: 1123 };

describe('how wide a slide is drawn in the strip', () => {
  it('fills its width up to 4:3 and gets narrower as the slide gets taller', () => {
    assert.equal(thumbAcross(WIDE), 1);
    assert.equal(thumbAcross(CLASSIC), 1);
    assert.equal(thumbAcross(SQUARE), 0.75);
    assert.equal(thumbAcross(TALL).toFixed(3), '0.422');
    assert.equal(thumbAcross(PAPER).toFixed(3), '0.530');
  });

  it('draws the narrowest 9:16 slide 52 by 93', () => {
    const drawn = 124 * thumbAcross(TALL);
    assert.deepEqual([Math.round(drawn), Math.round((drawn * TALL.height) / TALL.width)], [52, 93]);
  });

  it('never makes a thumbnail taller than a 4:3 one of the same width', () => {
    for (const slide of [CLASSIC, SQUARE, TALL, PAPER]) assert.ok(Math.abs(widthPerHeight(slide) - 4 / 3) < 1e-9);
    assert.equal(widthPerHeight(WIDE), 16 / 9);
  });
});

describe('the widest thumbnail', () => {
  it('leaves the stage its height', () => {
    assert.equal(widestInStrip(700, 1200, WIDE), Math.floor((280 - 48) * (16 / 9)));
    assert.equal(widestInStrip(300, 1200, WIDE), 124);
    assert.equal(widestInStrip(1200, 1600, WIDE), 480);
  });

  it('shows whole along the strip, by the width it is drawn at', () => {
    assert.equal(widestInStrip(1200, 500, WIDE), 500 - STRIP.start - STRIP.end - STRIP.gap);
    const tall = widestInStrip(900, 200, TALL);
    assert.ok(tall * thumbAcross(TALL) <= 100 && (tall + 1) * thumbAcross(TALL) > 100);
  });

  it('beside the stage goes by the width of the window', () => {
    assert.equal(widestInColumn(1440), 303);
    assert.equal(widestInColumn(1000), 263);
    assert.equal(widestInColumn(400), 124);
  });
});

describe('where the strip scrolls as its slides change width', () => {
  const middle = (m: StripMoment, at: number): number => STRIP.start + at * (m.drawn + STRIP.gap) + m.drawn / 2 - m.scroll;

  it('keeps the slide on the stage where it is, by its share of a slide and the gap after it', () => {
    for (const slide of [WIDE, SQUARE, TALL]) {
      const across = thumbAcross(slide);
      const from = { scroll: 900, length: 1000, drawn: 160 * across };
      const at = Math.round((900 + 400) / (from.drawn + STRIP.gap));
      for (const width of [124, 150, 200, 260]) {
        const to = { length: 1000, drawn: width * across };
        const scroll = stripScroll(from, to, at);
        const share = from.drawn / 2 / (from.drawn + STRIP.gap);
        const moved = to.drawn / 2 - share * (to.drawn + STRIP.gap);
        assert.ok(Math.abs(middle({ ...to, scroll }, at) - middle(from, at) - moved) < 1e-6, `${slide.width}x${slide.height} at ${width}`);
        assert.ok(Math.abs(moved) < STRIP.gap / 2);
      }
    }
  });

  it('brings a slide cut off by an edge wholly into view', () => {
    const from = { scroll: 500, length: 600, drawn: 160 };
    for (const at of [2, 5]) {
      const to = { length: 600, drawn: 240 };
      const scroll = stripScroll(from, to, at);
      const left = middle({ ...to, scroll }, at) - 120;
      assert.ok(left >= STRIP.start - 1e-6 && left + 240 <= 600 - STRIP.gap - STRIP.start + 1e-6, `slide ${at} at ${left}`);
    }
  });

  it('keeps the middle of the strip when the slide is out of view', () => {
    const from = { scroll: 2000, length: 600, drawn: 160 };
    const to = { length: 600, drawn: 124 };
    const looked = (from.scroll + 300 - STRIP.start) / 200;
    assert.equal((stripScroll(from, to, 0) + 300 - STRIP.start) / 164, looked);
    assert.equal(stripScroll(from, to, -1), stripScroll(from, to, 0));
  });

  it('is not pulled to a slide cut off by an edge when the window changed the width', () => {
    const from = { scroll: 500, length: 600, drawn: 160 };
    const to = { length: 600, drawn: 200 };
    assert.equal(stripScroll(from, to, 2, true), stripScroll(from, to, -1));
    assert.notEqual(stripScroll(from, to, 2), stripScroll(from, to, -1));
    assert.equal(stripScroll(from, to, 4, true), stripScroll(from, to, 4));
  });

  it('starts at the beginning when there is nothing to scroll past', () => {
    assert.equal(stripScroll({ scroll: 0, length: 1000, drawn: 200 }, { length: 1000, drawn: 124 }, 0), 0);
  });
});

describe('the drop line between two slides', () => {
  it('stays midway between what is drawn', () => {
    assert.equal(dropLineShift(false, false), -2);
    assert.equal(dropLineShift(true, true), -2);
    assert.equal(dropLineShift(false, true), -4);
    assert.equal(dropLineShift(true, false), 0);
  });
});
