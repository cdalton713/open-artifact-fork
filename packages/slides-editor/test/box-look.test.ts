import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LIMITS, compileSlide } from '@openartifactsai/slides-core';
import { canLoseFill, cornersCss, fillState, isOutlinedPicture } from '../src/lib/box-look.ts';

const element = (body: string) => compileSlide(`<section id="s">${body}</section>`, { id: 's', lints: false }).slide.children[0]!;
const shape = (style: string) => element(`<x-shape kind="rect" style="width:200px;height:100px;${style}"></x-shape>`);
const both = shape('background:#d97757;border:4px solid #141413');
const filled = shape('background:#2563eb');
const stroked = shape('border:4px solid #141413');
const graded = shape('background:linear-gradient(90deg,#d97757,#141413);border:4px solid #141413');
const box = element('<div style="width:200px;height:100px;background:#d97757"></div>');

describe('the fill of a selection', () => {
  it('can go when a shape keeps its stroke, whatever the others are', () => {
    assert.equal(fillState([both, filled]), 'removable');
    assert.equal(fillState([filled, both]), 'removable');
    assert.equal(fillState([graded, filled]), 'removable');
    assert.deepEqual([both, filled, stroked, graded, box].map(canLoseFill), [true, false, false, true, true]);
  });

  it('is needed by shapes without a stroke, and is not there to remove on shapes without a fill', () => {
    assert.equal(fillState([filled]), 'needed');
    assert.equal(fillState([box, filled]), 'needed');
    assert.equal(fillState([filled, box]), 'removable');
    assert.equal(fillState([stroked]), 'none');
    assert.equal(fillState([stroked, filled]), 'needed');
  });
});

describe('the corners of a box', () => {
  const picture = LIMITS.borderRadius;
  const plain = LIMITS.borderRadiusVaried;
  const written = (css: string, body: (style: string) => string) => element(body(`width:900px;height:900px;border-radius:${css}`)).style['border-radius'];

  it('stop at what the element takes, and are one value once they are equal', () => {
    assert.equal(cornersCss([600, 600, 300, 300], 'px', picture), '600px 600px 300px 300px');
    assert.equal(cornersCss([600, 300, 300, 300], 'px', plain), '300px');
    assert.equal(cornersCss([600, 300, 100, 100], 'px', plain), '256px 256px 100px 100px');
    assert.equal(cornersCss([600, 600, 600, 600], 'px', plain), '600px');
    assert.equal(cornersCss([0, 0, 0, 0], 'px', plain), '');
    assert.equal(cornersCss([10, 80, 20, 20], '%', 50), '10% 50% 20% 20%');
  });

  it('read back from the file as they were written', () => {
    const img = (style: string) => `<img src="/_blob/11111111111111111111111111111111" alt="" style="${style}">`;
    const div = (style: string) => `<div style="background:#d97757;${style}"></div>`;
    assert.equal(written('600px 600px 300px 300px', img), '600px 600px 300px 300px');
    assert.equal(written('200px', img), '200px');
    assert.equal(written('3000px', img), '2048px');
    assert.equal(written('256px 256px 100px 100px', div), '256px 256px 100px 100px');
  });
});

describe('a picture cut to an outline', () => {
  it('is told from one that is not', () => {
    const picture = (more: string) => element(`<img src="/_blob/11111111111111111111111111111111" alt="" ${more} style="width:300px;height:200px">`);
    assert.equal(isOutlinedPicture(picture('data-outline="M0 0L100 0L50 100Z"')), true);
    assert.equal(isOutlinedPicture(picture('')), false);
  });
});
