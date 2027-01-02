import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { lineMarkers, lineSpaceAbove, markerText } from '@openartifactsai/slides-core';
import { drawnLines, inlineMarkerStyle, listItemStyle, paragraphLineStyle } from '../src/lib/text-lines.ts';
import { lineOrigins } from '../src/lib/carry-lines.ts';
import { carryMarks, lineMarks, type LineMark } from '../src/lib/typed-lines.ts';

const aligned = (...sides: Array<'left' | 'center' | 'right'>): LineMark[] => sides.map((align) => ({ look: { align } }));

describe('lines with a look of their own', () => {
  it('sizes a marker and its gap by the words around it', () => {
    const style = inlineMarkerStyle({ type: 'disc', font: { size: 2, gap: 1.5, face: 'Inter' } });
    assert.equal(style.fontSize, '2em');
    assert.equal(style.minWidth, '1.5em');
    assert.equal(style.fontFamily, '"Inter", sans-serif');
    const item = new Map<string, unknown>(Object.entries(listItemStyle({ font: { size: 0.5, gap: 0 } }, undefined)));
    assert.equal(item.get('--open-artifacts-marker-size'), '0.5em');
    assert.equal(item.get('--open-artifacts-marker-gap'), '0em');
    assert.equal(item.get('--open-artifacts-marker-face'), 'initial');
  });

  it('gives the first line no room above, and the lines past the last number that one', () => {
    assert.deepEqual([0, 1, 2, 3].map((line) => lineSpaceAbove([4, 8, 12], line)), [undefined, 8, 12, 12]);
    assert.equal(lineSpaceAbove(undefined, 1), undefined);
    assert.equal(lineSpaceAbove([], 1), undefined);
  });

  it('indents the first line of a paragraph only', () => {
    const lines = drawnLines([{ text: 'one\ntwo\nthree' }], { lineLooks: [null, null, { first: 12 }] });
    const indents = (paragraph: Record<string, string>) => lines.map((line, i) => paragraphLineStyle(line, i, paragraph).textIndent);
    assert.deepEqual(indents({ 'text-indent': '40px' }), [undefined, 0, '12px']);
    assert.deepEqual(indents({ 'text-indent': '40px each-line' }), [undefined, undefined, '12px']);
  });

  it('counts through blank lines and starts where a line says', () => {
    const decimal = { type: 'decimal' };
    assert.deepEqual(lineMarkers([false, true, false, false], [decimal, decimal, decimal, { ...decimal, start: 7 }])?.map((marker) => marker?.number), [1, undefined, 2, 7]);
    assert.deepEqual(lineMarkers([true], [decimal], undefined, 0), [{ type: 'decimal', number: 1 }]);
    assert.deepEqual(['decimal', 'decimal-paren', 'lower-alpha-parens', 'disc', '"–"'].map((type) => markerText(type, 3)), ['3.', '3)', '(c)', '•', '–']);
  });
});

describe('marks of lines while typing', () => {
  it('pairs the lines up from both ends', () => {
    assert.deepEqual(lineOrigins(['a', 'b', 'c'], ['a', 'x', 'c']), [0, 1, 2]);
    assert.deepEqual(lineOrigins(['a', 'bc', 'd'], ['a', 'b', 'c', 'd']), [0, 1, undefined, 2]);
    assert.deepEqual(lineOrigins(['a', 'b'], ['a', '', 'b']), [0, undefined, 1]);
    assert.deepEqual(lineOrigins(['a', 'b', 'c'], ['ab', 'c']), [0, 2]);
    assert.deepEqual(lineOrigins([], ['a']), [undefined]);
  });

  it('gives a new line the look of the one it was split from', () => {
    const saved = aligned('left', 'center', 'right');
    assert.deepEqual(carryMarks(['a', 'bc', 'd'], ['a', 'b', 'c', 'd'], saved), aligned('left', 'center', 'center', 'right'));
    assert.deepEqual(carryMarks(['a', 'b', 'c'], ['a', 'c'], saved), aligned('left', 'right'));
    assert.deepEqual(carryMarks([], ['a'], []), [{ look: null }]);
  });

  it('starts the count of a split line once', () => {
    const saved: LineMark[] = [{ look: { type: 'decimal', start: 4 } }];
    assert.deepEqual(carryMarks(['ab'], ['a', 'b'], saved), [saved[0], { look: { type: 'decimal' } }]);
    assert.deepEqual(carryMarks(['ab'], ['a', 'b'], [{ look: { start: 4 } }])[1], { look: null });
  });

  it('spreads the room above over every line', () => {
    assert.deepEqual(lineMarks({ lineSpaces: [0, 6] }, 3), [{ look: null, space: 0 }, { look: null, space: 6 }, { look: null, space: 6 }]);
    assert.deepEqual(lineMarks({ lineLooks: [{ line: 2 }] }, 2), [{ look: { line: 2 } }, { look: null }]);
  });
});
