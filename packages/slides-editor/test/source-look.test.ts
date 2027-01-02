import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, type Slide, type SlideNode } from '@openartifactsai/slides-core';
import { flatGround, readableHere, readSizes } from '../src/lib/source-look.ts';

function slideOf(children: string, style = ''): Slide {
  const { slide, diagnostics } = compileSlide(`<section id="s" style="${style}">${children}</section>`);
  assert.deepEqual(diagnostics.filter((d) => d.level === 'error'), []);
  return slide;
}

const at = (left: number, top: number, width: number, height: number, more = ''): string =>
  `position:absolute;left:${left}px;top:${top}px;width:${width}px;height:${height}px;${more}`;
const colorOf = (node: SlideNode | undefined): string | undefined => node?.style.color;

describe('the sizes carried with copied objects', () => {
  it('keeps each size that can be used and passes over the others', () => {
    assert.deepEqual(readSizes([{ w: 400, h: 300 }, { w: -1, h: 10 }, { w: 5000, h: 10 }, null, { w: '4', h: 4 }], 6), [
      { w: 400, h: 300 }, null, null, null, null, null,
    ]);
  });
  it('is empty for a clipboard without them', () => {
    assert.deepEqual(readSizes(undefined, 2), [null, null]);
  });
});

describe('the colour a slide stands on', () => {
  it('is white where none is set, and the background where one is', () => {
    assert.equal(flatGround(slideOf('')), '#ffffff');
    assert.equal(flatGround(slideOf('', 'background:#101820')), '#101820');
    assert.equal(flatGround(slideOf('', 'background:linear-gradient(90deg,#fff,#000)')), undefined);
  });
  it('is that of a panel over the whole slide', () => {
    assert.equal(flatGround(slideOf(`<div style="${at(0, 0, 1920, 1080, 'background:#202020')}"></div>`)), '#202020');
  });
  it('is unknown where two bands share the slide', () => {
    const bands = `<div style="${at(0, 0, 960, 1080, 'background:#000')}"></div><div style="${at(960, 0, 960, 1080, 'background:#fff')}"></div>`;
    assert.equal(flatGround(slideOf(bands)), undefined);
  });
});

describe('words brought to a slide of another colour', () => {
  const white = `<p style="${at(100, 100, 400, 80, 'color:#ffffff')}">Hello</p>`;
  const [text] = slideOf(white).children;

  it('take the text colour of a slide they cannot be read on', () => {
    assert.equal(colorOf(readableHere(slideOf(''), [text!], '#101010')[0]), '#000000');
    assert.equal(colorOf(readableHere(slideOf('', 'color:#222222'), [text!], '#101010')[0]), '#222222');
  });
  it('take the most readable colour its words already have', () => {
    const page = slideOf(`<p style="${at(0, 0, 100, 40, 'color:#5a3b1c')}">A</p><p style="${at(0, 60, 100, 40, 'color:#eeeeee')}">B</p>`);
    assert.equal(colorOf(readableHere(page, [text!], '#101010')[0]), '#5a3b1c');
  });
  it('stay as they are when readable here, unreadable before, or from an unknown ground', () => {
    assert.equal(readableHere(slideOf('', 'background:#000'), [text!], '#101010')[0], text);
    assert.equal(readableHere(slideOf(''), [text!], '#ffffff')[0], text);
    assert.equal(readableHere(slideOf(''), [text!], undefined)[0], text);
  });
  it('stay as they are over a dark panel or a picture', () => {
    const panel = slideOf(`<div style="${at(50, 50, 600, 300, 'background:#111')}"></div>`);
    assert.equal(readableHere(panel, [text!], '#101010')[0], text);
    const shape = slideOf(`<x-shape kind="rect" style="${at(50, 50, 600, 300, 'background:linear-gradient(90deg,#000,#fff)')}"></x-shape>`);
    assert.equal(readableHere(shape, [text!], '#101010')[0], text);
  });
  it('stay as they are on a filled box pasted with them, and change in an unfilled one', () => {
    const card = (fill: string): SlideNode => slideOf(`<div style="${at(0, 0, 400, 200, `${fill}color:#ffffff`)}"><p>In</p></div>`).children[0]!;
    const filled = card('background:#111111;');
    assert.equal(readableHere(slideOf(''), [filled], '#101010')[0], filled);
    const [bare] = readableHere(slideOf(''), [card('')], '#101010');
    assert.equal(bare?.kind === 'box' && colorOf(bare.children[0]), '#000000');
  });
});
