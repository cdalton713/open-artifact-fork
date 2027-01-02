import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { parseDeckIndex, type Slide } from '@openartifactsai/slides-core';
import { configureDeck, useDeck } from '../src/state/deck.ts';

/* An edit that finishes an earlier undo step: the height a frame gets once its artifact has loaded. */

const deck = () => useDeck.getState();
const notes = () => deck().slides.one!.slide.notes;
const write = (text: string, options?: Parameters<ReturnType<typeof deck>['apply']>[2]): void => {
  const slide: Slide = { ...deck().slides.one!.slide, notes: text };
  deck().apply(text, { slides: { one: slide } }, options);
};

describe('finishing an undo step', () => {
  beforeEach(() => {
    const index = JSON.stringify({ v: 5, title: 'Deck', order: ['one'] });
    configureDeck(parseDeckIndex(index).index, null, ['one']);
    deck().load({ title: 'Deck', readOnly: false, index: { text: index, hash: 'i' }, slides: { one: { text: '<section id="one"><h1>One</h1></section>', hash: 'h' } } });
  });

  it('joins the last step, under its name, and goes with it', () => {
    const before = notes();
    const had = deck().undo.length;
    write('put on');
    write('fitted', { into: deck().undo.at(-1) });
    assert.equal(deck().undo.length, had + 1);
    assert.equal(deck().undo.at(-1)!.label, 'put on');
    deck().undoStep();
    assert.equal(notes(), before);
    deck().redoStep();
    assert.equal(notes(), 'fitted');
  });

  it('is a step of its own once another came after', () => {
    const had = deck().undo.length;
    write('put on');
    const step = deck().undo.at(-1);
    write('typed');
    write('fitted', { into: step });
    assert.equal(deck().undo.length, had + 3);
    deck().undoStep();
    assert.equal(notes(), 'typed');
  });
});
