import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { wordsAt } from '../src/lib/words-at.ts';

const words = (text: string, caret: number): string[] => wordsAt(text, caret).map(({ start, end }) => text.slice(start, end));

describe('the words at a caret', () => {
  it('are the one the caret is in, or the ones on its two sides', () => {
    assert.deepEqual(words('Load the data', 6), ['the']);
    assert.deepEqual(words('Load the data', 4), ['Load']);
    assert.deepEqual(words('Load the data', 5), ['the']);
    assert.deepEqual(words('Load the data', 13), ['data']);
    assert.deepEqual(words('\u6570\u636e\u5206\u6790', 2), ['\u5206\u6790', '\u6570\u636e']);
  });

  it('leave out spaces and punctuation', () => {
    assert.deepEqual(words('a  - b', 2), []);
    assert.deepEqual(words('', 0), []);
  });
});
