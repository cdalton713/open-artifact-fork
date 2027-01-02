import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { itemNumber, listMarker, listNumbering, markerWord, type DrawnMarker } from '../src/list-marker.ts';
import { groupLines, type Word } from '../src/text-layer.ts';

describe('the text of a list marker', () => {
  it('is the character the browser draws', () => {
    assert.deepEqual(['disc', 'circle', 'square', 'none'].map((type) => listMarker(type, 1)), ['\u2022', '\u25e6', '\u25aa', '']);
    const written = { decimal: '4.', 'decimal-paren': '4)', 'decimal-parens': '(4)', 'decimal-plain': '4', 'lower-alpha': 'd.', 'lower-alpha-paren': 'd)', 'upper-alpha-parens': '(D)', 'lower-roman-parens': '(iv)', 'upper-roman': 'IV.', 'circled-decimal': '\u2463', 'filled-circled-decimal': '\u2779' };
    for (const [type, text] of Object.entries(written)) assert.equal(listMarker(type, 4), text, type);
  });

  it('goes on past the end of an alphabet and of the circled numbers', () => {
    assert.deepEqual([26, 27, 52, 703].map((n) => listMarker('lower-alpha', n)), ['z.', 'aa.', 'az.', 'aaa.']);
    assert.deepEqual([9, 14, 40, 1994, 0].map((n) => listMarker('upper-roman', n)), ['IX.', 'XIV.', 'XL.', 'MCMXCIV.', '0.']);
    assert.deepEqual([1, 10, 11, 20, 21].map((n) => listMarker('circled-decimal', n)), ['\u2460', '\u2469', '\u246a', '\u2473', '21']);
    assert.deepEqual([1, 10, 11, 20, 21].map((n) => listMarker('filled-circled-decimal', n)), ['\u2776', '\u277f', '\u24eb', '\u24f4', '21']);
  });

  it('is a marker of its own as written, unless its font draws it as a shape', () => {
    assert.equal(listMarker('"\u2713 "', 1, 'Inter, sans-serif'), '\u2713');
    assert.equal(listMarker('"\u2014"', 1, 'Wingdings'), '\u2014');
    assert.equal(listMarker('"\u00fc"', 1, 'Inter'), '\u00fc');
    assert.equal(listMarker('"\u00fc"', 1, 'Wingdings, sans-serif'), '\u2022');
    assert.equal(listMarker('"3)"', 1, '"Wingdings"'), '3)');
    assert.equal(listMarker('"\uf0b7"', 1, 'Symbol'), '\u2022');
    assert.equal(listMarker('""', 1), '');
  });

  it('has the numbering PDF knows, whatever is around the number', () => {
    const kinds = { none: 'None', disc: 'Disc', circle: 'Circle', square: 'Square', 'decimal-paren': 'Decimal', 'circled-decimal': 'Decimal', 'filled-circled-decimal': 'Decimal', 'lower-alpha-parens': 'LowerAlpha', 'upper-latin': 'UpperAlpha', 'lower-roman-paren': 'LowerRoman', 'upper-roman': 'UpperRoman' };
    for (const [type, kind] of Object.entries(kinds)) assert.equal(listNumbering(type), kind, type);
    assert.equal(listNumbering('"\u2713"'), undefined);
  });
});

describe('the number of a list item', () => {
  const none = [undefined, undefined, undefined];

  it('counts from the start of the list, down in a reversed one', () => {
    assert.deepEqual(none.map((_, index) => itemNumber(none, index, {})), [1, 2, 3]);
    assert.deepEqual(none.map((_, index) => itemNumber(none, index, { start: 5 })), [5, 6, 7]);
    assert.deepEqual(none.map((_, index) => itemNumber(none, index, { reversed: true })), [3, 2, 1]);
    assert.deepEqual(none.map((_, index) => itemNumber(none, index, { reversed: true, start: 10 })), [10, 9, 8]);
  });

  it('goes on from an item with a number of its own', () => {
    assert.deepEqual([0, 1, 2, 3].map((index) => itemNumber([undefined, 7, undefined, undefined], index, {})), [1, 7, 8, 9]);
  });
});

describe('a marker among the words of its item', () => {
  const word = (text: string, left: number, top: number, more: Partial<Word> = {}): Word => ({ text, left, right: left + 30, top, bottom: top + 12, size: 10, space: true, block: 2, item: 0, ...more });
  const marker = (more: Partial<DrawnMarker> = {}): DrawnMarker => ({ text: '\u2022', size: 10, width: 8, rightToLeft: false, ...more });

  it('stands before the first line, on its baseline', () => {
    const words = [word('First', 100, 50, { link: 3 }), word('line', 134, 50), word('second', 60, 64)];
    const placed = markerWord(marker({ size: 14 }), words, 0)!;
    assert.deepEqual(placed, { text: '\u2022 ', left: 92, right: 100, top: 50, bottom: 62, size: 10, space: false, block: 2, item: 0, label: true });
    assert.deepEqual(groupLines([placed, ...words]).map((line) => line.text), ['\u2022 ', 'First', 'line', 'second']);
  });

  it('is on the right of a line read from there, and left out of one read both ways', () => {
    const hebrew = [word('\u05e9\u05dc\u05d5\u05dd', 100, 50), word('\u05e2\u05d5\u05dc\u05dd', 66, 50)];
    const placed = markerWord(marker({ rightToLeft: true }), hebrew, 0)!;
    assert.deepEqual([placed.text, placed.left, placed.right], [' \u2022', 130, 138]);
    assert.ok(markerWord(marker({ rightToLeft: true, text: '3.' }), hebrew, 0));
    assert.equal(markerWord(marker({ rightToLeft: true, text: 'a.' }), hebrew, 0), undefined);
    assert.equal(markerWord(marker({ rightToLeft: true }), [...hebrew, word('PDF', 30, 50)], 0), undefined);
    assert.equal(markerWord(marker({ rightToLeft: true }), [word('PDF', 30, 50)], 0), undefined);
    assert.equal(markerWord(marker(), hebrew, 0), undefined);
  });

  it('comes before turned text along the way it reads', () => {
    const down = markerWord(marker(), [word('Up', 100, 50, { turn: 'down' })], 0)!;
    assert.deepEqual([down.top, down.bottom], [42, 50]);
    const up = markerWord(marker(), [word('Up', 100, 50, { turn: 'up' })], 0)!;
    assert.deepEqual([up.top, up.bottom], [62, 70]);
  });
});
