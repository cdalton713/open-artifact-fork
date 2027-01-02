/** The title the page, the show's window and the exports go by. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deckTitle } from '../src/lib/deck-title.ts';
import { useDeck } from '../src/state/deck.ts';

const written = (title: string): string => JSON.stringify({ v: 5, title, order: [] });

describe('the title of the deck', () => {
  it('goes by the title shown above the editor, and by the written one while that is a placeholder', () => {
    const titled = (title: string, written: string): string => deckTitle({ title, index: { title: written } });
    assert.equal(titled('New', 'Old'), 'New');
    assert.equal(titled('Untitled deck', 'Q4 Strategy'), 'Q4 Strategy');
    assert.equal(titled(' ', 'Q4 Strategy'), 'Q4 Strategy');
    assert.equal(titled('Untitled deck', 'Untitled'), 'Untitled deck');
    assert.equal(titled('', ' '), '');
  });

  it('follows a rename that reaches the open deck through its file', () => {
    const doc = () => useDeck.getState();
    doc().load({ title: 'Old', readOnly: false, index: { text: written('Old'), hash: 'i1' }, slides: {} });
    doc().remoteIndex(written('New'), 'i2');
    assert.equal(deckTitle(doc()), 'New');
    doc().remoteIndex(written(''), 'i3');
    assert.equal(deckTitle(doc()), 'New');
  });

  it('keeps the title shown when the file changes in another way', () => {
    const doc = () => useDeck.getState();
    doc().load({ title: 'Shown', readOnly: false, index: { text: written('Written'), hash: 'i1' }, slides: {} });
    doc().remoteIndex(JSON.stringify({ v: 5, title: 'Written', order: [], loop: true }), 'i2');
    assert.equal(deckTitle(doc()), 'Shown');
  });
});
