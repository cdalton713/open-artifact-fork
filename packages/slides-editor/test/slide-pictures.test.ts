import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, createSourceDeck, readSourceSlide, type Slide } from '@openartifactsai/slides-core';
import { isSourceSlide, loopsForever, pictureObjects, pictureParts, svgCandidates, svgInPlace } from '../src/lib/slide-pictures.ts';

const AT = 'position:absolute;left:0;top:0;width:300px;height:60px';
const blob = (digit: string): string => `/_blob/${digit.repeat(32)}`;
const inline = (body: string, attrs = ''): Slide => compileSlide(`<section id="s" ${attrs}>${body}</section>`, { id: 's', lints: false }).slide;

describe('the pictures of a slide', () => {
  const slide = inline(
    `<img src="${blob('a')}" style="${AT}"><img src="${blob('a')}" style="${AT}">`
      + `<div style="${AT}"><h1 style="${AT};background:url(${blob('b')}) center / cover;background-clip:text">April</h1><img src="${blob('c')}" style="${AT}"></div>`
      + `<img src="${blob('d')}" data-video="${blob('e')}" style="${AT}"><p style="${AT}">text</p>`,
  );

  it('are its objects, fills and posters, each once; a clip is not one', () => {
    assert.deepEqual(svgCandidates(slide).sort(), ['a', 'b', 'c', 'd'].map(blob));
    assert.deepEqual(pictureObjects(slide), ['a', 'c', 'd'].map(blob));
  });

  it('include a design system\u2019s drawings', () => {
    assert.deepEqual(svgCandidates(inline(`<img src="project/ds/kit/logo.svg" style="${AT}"><img src="project/ds/kit/photo.png" style="${AT}">`)), ['project/ds/kit/logo.svg']);
  });

  it('include a drawing written into the fill of a text', () => {
    const drawing = '<svg xmlns="http://www.w3.org/2000/svg"><title>\u00e9</title></svg>';
    const address = `data:image/svg+xml;base64,${Buffer.from(drawing).toString('base64')}`;
    assert.deepEqual(svgCandidates(inline(`<h1 style="${AT};background:url(${address}) center / cover;background-clip:text">April</h1>`)), [address]);
    assert.equal(svgInPlace(address), drawing);
    assert.equal(svgInPlace(blob('a')), null);
    assert.equal(svgInPlace('data:image/png;base64,AAAA'), null);
    assert.equal(svgInPlace('data:image/svg+xml;base64,A'), null);
  });

  it('are drawn ahead with only the objects that hold one', () => {
    assert.deepEqual(pictureParts(slide)?.children, slide.children.slice(0, 4));
    assert.equal(pictureParts(inline(`<p style="${AT}">text</p>`)), null);
  });
});

describe('pictures that move', () => {
  it('go on for ever by an endless loop in either way of writing it', () => {
    assert.equal(loopsForever('<svg><animate repeatCount="indefinite"/></svg>'), true);
    assert.equal(loopsForever("<svg><animate repeatDur='indefinite'/></svg>"), true);
    assert.equal(loopsForever('<svg><style>.a{animation:spin 1s linear infinite}</style></svg>'), true);
    assert.equal(loopsForever('<svg><animate repeatCount="3" begin="indefinite"/></svg>'), false);
  });

  it('knows a slide of a source deck', () => {
    assert.equal(isSourceSlide(readSourceSlide('<section id="s"><p>a</p></section>', createSourceDeck(''), { id: 's', index: 0, lints: false }).slide), true);
    assert.equal(isSourceSlide(inline(`<p style="${AT}">a</p>`)), false);
  });
});
