import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readNumberSeries } from '../src/number-series.ts';
import { tableCellNumber } from '../src/table-tints.ts';

const series = (...cells: string[]) => readNumberSeries(cells, text => tableCellNumber(text)?.value);

describe('decimal marks in a group of measurements', () => {
  it('accepts alternate thousands groups, thin spaces and apostrophes', () => {
    assert.deepEqual(series('19,45,403', '4\u2009000', "6'456", '17\u2019919', '83\u202f812', '14\u00a0054'), [1945403, 4000, 6456, 17919, 83812, 14054]);
    assert.deepEqual(series('8.400', '2,75', '1 030,6'), [8400, 2.75, 1030.6]);
  });

  it('infers ambiguous readings from currency, scale and explicit decimal marks', () => {
    assert.deepEqual(series('8.500', '7.500'), [8.5, 7.5]);
    assert.deepEqual(series('8.300', '7800'), [8300, 7800]);
    assert.deepEqual(series('8.300%', '7800%'), [8.3, 7800]);
    assert.deepEqual(series('\u20ac8.300', '\u20ac7.800'), [8300, 7800]);
    assert.deepEqual(series('4,501', '7,25'), [4501, undefined]);
    assert.deepEqual(series('4,501', '0,25'), [4.501, 0.25]);
    assert.deepEqual(series('5,2', '1.7', '--'), [undefined, 1.7, undefined]);
  });

  it('leaves words around quantities for the caller to interpret', () => {
    const amounts = readNumberSeries(['about 3 500,9k', 'was 1,9m', '-'], text => {
      const amount = text.match(/\d+(?:\.\d+)?/);
      return amount ? Number(amount[0]) : undefined;
    });
    assert.deepEqual(amounts, [3500.9, 1.9, undefined]);
  });
});
