import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { keepsRatio, releaseRatioLock, selectionKeepsRatio } from '../src/keep-ratio.ts';
import type { BoardElement, ShapeElement } from '../src/schema.ts';
import { autoFitPatchWithRoom, createFontFitContent, fittedBoxPatch, overflowFitSize, smallestTextScale } from '../src/text/fit.ts';
import { setTextMeasurer } from '../src/text/measure.ts';

const LONG = 'A longer label that wraps over several lines';
const PAGE = 'word '.repeat(60).trim();

const shape = (fields: Partial<ShapeElement> = {}): ShapeElement => ({ type: 'shape', id: 's', kind: 'rect', x: 0, y: 0, w: 100, h: 100, color: 'white', size: 'body', text: '', ...fields });
const circle = (fields: Partial<ShapeElement> = {}): ShapeElement => shape({ kind: 'ellipse', ...fields });
const note: BoardElement = { type: 'note', id: 'n', x: 0, y: 0, w: 120, h: 120, tilt: 0, color: 'yellow', text: '' };

before(() => setTextMeasurer((text, font) => [...text].length * font.px * 0.5));
after(() => setTextMeasurer());

describe('keeping the ratio', () => {
  it('is on for a circle, and for any shape set to', () => {
    assert.equal(keepsRatio(circle({ w: 120, h: 120 })), true);
    assert.equal(keepsRatio(circle({ w: 120.4, h: 120 })), true);
    assert.equal(keepsRatio(circle({ w: 120.5, h: 120 })), false);
    assert.equal(keepsRatio(circle({ keepRatio: false })), false);
    assert.equal(keepsRatio(shape()), false);
    assert.equal(keepsRatio(shape({ keepRatio: true })), true);
    assert.equal(keepsRatio(note), false);
  });

  it('holds a selection when all of it keeps its ratio or one shape is set to', () => {
    assert.equal(selectionKeepsRatio([circle(), circle({ id: 'b' })]), true);
    assert.equal(selectionKeepsRatio([circle(), shape()]), false);
    assert.equal(selectionKeepsRatio([shape({ keepRatio: true }), note]), true);
    assert.equal(selectionKeepsRatio([]), false);
  });

  it('stays off for an oval that a typed size makes round', () => {
    const typed = releaseRatioLock(circle({ w: 200, h: 120 }), circle({ w: 120, h: 120 }));
    assert.equal(typed.type === 'shape' && typed.keepRatio, false);
    const smaller = circle({ w: 80, h: 80 });
    assert.equal(releaseRatioLock(circle(), smaller), smaller);
    assert.equal(releaseRatioLock(note, note), note);
  });
});

describe('growing to the text in proportion', () => {
  it('grows both sides alike', () => {
    assert.deepEqual(overflowFitSize(circle({ text: LONG })), { w: 150, h: 150 });
    assert.deepEqual(overflowFitSize(circle({ text: LONG, keepRatio: false })), { w: 100, h: 227 });
    assert.deepEqual(overflowFitSize(circle({ text: PAGE })), { w: 329, h: 329 });
    assert.deepEqual(overflowFitSize(shape({ w: 160, h: 80, text: PAGE, keepRatio: true })), { w: 406, h: 203 });
    assert.deepEqual(overflowFitSize(shape({ w: 160, h: 80, text: PAGE })), { w: 160, h: 505 });
  });

  it('grows from the middle, and not when nothing is cut', () => {
    const label = shape({ w: 160, h: 80, text: LONG, keepRatio: true });
    assert.equal(overflowFitSize(label), undefined);
    assert.deepEqual(fittedBoxPatch(label), { x: -7.5, y: -4, w: 175, h: 88 });
    assert.equal(fittedBoxPatch(circle({ text: 'Hi' })), undefined);
  });

  it('stretches where growing in proportion has no room, and stays when that has none either', () => {
    const label = circle({ text: LONG });
    const beside = shape({ id: 'o', x: 110, w: 60 });
    const far = shape({ id: 'o', x: 400, w: 60 });
    const below = shape({ id: 'u', y: 110, h: 60 });
    assert.deepEqual(autoFitPatchWithRoom(label, [label, far]), { x: -25, y: -25, w: 150, h: 150 });
    assert.deepEqual(autoFitPatchWithRoom(label, [label, beside]), { x: 0, y: -63.5, w: 100, h: 227 });
    assert.equal(autoFitPatchWithRoom(label, [label, beside, below]), undefined);
  });

  it('does the same once the fonts load', () => {
    const label = circle({ text: LONG });
    const sizeOf = (...others: BoardElement[]): unknown => {
      const [fitted] = createFontFitContent()({ elements: [label, ...others] }).elements;
      return fitted?.type === 'shape' ? [fitted.w, fitted.h] : undefined;
    };
    assert.deepEqual(sizeOf(shape({ id: 'o', x: 400, w: 60 })), [150, 150]);
    assert.deepEqual(sizeOf(shape({ id: 'o', x: 140, w: 60 })), [100, 227]);
    assert.deepEqual(sizeOf(shape({ id: 'o', x: 140, w: 60 }), shape({ id: 'u', y: 130, h: 60 })), [100, 100]);
  });

  it('says how small a shape may go with its words inside', () => {
    const scale = (text: string): number => smallestTextScale(circle({ w: 200, h: 200, text }), { w: 200, h: 200 });
    assert.equal(scale(''), 0);
    assert.equal(scale('Hi'), 0.23828125);
    assert.equal(scale(LONG), 0.75);
    assert.equal(scale('Supercalifragilistic'), 1);
  });
});
