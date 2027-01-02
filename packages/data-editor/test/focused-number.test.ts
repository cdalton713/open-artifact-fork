import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { columnLabel, getFocusedNumber, keepFirstValue, type ShownDatasetResult } from '../src/sources/result.ts';
import { countWrittenDigits, parseDisplayedNumbers } from '../src/page/numbers.ts';

const cell = (field: string, value: number): ShownDatasetResult =>
  ({ table: { columns: [field], rows: [{ [field]: value }] } }) as ShownDatasetResult;

const read = (shown: string, value: number, scaled: boolean): string | undefined =>
  getFocusedNumber(cell('v', value), { row: 0, field: 'v', shown, scaled })?.value;

describe('a column name over a focused number', () => {
  it('keeps names already written as words, or with no letters', () => {
    for (const name of ['Revenue (USD)', 'Net sales', 'Margin(EUR)', '2024', '%', '\u6536\u5165 (CNY)']) assert.equal(columnLabel(name), name);
  });

  it('rewrites identifiers and all-lowercase names', () => {
    assert.equal(columnLabel('salesByRegion'), 'Sales by region');
    assert.equal(columnLabel('gross_margin'), 'Gross margin');
    assert.equal(columnLabel('net sales'), 'Net sales');
    assert.equal(columnLabel('cost (eur)'), 'Cost (eur)');
  });

  it('names the number with the column as written', () => {
    const shown = getFocusedNumber(cell('Units Sold', 7), { row: 0, field: 'Units Sold', shown: '7', where: ['North'] });
    assert.equal(shown?.name, 'Units Sold, North');
  });
});

describe('which reading of a shown text is the value', () => {
  it('counts the digits down to the last written place', () => {
    const digits = (text: string): number => countWrittenDigits(parseDisplayedNumbers(text)[0]!);
    assert.equal(digits('1,500'), 4);
    assert.equal(digits('1.2k'), 2);
    assert.equal(digits('0.050'), 2);
    assert.equal(digits('0'), 0);
  });

  it('takes the reading with the most written digits on a scaled mark', () => {
    assert.equal(read('50 0.5', 0.5, true), '50');
    assert.equal(read('0.5 50', 0.5, true), '50');
  });

  it('then the unscaled one, then the one without a sign', () => {
    assert.equal(read('50 0.50', 0.5, true), '0.50');
    assert.equal(read('+7 7', 7, true), '7');
    assert.equal(read('7 +7', 7, true), '7');
  });

  it('takes the finer step alone on an unscaled mark', () => {
    assert.equal(read('50 0.5', 0.5, false), '0.5');
    assert.equal(read('+7 7', 7, false), '+7');
  });
});

describe('a picked number while its data loads again', () => {
  it('stays at the exact value it was first shown with, on one line', () => {
    const now = { name: 'Units', value: '1.3K', exact: '1,310' };
    assert.deepEqual(keepFirstValue(now, '1,284'), { name: 'Units', value: '1,284', exact: null });
    assert.equal(keepFirstValue(now, '1,310'), now);
  });

  it('follows the data when it was first shown without a finer value, or had none yet', () => {
    const now = { name: 'Units', value: '7', exact: null };
    for (const first of [null, undefined]) assert.equal(keepFirstValue(now, first), now);
    assert.equal(keepFirstValue(null, '7'), null);
  });
});
