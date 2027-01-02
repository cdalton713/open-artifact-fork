import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { parseDeckIndex } from '@openartifactsai/slides-core';
import { onHistoryMove } from '../src/lib/history-moves.ts';
import { useDeck } from '../src/state/deck.ts';

const index = JSON.stringify({ v: 5, title: 'Deck', order: ['a', 'b'] });
const page = (id: string, words: string) => `<section id="${id}"><p>${words}</p></section>`;
const deck = () => useDeck.getState();
const say = (id: string, words: string): void => {
  const { slide } = deck().slides[id]!;
  deck().apply('Edit text', { slides: { [id]: { ...slide, notes: words } } });
};

describe('onHistoryMove', () => {
  let moves = 0;
  beforeEach(() => {
    assert.deepEqual(parseDeckIndex(index).index.order, ['a', 'b']);
    deck().load({ title: 'Deck', readOnly: false, index: { text: index, hash: 'i' }, slides: { a: { text: page('a', 'One'), hash: 'a' }, b: { text: page('b', 'Two'), hash: 'b' } } });
    say('a', 'first');
    moves = 0;
    onHistoryMove(useDeck, () => moves++);
  });

  it('says once that another edit came after the step', () => {
    say('b', 'second');
    say('b', 'third');
    assert.equal(moves, 1);
  });

  it('says that the step was undone', () => {
    deck().undoStep();
    assert.equal(moves, 1);
  });

  it('keeps still for a change that is no step, and once it was told to stop', () => {
    useDeck.setState({ revision: deck().revision + 1 });
    assert.equal(moves, 0);
    let later = 0;
    onHistoryMove(useDeck, () => later++)();
    say('b', 'second');
    assert.deepEqual([moves, later], [1, 0]);
  });
});
