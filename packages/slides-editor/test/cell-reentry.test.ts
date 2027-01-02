import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { TableNode } from '@openartifactsai/slides-core';
import { cellAfterChange, cellWithSameWords, clampCell, reachesStep } from '../src/lib/cell-reentry.ts';

const table = (...rows: string[][]): TableNode => ({
  kind: 'table',
  style: {},
  rows: rows.map((words) => ({ cells: words.map((text) => ({ tag: 'td', style: {}, runs: [{ text }] })) })),
}) as TableNode;

describe('the cell typing goes back to after a row or column command', () => {
  it('follows the text down after a row inserted above, and right after a column inserted left', () => {
    assert.deepEqual(cellAfterChange([1, 1], 'addRow', 1, { rows: 4, columns: 3 }), [2, 1]);
    assert.deepEqual(cellAfterChange([1, 1], 'addColumn', 1, { rows: 3, columns: 4 }), [1, 2]);
  });

  it('stays after a row inserted below or a column inserted right', () => {
    assert.deepEqual(cellAfterChange([1, 1], 'addRow', 2, { rows: 4, columns: 3 }), [1, 1]);
    assert.deepEqual(cellAfterChange([1, 1], 'addColumn', 2, { rows: 3, columns: 4 }), [1, 1]);
    assert.deepEqual(cellAfterChange([1, 1], 'addRow', undefined, { rows: 4, columns: 3 }), [1, 1]);
  });

  it('moves up or left when an earlier row or column goes, and keeps inside the table when its own goes', () => {
    assert.deepEqual(cellAfterChange([2, 2], 'removeRow', 0, { rows: 2, columns: 3 }), [1, 2]);
    assert.deepEqual(cellAfterChange([2, 2], 'removeColumn', 1, { rows: 3, columns: 2 }), [2, 1]);
    assert.deepEqual(cellAfterChange([2, 2], 'removeRow', 2, { rows: 2, columns: 3 }), [1, 2]);
    assert.deepEqual(cellAfterChange([1, 0], 'removeRow', 1, { rows: 3, columns: 3 }), [1, 0]);
    assert.deepEqual(cellAfterChange([2, 2], 'removeColumn', undefined, { rows: 3, columns: 2 }), [2, 1]);
  });

  it('clamps to the table', () => {
    assert.deepEqual(clampCell([5, -1], { rows: 3, columns: 2 }), [2, 0]);
  });
});

describe('the cell with the same words after a table changed', () => {
  const abc = table(['a', '1'], ['b', '2'], ['c', '3']);

  it('follows a row or column that says something no other does', () => {
    assert.deepEqual(cellWithSameWords(abc, table(['x', '0'], ['a', '1'], ['b', '2'], ['c', '3']), [2, 0]), [3, 0]);
    assert.deepEqual(cellWithSameWords(abc, table(['b', '2'], ['c', '3']), [2, 1]), [1, 1]);
    assert.deepEqual(cellWithSameWords(abc, table(['1', 'a'], ['2', 'b'], ['3', 'c']), [1, 0]), [1, 1]);
  });

  it('counts how far the rest moved among rows that say the same', () => {
    const empty = table(['h'], [''], [''], ['z']);
    assert.deepEqual(cellWithSameWords(empty, table([''], ['h'], [''], [''], ['z']), [2, 0]), [3, 0]);
    assert.deepEqual(cellWithSameWords(empty, table(['h'], [''], [''], [''], ['z']), [2, 0]), [2, 0]);
  });

  it('stays inside the table when its row went away, and in place when it was rewritten', () => {
    assert.deepEqual(cellWithSameWords(abc, table(['a', '1'], ['b', '2']), [2, 1]), [1, 1]);
    assert.deepEqual(cellWithSameWords(abc, table(['a', '1'], ['b', '9'], ['c', '3']), [1, 1]), [1, 1]);
  });
});

describe('how far undo reaches from a cell', () => {
  it('stops at the steps made before the table was picked', () => {
    assert.equal(reachesStep(999, 1000, false), false);
    assert.equal(reachesStep(1000, 1000, false), true);
    assert.equal(reachesStep(1500, 1000, false), true);
  });

  it('takes a table back out when nothing was typed in its first cell since it was added', () => {
    assert.equal(reachesStep(999, 1000, true), true);
  });
});
