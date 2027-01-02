import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, createSourceDeck, nodeText, readSourceSlide, type Slide, type SlideNode } from '@openartifactsai/slides-core';
import { layoutsAsUsed } from '../src/lib/own-layouts.ts';

const asIs = (words: string): string => words;
const slideOf = (id: string, body: string): Slide => compileSlide(`<section id="${id}">${body}</section>`, { id, lints: false }).slide;
const footer = (id: string, words: string, color: string): string => `<p id="${id}" style="position:absolute;left:100px;top:980px;width:600px;color:${color}">${words}</p>`;

function only(slides: readonly Slide[], layout: Slide, translate = asIs): Slide {
  const [first] = layoutsAsUsed([{ name: 'Quarter review', slide: layout }], slides, translate);
  assert.equal(first?.name, 'Quarter review');
  return first.slide;
}

function byId(slide: Slide, id: string): SlideNode {
  const found = slide.children.find((node) => node.id === id);
  assert.ok(found);
  return found;
}

describe('own layouts of a deck as its slides use them', () => {
  const layout = slideOf('quarter', `<h2>Quarter</h2>${footer('template-footer-1-note', 'Draft', '#111111')}`);

  it('takes the footer most slides have', () => {
    const slides = [
      slideOf('a', footer('template-footer-1-note', 'Old Co', '#222222')),
      slideOf('b', footer('template-footer-1-note', 'New Co', '#333333')),
      slideOf('c', footer('template-footer-1-note', 'New Co', '#333333')),
    ];
    const box = byId(only(slides, layout), 'template-footer-1-note');
    assert.equal(nodeText(box), 'New Co');
    assert.equal(box.style.color, '#333333');
    assert.equal(nodeText(only(slides, layout).children[0]!), 'Quarter');
  });

  it('takes only the words of a footer whose id ends differently on the slides', () => {
    const slides = [slideOf('a', footer('template-footer-1-a', 'New Co', '#333333')), slideOf('b', footer('template-footer-2-note', 'Other', '#444444'))];
    const box = byId(only(slides, layout), 'template-footer-1-note');
    assert.equal(nodeText(box), 'New Co');
    assert.equal(box.style.color, '#111111');
  });

  it('leaves a box alone that no slide has, or has as something else', () => {
    assert.deepEqual(only([slideOf('a', '<p>Hello</p>')], layout), layout);
    assert.deepEqual(only([slideOf('a', '<div id="template-footer-1-note"><p>Hello</p></div>')], layout), layout);
  });

  it('keeps the page number of the new slide, and does not count slides apart for theirs', () => {
    const deck = createSourceDeck('.page { counter-increment: page } .page-no::after { content: counter(page) } .page-no { position: absolute; left: 1700px; top: 980px; width: 100px }');
    const read = (id: string, index: number, color: string): Slide =>
      readSourceSlide(`<section id="${id}" class="page"><div class="page-no" id="template-number" style="color:${color}"></div></section>`, deck, { id, index, lints: false }).slide;
    const made = byId(only([read('a', 0, '#aa0000'), read('b', 1, '#333333'), read('c', 2, '#333333')], read('quarter', 6, '#111111')), 'template-number');
    assert.equal(made.style.color, '#333333');
    assert.ok(made.kind === 'box');
    assert.deepEqual(made.children.map(nodeText), ['7']);
  });

  it('shows the sample words in the language of the reader', () => {
    const own = slideOf('own', '<h2 data-starter="Heading">Heading</h2><h3>Heading</h3><ul data-starter="First point|Second point"><li>First point</li><li>Second point</li></ul>');
    const shown = only([], own, (words) => words.toUpperCase());
    assert.deepEqual(shown.children.map(nodeText), ['HEADING', 'Heading', 'FIRST POINT\nSECOND POINT']);
    const [title, , list] = shown.children;
    assert.ok(title?.kind === 'text' && list?.kind === 'list');
    assert.equal(title.starter, 'HEADING');
    assert.equal(list.starter, 'FIRST POINT\nSECOND POINT');
  });
});
