import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { backWhereFindOpened, type FindPlace } from '../src/lib/find-return.ts';

const opened: FindPlace = { mode: 'edit', current: 'one', selection: [[0], [2, 1]] };

describe('closing the find bar', () => {
  it('goes back over the same slide and selection', () => {
    assert.equal(backWhereFindOpened(opened, { ...opened, selection: [[0], [2, 1]] }), true);
  });

  it('stays where a match led', () => {
    assert.equal(backWhereFindOpened(opened, { ...opened, current: 'two' }), false);
    assert.equal(backWhereFindOpened(opened, { ...opened, selection: [[0]] }), false);
    assert.equal(backWhereFindOpened(opened, { ...opened, selection: [[0], [2, 2]] }), false);
  });

  it('never goes back in the grid, or out of another view', () => {
    const grid: FindPlace = { mode: 'grid', current: 'one', selection: [] };
    assert.equal(backWhereFindOpened(grid, grid), false);
    assert.equal(backWhereFindOpened(grid, { ...grid, mode: 'edit' }), false);
  });
});
