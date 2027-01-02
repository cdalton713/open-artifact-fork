import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, type Slide } from '@openartifactsai/slides-core';
import { nextLayout } from '../src/lib/next-layout.ts';

const drawn = (background: string, more = ''): Slide =>
  compileSlide(`<section id="s"${background ? ` style="background:${background}"` : ''}><hr style="position:absolute;left:0;top:0;width:200px">${more}</section>`, { id: 's', lints: false }).slide;

describe('the layout of a slide added without choosing one', () => {
  it('is a title and body on white, on a slide without a colour, and without a slide', () => {
    for (const background of ['#FFFFFF', '#fff', 'white', '']) assert.equal(nextLayout([drawn(background)], drawn(background), false), 'title-body', background);
    assert.equal(nextLayout([], null, false), 'title-body');
  });

  it('is a title and body on a dark slide of a deck that has text or a look', () => {
    const dark = drawn('#101820');
    assert.equal(nextLayout([dark, drawn('#101820', '<p>Words</p>')], dark, false), 'title-body');
    assert.equal(nextLayout([dark], dark, true), 'title-body');
  });

  it('is blank on colour, a gradient or a picture in a deck without text', () => {
    for (const background of ['#101820', '#FFFFFE', 'linear-gradient(90deg, #ffffff, #ffffff)']) assert.equal(nextLayout([drawn(background)], drawn(background), false), 'blank', background);
  });
});
