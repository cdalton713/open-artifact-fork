import assert from 'node:assert/strict';
import { test } from 'node:test';
import { endFade, pageStop, reveal, spills, type Span } from '../src/segment-scroll.ts';

const row = (...widths: number[]): Span[] => {
  let at = 0;
  return widths.map((width) => ({ start: at, end: (at += width) }));
};

test('a row scrolls once its segments need over half a pixel more than there is', () => {
  assert.equal(spills(100.5, 100), false);
  assert.equal(spills(100.6, 100), true);
  assert.equal(spills(60, 100), false);
});

test('an arrow brings the segments cut off at its end into view, as far as the row goes', () => {
  const segments = row(40, 40, 40, 40, 40);
  assert.equal(pageStop(segments, { start: 0, end: 90 }, true), 80);
  assert.equal(pageStop(segments, { start: 80, end: 170 }, true), 110);
  assert.equal(pageStop(segments, { start: 110, end: 200 }, false), 30);
  assert.equal(pageStop(segments, { start: 30, end: 120 }, false), 0);
  assert.equal(pageStop(segments, { start: 0, end: 90 }, false), 0);
});

test('an arrow moves on past a segment wider than the view', () => {
  const segments = row(100, 30, 100);
  assert.equal(pageStop(segments, { start: 0, end: 60 }, true), 100);
  assert.equal(pageStop(segments, { start: 130, end: 190 }, false), 70);
  assert.equal(pageStop(segments, { start: 20, end: 80 }, false), 0);
});

test('the picked segment scrolls into view by the shortest way, its start first', () => {
  const [first, , third] = row(40, 40, 100) as [Span, Span, Span];
  assert.equal(reveal(first, { start: 30, end: 90 }), 0);
  assert.equal(reveal(first, { start: 0, end: 60 }), 0);
  assert.equal(reveal(third, { start: 0, end: 120 }), 60);
  assert.equal(reveal(third, { start: 0, end: 60 }), 80);
});

test('only the ends with more beyond them fade, on the side the row is read to', () => {
  assert.equal(endFade({ back: false, on: false }, false), undefined);
  assert.equal(endFade({ back: false, on: true }, false), 'linear-gradient(to right, #000, #000 calc(100% - 14px), transparent)');
  assert.equal(endFade({ back: true, on: true }, true), 'linear-gradient(to left, transparent, #000 14px, #000 calc(100% - 14px), transparent)');
});
