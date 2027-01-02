import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, createSourceDeck, readSourceSlide, type EmbedNode, type Slide } from '@openartifactsai/slides-core';
import { embedMarks, embedState, pageState, restingStep } from '../src/render/embed-state.ts';

const embed = (attrs = '') => `<x-embed${attrs} style="position:absolute;left:0;top:0;width:300px;height:200px"><p>page</p></x-embed>`;
const slideOf = (attrs?: string) => `<section id="s"><p class="fragment">a</p><p class="fragment">b</p>${embed(attrs)}</section>`;
const source = (attrs?: string) => readSourceSlide(slideOf(attrs), createSourceDeck(''), { id: 's', lints: false }).slide;
const state = (slide: Slide, playing?: number) => embedState(slide.children.at(-1) as EmbedNode, playing, restingStep(slide));

describe('embedState', () => {
  it('gives a numbered page of a source slide the last step, and the current one in a show', () => {
    assert.deepEqual(state(source(' data-scene="2"')), { step: 2, scene: 2 });
    assert.deepEqual(state(source(' data-scene="2"'), 0), { step: 0, scene: 2 });
    assert.deepEqual(state(source(' data-scene="0"'), 1), { step: 1, scene: 0 });
  });

  it('gives a page without a number only the steps of a show', () => {
    assert.equal(state(source()), undefined);
    assert.deepEqual(state(source(), 1), { step: 1 });
  });

  it('gives no steps on a slide with inline styles', () => {
    const { slide } = compileSlide(slideOf(' data-scene="7"'), { id: 's', lints: false });
    assert.deepEqual(state(slide), { scene: 7 });
    assert.deepEqual(state(slide, 1), { scene: 7 });
  });

  it('tells the pages of an exported file the same', () => {
    const { slide: plain } = compileSlide(slideOf(' data-scene="7"'), { id: 's', lints: false });
    for (const slide of [source(), source(' data-scene="0"'), plain]) {
      assert.deepEqual(pageState(embedMarks(slide.children.at(-1) as EmbedNode), 1) ?? undefined, state(slide, 1));
    }
    const { slide: silent } = compileSlide(slideOf(), { id: 's', lints: false });
    assert.equal(pageState(embedMarks(silent.children.at(-1) as EmbedNode), 1), null);
  });
});
