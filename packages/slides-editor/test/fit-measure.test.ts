import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isRowItem, measuringStyle } from '../src/lib/fit-measure.ts';

describe("measuring a squeezed text element's free height", () => {
  it('knows an item of a flex row from one of a column, a block or a pinned element', () => {
    assert.equal(isRowItem({ display: 'flex', flexDirection: 'row' }, 'static'), true);
    assert.equal(isRowItem({ display: 'inline-flex', flexDirection: 'row-reverse' }, 'relative'), true);
    assert.equal(isRowItem({ display: 'flex', flexDirection: 'column' }, 'static'), false);
    assert.equal(isRowItem({ display: 'block', flexDirection: 'row' }, 'static'), false);
    assert.equal(isRowItem({ display: 'grid', flexDirection: 'row' }, 'static'), false);
    assert.equal(isRowItem({ display: 'flex', flexDirection: 'row' }, 'absolute'), false);
    assert.equal(isRowItem(undefined, 'static'), false);
  });

  it("keeps a row item's flex, which is its width, and takes it out of the row's stretch", () => {
    const row = measuringStyle(true);
    assert.equal(row.alignSelf, 'flex-start');
    assert.equal(row.height, 'auto');
    for (const name of ['flexGrow', 'flexShrink', 'flexBasis']) assert.equal(name in row, false, name);
  });

  it("frees a column item's share of the height, and leaves its place across the column", () => {
    const column = measuringStyle(false);
    assert.deepEqual([column.flexGrow, column.flexShrink, column.flexBasis, column.height], ['0', '0', 'auto', 'auto']);
    assert.equal('alignSelf' in column, false);
  });
});
