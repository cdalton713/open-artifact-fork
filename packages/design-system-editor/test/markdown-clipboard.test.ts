import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { breaksLine, raised, raisedNumber } from '../src/markdown/markdown-clipboard.ts';
import { itemNumbers, wholeNumber } from '../src/markdown/markdown-dom.ts';

describe('pasted raised numbers', () => {
  it('writes digits and signs raised', () => {
    assert.equal(raised('3'), '\u00b3');
    assert.equal(raised('-12'), '\u207b\u00b9\u00b2');
    assert.equal(raised('\u22122'), '\u207b\u00b2');
    assert.equal(raised('a1'), 'a\u00b9', 'letters stay as they are');
  });
});

describe('what a raised number follows', () => {
  const sup = (words: string): HTMLElement => ({ tagName: 'SUP', textContent: words, style: { verticalAlign: '' } }) as HTMLElement;

  it('is cut off only by elements that break the line', () => {
    for (const tag of ['P', 'DIV', 'BR', 'LI', 'UL', 'OL', 'PRE', 'BLOCKQUOTE', 'H1', 'H6', 'HR']) assert.equal(breaksLine(tag), true, tag);
    for (const tag of ['SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'DT', 'DD', 'FIGCAPTION', 'SUMMARY', 'SPAN']) assert.equal(breaksLine(tag), false, tag);
  });

  it('is the words before it', () => {
    assert.equal(raisedNumber(sup('2'), '5 m'), '\u00b2');
    assert.equal(raisedNumber(sup('2'), ''), null);
    assert.equal(raisedNumber(sup('2'), 'a '), null);
  });
});

describe('the numbers of an ordered list', () => {
  const none = undefined;

  it('counts from its start, or from 1', () => {
    assert.deepEqual(itemNumbers([none, none, none], none, false), [1, 2, 3]);
    assert.deepEqual(itemNumbers([none, none], 3, false), [3, 4]);
    assert.deepEqual(itemNumbers([none, none], 0, false), [0, 1]);
  });

  it('counts down a reversed list, from its number of items without a start', () => {
    assert.deepEqual(itemNumbers([none, none, none], none, true), [3, 2, 1]);
    assert.deepEqual(itemNumbers([none, none], 10, true), [10, 9]);
    assert.deepEqual(itemNumbers([none, none, none], 1, true), [1, 0, 0], 'nothing is written below 0');
  });

  it('goes on from an item with its own value, in the list\u2019s direction', () => {
    assert.deepEqual(itemNumbers([none, 7, none], none, false), [1, 7, 8]);
    assert.deepEqual(itemNumbers([9, none, none], none, false), [9, 10, 11]);
    assert.deepEqual(itemNumbers([none, 7, none], none, true), [3, 7, 6]);
  });

  it('reads a start or value of up to four digits', () => {
    assert.equal(wholeNumber('0'), 0);
    assert.equal(wholeNumber('12'), 12);
    for (const text of [null, '', '-1', '2.5', '12345']) assert.equal(wholeNumber(text), undefined, String(text));
  });
});
