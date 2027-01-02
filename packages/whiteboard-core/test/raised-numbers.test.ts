/** Tests of raised numbers and Apple's edge marker in pasted HTML. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pastedCellRows, pastedGrid } from '../src/pasted-grid.ts';
import { linesOfPastedHtml } from '../src/pasted-lines.ts';
import { prefersRaised, raisedDigits } from '../src/superscripts.ts';

const table = (rows: string[][]): string => `<table><tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table>`;

describe('raised numbers', () => {
  it('raises digits and signs only', () => {
    assert.equal(raisedDigits('x-12+3, a'), 'x⁻¹²⁺³, a');
    assert.ok(prefersRaised('m²', 'm2'));
    assert.ok(!prefersRaised('m2', 'm2'));
    assert.ok(!prefersRaised('n²', 'm2'));
  });

  it('keeps a unit’s raised number in a pasted table', () => {
    const grid = pastedGrid('Area\tSize\nRoom\t12 m2', table([['Area', 'Size'], ['Room', '12 m<sup>2</sup>']]), false);
    assert.deepEqual(grid?.rows, [['Area', 'Size'], ['Room', '12 m²']]);
  });

  it('raises a span set to vertical-align: super after a word', () => {
    const grid = pastedGrid('A\tB\nE=mc2\tx', table([['A', 'B'], ['E=mc<span style="vertical-align: super">2</span>', 'x']]), false);
    assert.equal(grid?.rows[1]?.[0], 'E=mc²');
  });

  it('leaves a raised word, and a number with no word before it, as it is', () => {
    const words = pastedGrid('A\tB\n1st\tx', table([['A', 'B'], ['1<sup>st</sup>', 'x']]), false);
    assert.equal(words?.rows[1]?.[0], '1st');
    const alone = pastedGrid('A\tB\n2\tx', table([['A', 'B'], ['<sup>2</sup>', 'x']]), false);
    assert.equal(alone?.rows[1]?.[0], '2');
  });

  it('raises footnote numbers in pasted formatted text', () => {
    const lines = linesOfPastedHtml('<p>As shown<sup>1,2</sup> before.</p>', 'As shown1,2 before.', true);
    assert.equal(lines?.[0]?.text, 'As shown¹,² before.');
  });
});

describe('a grid pasted into a table cell', () => {
  const marker = '<br class="Apple-interchange-newline">';

  it('spreads tab-separated text of two rows or more, not one row or a copied list', () => {
    assert.deepEqual(pastedCellRows('a\tb\nc\td', '', false), [['a', 'b'], ['c', 'd']]);
    assert.equal(pastedCellRows('a\tb', '', false), undefined);
    assert.equal(pastedCellRows('\u2022\tOne\n\u2022\tTwo', '', false), undefined);
  });

  it('takes one row of an HTML table, and keeps the numbers an HTML table raised', () => {
    assert.deepEqual(pastedCellRows('Area\t12', table([['Area', '12']]), false), [['Area', '12']]);
    assert.deepEqual(pastedCellRows('Room\tArea\nHall\t12 m2', table([['Room', 'Area'], ['Hall', '12 m<sup>2</sup>']]), false), [['Room', 'Area'], ['Hall', '12 m²']]);
  });

  it('takes a table of one column', () => {
    assert.deepEqual(pastedCellRows('One\nTwo', table([['One'], ['Two']]), false), [['One'], ['Two']]);
  });

  it('takes the formula guards off a grid this app copied', () => {
    assert.deepEqual(pastedCellRows("'=1\tb\nc\td", '<table data-open-artifacts-x></table>', true), [['=1', 'b'], ['c', 'd']]);
  });

  it('drops the empty cells a copy from Apple’s apps has at the ends of a column', () => {
    assert.deepEqual(pastedCellRows('\nOne\nTwo\n', `${marker}${table([[''], ['One'], ['Two'], ['']])}`, false), [['One'], ['Two']]);
  });

  it('keeps the empty first cell when Apple’s marker comes only after the table', () => {
    assert.deepEqual(pastedCellRows('\nOne\nTwo\n', `${table([[''], ['One'], ['Two'], ['']])}${marker}`, false), [[''], ['One'], ['Two']]);
  });

  it('is no grid when one cell is left', () => {
    assert.equal(pastedCellRows('\nOne\n', `${marker}${table([[''], ['One'], ['']])}`, false), undefined);
  });

  it('leaves a table this app copied as it is', () => {
    const own = `${marker}<table border="1" cellpadding="4"><tbody><tr><td></td></tr><tr><td>One</td></tr><tr><td>Two</td></tr></tbody></table>`;
    assert.deepEqual(pastedCellRows('\nOne\nTwo', own, false), [[''], ['One'], ['Two']]);
  });
});
