import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compileSlide, insertTableRow, removeTableRow, serializeNode, setCellRuns, setHeaderRow, newTable, type TableNode } from '@openartifactsai/slides-core';
import {
  cellAfterLineChange, cellBox, copyLines, edgeCells, lineAt, lineMoves, lineRuns, lineWords, nearestEdge, pickLine, picksPart, spreadEdges, tableStamp,
} from '../src/lib/table-lines.ts';
import { copyText } from '../src/lib/table-paste.ts';

describe('table line handles', () => {
  it('picks a range with Shift and toggles a line with Cmd', () => {
    let pick = pickLine(null, 'row', 1, false);
    assert.deepEqual(pick.lines, [1]);
    pick = pickLine(pick, 'row', 3, true);
    assert.deepEqual(pick.lines, [1, 2, 3]);
    pick = pickLine(pick, 'row', 2, false);
    assert.deepEqual(pick.lines, [1, 3]);
    assert.deepEqual(pickLine(pick, 'column', 0, false).lines, [0]);
    assert.deepEqual(pickLine(null, 'column', 2, false, 0).lines, [0, 2]);
  });

  it('finds the line and the edge under a point', () => {
    const edges = [0, 40, 80, 120];
    assert.equal(lineAt(edges, -10), 0);
    assert.equal(lineAt(edges, 45), 1);
    assert.equal(lineAt(edges, 500), 2);
    assert.equal(nearestEdge(edges, 70), 2);
    assert.deepEqual(lineRuns([4, 1, 2]), [[1, 2], [4, 4]]);
  });

  it('says what happened in the counts it happened to', () => {
    assert.equal(lineWords.chosen(true, 1), '1 row selected');
    assert.equal(lineWords.removed(false, 3), '3 columns deleted');
    assert.equal(lineWords.remove(true, 2), 'Delete 2 rows');
    assert.equal(lineWords.movedSeveral(true, 2), '2 rows moved');
    assert.equal(lineWords.tip(true, false), 'Click for row options');
    assert.equal(lineWords.added(true), 'Row added');
    assert.equal(lineWords.removedOne(false), 'Column deleted');
    assert.equal(lineWords.added(false), 'Column added');
  });
});

function table(words: string[][]): TableNode {
  let made = setHeaderRow(newTable({ x: 0, y: 0, w: 600, h: 200 }, words.length, words[0]!.length, ''), false);
  for (const [r, row] of words.entries()) for (const [c, text] of row.entries()) made = setCellRuns(made, r, c, text ? [{ text }] : []);
  return made;
}

/** Four rows of two columns, the first cell of the second row reaching over the third. */
function merged(): TableNode {
  const made = table([['a', '1'], ['m', '2'], ['', '3'], ['z', '4']]);
  const rows = made.rows.map((row, r) => {
    if (r === 1) return { ...row, cells: [{ ...row.cells[0]!, rowspan: 2 }, row.cells[1]!] };
    return r === 2 ? { ...row, cells: [row.cells[1]!] } : row;
  });
  return { ...made, rows };
}

describe('acting on picked lines', () => {
  it('copies some rows or columns, and leaves all or none to the table', () => {
    const made = table([['a', 'b'], ['c', 'd'], ['e', 'f']]);
    const rows = copyLines(made, 'row', [0, 2], false);
    assert.equal(rows?.text, 'a\tb\ne\tf');
    assert.equal(rows?.table.rows.length, 2);
    assert.match(rows?.markup ?? '', /<table/);
    assert.equal(copyLines(made, 'column', [1], false)?.text, 'b\nd\nf');
    assert.equal(copyLines(made, 'row', [0, 1, 2], false), null);
    assert.equal(copyLines(made, 'row', [], false), null);
    assert.equal(picksPart(made, 'column', [0, 1]), false);
    assert.equal(picksPart(made, 'column', [0]), true);
  });

  it('copies columns that read back as a table of their own, at the size they had', () => {
    const part = copyLines(table([['a', 'b', 'c'], ['d', 'e', 'f']]), 'column', [0, 2], false);
    const [read] = compileSlide(`<section id="s">${serializeNode(part!.table)}</section>`, { lints: false }).slide.children;
    assert.ok(read?.kind === 'table');
    assert.deepEqual(read.rows.map((row) => row.cells.map((cell) => cell.runs.map((run) => run.text).join(''))), [['a', 'c'], ['d', 'f']]);
    assert.equal(copyText(read), 'a\tc\nd\tf');
    assert.equal(read.style.width, part!.table.style.width);
  });

  it('offers no drop that pulls a merged cell apart', () => {
    assert.deepEqual(lineMoves(merged(), 'row', [1, 2], 0), [[1, 0], [2, 1]]);
    assert.deepEqual(lineMoves(merged(), 'row', [1], 0), []);
    assert.deepEqual(lineMoves(merged(), 'row', [0], 2), []);
    assert.deepEqual(lineMoves(merged(), 'row', [1, 2], 1), []);
  });

  it('knows the table its lines were picked in', () => {
    const made = merged();
    assert.equal(tableStamp('intro', [2], made), 'intro:2:4x2');
    assert.notEqual(tableStamp('intro', [2], removeTableRow(made, 0)), tableStamp('intro', [2], made));
  });
});

describe('a table with merged cells on the stage', () => {
  it('names a cell by the row and column it is drawn at', () => {
    assert.deepEqual(cellBox(merged(), [1, 0]), { row: 1, col: 0, rowspan: 2, colspan: 1 });
    assert.equal(cellBox(merged(), [2, 0]).col, 1);
  });

  it('goes on typing in the same words after a row is added or removed', () => {
    const before = merged();
    assert.deepEqual(cellAfterLineChange(before, insertTableRow(before, 0), [2, 0], 'addRow', 0), [3, 0]);
    assert.deepEqual(cellAfterLineChange(before, insertTableRow(before, 4), [2, 0], 'addRow', undefined), [2, 0]);
    assert.deepEqual(cellAfterLineChange(before, removeTableRow(before, 0), [2, 0], 'removeRow', 0), [1, 0]);
  });

  it('measures each edge by a cell that ends or begins there', () => {
    assert.deepEqual(edgeCells(merged(), 'row'), [
      { cell: [0, 0], side: 'start' },
      { cell: [1, 0], side: 'start' },
      { cell: [2, 0], side: 'start' },
      { cell: [3, 0], side: 'start' },
      { cell: [3, 0], side: 'end' },
    ]);
    const wide = table([['a', 'b']]);
    const whole = { ...wide, rows: [{ ...wide.rows[0]!, cells: [{ ...wide.rows[0]!.cells[0]!, colspan: 2 }] }] };
    assert.deepEqual(edgeCells(whole, 'column'), [{ cell: [0, 0], side: 'start' }, undefined, { cell: [0, 0], side: 'end' }]);
  });

  it('spaces the edges no cell shows evenly between their neighbours', () => {
    assert.deepEqual(spreadEdges([0, undefined, undefined, 90, 100]), [0, 30, 60, 90, 100]);
    assert.deepEqual(spreadEdges([10, 20]), [10, 20]);
    assert.equal(spreadEdges([undefined, 20]), null);
    assert.equal(spreadEdges([0, undefined]), null);
  });
});
