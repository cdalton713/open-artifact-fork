import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ShapeNode } from '@openartifactsai/slides-core';
import { shapeGradientPaint, shapeInk } from '../src/render/shape-paint.ts';

const shape = (background: string, more: Partial<ShapeNode> = {}): ShapeNode => ({ kind: 'shape', shape: 'diamond', style: { background }, ...more });

describe('shapeGradientPaint', () => {
  it('leaves a plain color to the drawing', () => {
    assert.equal(shapeGradientPaint(shape('#f00')), null);
    assert.equal(shapeGradientPaint({ ...shape(''), style: {} }), null);
  });

  it('cuts the gradient to the shape', () => {
    const background = 'linear-gradient(45deg, #f00, #00f)';
    assert.deepEqual(shapeGradientPaint(shape(background)), {
      position: 'absolute', inset: 0, background, clipPath: 'polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%)',
    });
    const paint = shapeGradientPaint(shape(background, { shape: 'rect', outline: 'M50 0 L100 100 L0 100 Z' }));
    assert.equal(paint?.clipPath, undefined);
    assert.match(decodeURIComponent(/svg\+xml,([^"]*)"/.exec(String(paint?.mask))?.[1] ?? ''), /<path d="M50 0 L100 100 L0 100 Z"\/>/);
  });
});

describe('shapeInk', () => {
  it('reads a gradient by its middle stop', () => {
    assert.equal(shapeInk('linear-gradient(90deg, #111, #222)', '#fff'), '#fff');
    assert.equal(shapeInk('linear-gradient(90deg, #eee, #ddd)', '#111'), '#000');
    assert.equal(shapeInk('linear-gradient(#fff, #111, #fff)', '#fff'), '#fff');
  });

  it('sees the slide through a clear stop, a clear fill and none', () => {
    assert.equal(shapeInk('linear-gradient(#111, rgba(17, 17, 17, 0.1))', '#fff'), '#000');
    assert.equal(shapeInk('rgba(255, 255, 255, 0.1)', '#101820'), '#fff');
    assert.equal(shapeInk(undefined, 'linear-gradient(#111, #222)'), '#fff');
    assert.equal(shapeInk(undefined, undefined), '#000');
  });
});
