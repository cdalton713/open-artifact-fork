import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  boundsInTheWay,
  inkReach,
  inLetters,
  lineShape,
  nearestLine,
  onBorder,
  onLetters,
  onLine,
  paintedImage,
  pictureKeepsPress,
  shownPart,
  strokeReach,
  wordsTakePress,
} from '../src/lib/press-ink.ts';

const word = { fontBoundingBoxAscent: 40, fontBoundingBoxDescent: 10, actualBoundingBoxAscent: 36, actualBoundingBoxDescent: 9 };
const capital = { actualBoundingBoxAscent: 30 };
const line = lineShape(word, capital);

describe('how near a press has to be', () => {
  test('a finger reaches further than a mouse or a pen', () => {
    assert.deepEqual(['mouse', 'pen', 'touch'].map(inkReach), [3, 3, 8]);
    assert.deepEqual(['mouse', 'pen', 'touch'].map(strokeReach), [6, 10, 16]);
  });

  test('a line lies in the way only when its bounds are larger than the reach', () => {
    assert.equal(boundsInTheWay({ w: 300, h: 6 }, 6), false);
    assert.equal(boundsInTheWay({ w: 300, h: 7 }, 6), true);
    assert.equal(boundsInTheWay({ w: 7, h: 7 }, 6), false);
  });
});

describe('words under a press', () => {
  test('words of 128 px still take the press, larger ones are decoration', () => {
    const plain = { locked: false, editing: false };
    assert.equal(wordsTakePress({ ...plain, size: 128 }), true);
    assert.equal(wordsTakePress({ ...plain, size: 128.5 }), false);
    assert.equal(wordsTakePress({ size: 40, locked: true, editing: false }), false);
    assert.equal(wordsTakePress({ size: 300, locked: true, editing: true }), true);
  });

  test('letters keep between the baseline and the top of a capital', () => {
    assert.deepEqual(line, { above: 40, below: 10, inkTop: 30, inkBottom: 0 });
    // A quote mark hangs over the baseline.
    assert.equal(lineShape({ ...word, actualBoundingBoxDescent: -20 }, capital).inkBottom, 20);
    // The baseline is 15 px under the middle of a line 40 px over it and 10 px under it.
    const at = (y: number, slack = 0) => onLetters({ x: 0, y }, 200, line, slack);
    assert.deepEqual([at(15), at(-15), at(15.5), at(-15.5)], [true, true, false, false]);
    assert.deepEqual([at(18, 3), at(18.5, 3), at(-18, 3), at(-18.5, 3)], [true, false, true, false]);
    assert.equal(onLetters({ x: 100, y: 0 }, 200, line, 3), true);
    assert.equal(onLetters({ x: 101, y: 0 }, 200, line, 3), false);
    assert.equal(inLetters(30, line), true);
  });

  test('a whole line is its line height, and its own thickness past either end', () => {
    assert.equal(onLine({ x: 150, y: 0 }, 200, line, 0, 3), true);
    assert.equal(onLine({ x: 151, y: 0 }, 200, line, 0, 3), false);
    assert.equal(onLine({ x: 0, y: 28 }, 200, line, 0, 3), true);
    assert.equal(onLine({ x: 0, y: 29 }, 200, line, 0, 3), false);
    assert.equal(onLine({ x: 0, y: 43 }, 200, line, 80, 3), true);
  });

  test('a run-over line gives way only to a line that is nearer', () => {
    assert.equal(nearestLine(50, [{ top: 0, height: 20 }, { top: 40, height: 30 }]), 5);
    assert.equal(nearestLine(50, []), Infinity);
  });
});

describe('the border of a box', () => {
  const box = { w: 200, h: 100 };

  test('counts where it is drawn, and a little inside it', () => {
    assert.equal(onBorder({ x: 0, y: -45 }, box, [2, 0, 0, 0], 3), true);
    assert.equal(onBorder({ x: 0, y: -44 }, box, [2, 0, 0, 0], 3), false);
    assert.equal(onBorder({ x: 0, y: 45 }, box, [2, 0, 0, 0], 3), false);
    assert.equal(onBorder({ x: 97, y: 0 }, box, [2, 2, 2, 2], 3), true);
    assert.equal(onBorder({ x: -99, y: 0 }, box, [0, 0, 0, 0], 3), false);
  });
});

describe('the see-through part of a picture', () => {
  test('is where the fit and the position leave the box empty', () => {
    const box = { w: 400, h: 400 };
    assert.deepEqual(paintedImage(box, { w: 200, h: 100 }, 'contain', '50% 50%'), { x: 0, y: 100, w: 400, h: 200 });
    assert.deepEqual(paintedImage(box, { w: 200, h: 100 }, 'contain', '50% 0%'), { x: 0, y: 0, w: 400, h: 200 });
    assert.deepEqual(paintedImage(box, { w: 200, h: 100 }, 'cover', '100% 50%'), { x: -400, y: 0, w: 800, h: 400 });
    assert.deepEqual(paintedImage(box, { w: 100, h: 101 }, 'fill', '50% 50%'), { x: 0, y: -2, w: 400, h: 404 });
  });

  test('counts as drawn when it cannot be followed', () => {
    const box = { w: 400, h: 400 };
    assert.equal(paintedImage(box, { w: 200, h: 100 }, 'fill', '50% 50%'), null);
    assert.equal(paintedImage(box, { w: 200, h: 100 }, 'none', '50% 50%'), null);
    assert.equal(paintedImage(box, { w: 200, h: 100 }, 'contain', '10px 50%'), null);
    assert.equal(paintedImage(box, { w: 300, h: 150 }, 'contain', '50% 50%'), null);
    assert.equal(paintedImage(box, { w: 0, h: 0 }, 'contain', '50% 50%'), null);
  });

  test('is kept, unless something smaller or beside it is drawn under it', () => {
    const slide = { x: 0, y: 0, w: 1000, h: 500 };
    const picture = { x: 100, y: 100, w: 200, h: 200 };
    assert.equal(pictureKeepsPress(picture, slide, null), true);
    assert.equal(pictureKeepsPress(picture, slide, 'holder'), true);
    assert.equal(pictureKeepsPress(picture, slide, { x: 50, y: 50, w: 400, h: 300 }), true);
    assert.equal(pictureKeepsPress(picture, slide, { x: 150, y: 150, w: 50, h: 50 }), false);
    assert.equal(pictureKeepsPress(picture, slide, { x: 200, y: 100, w: 400, h: 200 }), false);
    assert.equal(pictureKeepsPress(picture, slide, { ...picture }), false);
  });

  test('a picture over nine tenths of the slide is a backdrop', () => {
    const slide = { x: 0, y: 0, w: 1000, h: 500 };
    assert.equal(pictureKeepsPress({ x: 0, y: 0, w: 900, h: 500 }, slide, null), false);
    assert.equal(pictureKeepsPress({ x: 0, y: 0, w: 899, h: 500 }, slide, null), true);
  });

  test('a frame that crops the picture stands for it', () => {
    const picture = { x: 0, y: 0, w: 400, h: 400 };
    const frame = { x: 100, y: 100, w: 50, h: 50 };
    assert.deepEqual(shownPart(picture, frame), frame);
    assert.deepEqual(shownPart(picture, { x: -10, y: 0, w: 500, h: 400 }), picture);
    assert.deepEqual(shownPart(picture, null), picture);
  });
});
