import assert from 'node:assert/strict';
import { it } from 'node:test';
import { parseDeckIndex } from '@openartifactsai/slides-core';
import { configureDeck, readSlide, saveBatch, useDeck } from '../src/state/deck.ts';

/* A file the editor fails on holds its own slide, not the deck. */

const NESTED = `<section id="deep">${'<div>'.repeat(20_000)}x${'</div>'.repeat(20_000)}</section>`;
const INDEX = JSON.stringify({ v: 5, lists: 'css', format: { v: 1, shared: ['project/deck.css'] }, title: 'Deck', order: ['deep', 'plain'] });

it('opens the rest of a deck beside a slide nested too deep to read, and never writes that slide', (t) => {
  t.mock.method(console, 'warn', () => {});
  configureDeck(parseDeckIndex(INDEX).index, '', ['deep', 'plain']);
  useDeck.getState().load({
    title: 'Deck',
    readOnly: false,
    index: { text: INDEX, hash: 'h0' },
    slides: { deep: { text: NESTED, hash: 'h1' }, plain: { text: '<section id="plain"><p>Hello</p></section>', hash: 'h2' } },
  });
  const { slides, status } = useDeck.getState();
  assert.equal(status, 'ready');
  assert.equal(slides.deep?.unreadable, true);
  assert.match(slides.deep?.held ?? '', /couldn\u2019t read it/);
  assert.deepEqual(slides.deep?.slide.children, []);
  assert.equal(slides.plain?.held, undefined);
  assert.equal(slides.plain?.slide.children.length, 1);
  assert.deepEqual(Object.keys(saveBatch(useDeck.getState()).batch), []);
});

it('reads the file again once it is simpler', () => {
  const read = readSlide('deep', '<section id="deep"><p>Hello</p></section>', []);
  assert.equal(read.unreadable, undefined);
  assert.equal(read.held, undefined);
});
