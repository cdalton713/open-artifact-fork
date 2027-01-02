import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  columnShares, columnWidth, gatherMoves, hasFixedGrid, indexAfterMove, insertTableColumn, insertTableRow, moveTableLine, newTable, removeTableLines, reorderTableLines, repeatTableLines,
  resizeTable, setHeaderRow, setCellRuns, squeezedColumns, tableLineCount, tableLineMove, takeTableLines, withColumnShare, type TableCell, type TableNode,
} from '../src/index.ts';

function texts(table: TableNode): string[][] {
  return table.rows.map((row) => row.cells.map((cell) => cell.runs.map((run) => run.text).join('')));
}

function grid(rows: number, cols: number): TableNode {
  let table = setHeaderRow(newTable({ x: 0, y: 0, w: 400, h: 200 }, rows, cols, ''), false);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) table = setCellRuns(table, r, c, [{ text: `${r}${c}` }]);
  return table;
}

describe('moving and removing table lines', () => {
  it('moves a row or a column one step, not past an edge or into the header row', () => {
    const table = grid(3, 3);
    assert.deepEqual(tableLineMove(table, [1, 0], 'up'), { axis: 'row', from: 1, to: 0 });
    assert.equal(tableLineMove(table, [2, 0], 'down'), undefined);
    assert.equal(tableLineMove(table, [0, 0], 'left'), undefined);
    const headed = setHeaderRow(table, true);
    assert.equal(tableLineMove(headed, [1, 0], 'up'), undefined);
    assert.equal(tableLineMove(headed, [0, 0], 'down'), undefined);
    assert.deepEqual(texts(moveTableLine(table, { axis: 'column', from: 0, to: 2 }))[0], ['01', '02', '00']);
  });

  it('gathers several lines at an edge', () => {
    assert.deepEqual(gatherMoves([0, 3], 2), [[0, 1], [3, 2]]);
    assert.deepEqual(gatherMoves([1, 2], 1), []);
    let table = grid(5, 1);
    const moves = gatherMoves([0, 4], 2);
    for (const [from, to] of moves) table = moveTableLine(table, { axis: 'row', from, to });
    assert.deepEqual(texts(table).map((row) => row[0]), ['10', '00', '40', '20', '30']);
    assert.equal(indexAfterMove(3, { axis: 'row', from: 0, to: 3 }), 2);
  });

  it('removes several lines and keeps at least one', () => {
    const table = grid(3, 3);
    assert.deepEqual(texts(removeTableLines(table, 'row', [0, 2])), [['10', '11', '12']]);
    assert.deepEqual(texts(removeTableLines(table, 'column', [1]))[0], ['00', '02']);
    assert.equal(removeTableLines(table, 'row', [0, 1, 2]), table);
  });
});

/** A table of the words given; `null` where a merged cell reaches, which `spans` ("row.column") names. */
function written(words: (string | null)[][], spans: Record<string, Pick<TableCell, 'rowspan' | 'colspan'>> = {}, header = false): TableNode {
  return {
    kind: 'table',
    style: { left: '0px', top: '0px', width: '400px', height: '200px' },
    rows: words.map((row, r) => ({
      style: {},
      cells: row.flatMap((text, c) => (text === null ? [] : [{ tag: header && r === 0 ? 'th' : 'td', runs: text ? [{ text }] : [], style: {}, ...spans[`${r}.${c}`] } satisfies TableCell])),
    })),
  };
}

const spansOf = (table: TableNode): string[] =>
  table.rows.flatMap((row, r) => row.cells.flatMap((cell, c) => ((cell.rowspan ?? 1) > 1 || (cell.colspan ?? 1) > 1 ? [`${r}.${c}:${cell.rowspan ?? 1}x${cell.colspan ?? 1}`] : [])));

const total = (widths: readonly string[] | undefined): number => Math.round((widths ?? []).reduce((sum, width) => sum + parseFloat(width) * 100, 0)) / 100;

describe('taking table lines', () => {
  it('takes rows as a table of their own, the header only with its row', () => {
    const table = { ...setHeaderRow(grid(3, 2), true), id: 'plan' };
    const body = takeTableLines(table, 'row', [2, 1])!;
    assert.deepEqual(texts(body), [['10', '11'], ['20', '21']]);
    assert.equal(body.id, undefined);
    assert.ok(body.rows.every((row) => row.cells.every((cell) => cell.tag === 'td')));
    const headed = takeTableLines(table, 'row', [0, 2])!;
    assert.deepEqual(headed.rows.map((row) => row.cells[0]!.tag), ['th', 'td']);
    assert.equal(takeTableLines(table, 'row', []), null);
  });

  it('takes columns with their header, their widths and their part of the table\u2019s width', () => {
    const table = { ...setHeaderRow(grid(2, 3), true), colWidths: ['50%', '30%', '20%'] };
    const part = takeTableLines(table, 'column', [0, 2])!;
    assert.deepEqual(texts(part), [['00', '02'], ['10', '12']]);
    assert.equal(part.rows[0]!.cells[1]!.tag, 'th');
    assert.equal(part.style.width, '280px');
    assert.equal(total(part.colWidths), 100);
    assert.deepEqual(part.colWidths, ['71.43%', '28.57%']);
  });

  it('cuts a merged cell down to the rows taken and leaves its words in them', () => {
    const table = written([['a', '1'], ['m', '2'], [null, '3'], [null, '4']], { '1.0': { rowspan: 3 } });
    const top = takeTableLines(table, 'row', [0, 1, 2])!;
    assert.deepEqual(texts(top), [['a', '1'], ['m', '2'], ['3']]);
    assert.deepEqual(spansOf(top), ['1.0:2x1']);
    assert.deepEqual(spansOf(takeTableLines(table, 'row', [1])!), []);
  });
});

describe('repeating table lines', () => {
  it('puts the copies together after the last line picked', () => {
    const { table, lines } = repeatTableLines(grid(4, 1), 'row', [2, 0]);
    assert.deepEqual(texts(table).map((row) => row[0]), ['00', '10', '20', '00', '20', '30']);
    assert.deepEqual(lines, [3, 4]);
  });

  it('copies a header row as a body row and columns with their widths', () => {
    const rows = repeatTableLines(setHeaderRow(grid(2, 2), true), 'row', [0]).table;
    assert.deepEqual(rows.rows.map((row) => row.cells[0]!.tag), ['th', 'td', 'td']);
    const columns = repeatTableLines({ ...grid(1, 2), colWidths: ['60%', '40%'] }, 'column', [1]);
    assert.deepEqual(texts(columns.table), [['00', '01', '01']]);
    assert.deepEqual(columns.lines, [2]);
    assert.equal(total(columns.table.colWidths), 100);
  });
});

describe('moving lines of a table with merged cells', () => {
  const table = written([['a', '1'], ['m', '2'], [null, '3'], ['z', '4']], { '1.0': { rowspan: 2 } });

  it('moves a merged cell whole', () => {
    const moved = reorderTableLines(table, 'row', [[1, 0], [2, 1]]);
    assert.deepEqual(texts(moved), [['m', '2'], ['3'], ['a', '1'], ['z', '4']]);
    assert.deepEqual(spansOf(moved), ['0.0:2x1']);
  });

  it('leaves the table as it is when the move would pull one apart', () => {
    assert.equal(reorderTableLines(table, 'row', [[2, 0], [3, 1]]), table);
    assert.equal(reorderTableLines(table, 'row', [[0, 1]]), table);
    assert.equal(reorderTableLines(table, 'row', []), table);
  });

  it('counts columns on the grid and moves their widths', () => {
    const wide = { ...written([['a', 'm', null], ['1', '2', '3']], { '0.1': { colspan: 2 } }), colWidths: ['20%', '30%', '50%'] };
    assert.equal(tableLineCount(wide, 'column'), 3);
    const moved = reorderTableLines(wide, 'column', [[1, 0], [2, 1]]);
    assert.deepEqual(texts(moved), [['m', 'a'], ['2', '3', '1']]);
    assert.deepEqual(moved.colWidths, ['30%', '50%', '20%']);
    assert.equal(reorderTableLines(wide, 'column', [[2, 0]]), wide);
  });

  it('offers the step over a merged cell from the line beside it', () => {
    assert.deepEqual(tableLineMove(table, [1, 0], 'up'), { axis: 'row', from: 0, to: 2 });
    assert.deepEqual(texts(moveTableLine(table, { axis: 'row', from: 0, to: 2 })), [['m', '2'], ['3'], ['a', '1'], ['z', '4']]);
  });

  it('shortens a merged cell by the rows removed from it', () => {
    assert.deepEqual(texts(removeTableLines(table, 'row', [1])), [['a', '1'], ['m', '3'], ['z', '4']]);
    assert.deepEqual(spansOf(removeTableLines(table, 'row', [2])), []);
    assert.deepEqual(spansOf(resizeTable(table, 2, 2)), []);
  });
});

describe('column widths', () => {
  it('shares out exactly 100%, what rounding leaves over going to the first', () => {
    assert.deepEqual(columnShares([1, 1, 1]), ['33.34%', '33.33%', '33.33%']);
    for (let n = 1; n <= 20; n++) assert.equal(total(columnShares(Array.from({ length: n }, (_, i) => i + 1))), 100);
  });

  it('gives an added column the average width, and a row none', () => {
    const table = { ...grid(2, 2), colWidths: ['60%', '40%'] };
    const wider = insertTableColumn(table, 1);
    assert.equal(wider.colWidths?.length, 3);
    assert.equal(total(wider.colWidths), 100);
    assert.deepEqual(insertTableRow(table, 1).colWidths, table.colWidths);
  });

  it('reads and sets a column\u2019s width where the table has it', () => {
    const table = { ...grid(1, 3), colWidths: columnShares([1, 1, 1]) };
    assert.equal(columnWidth(table, 1), '33.33%');
    assert.deepEqual(withColumnShare(table, 1, 50)?.colWidths, ['33.34%', '50%', '33.33%']);
    assert.deepEqual(withColumnShare(withColumnShare(table, 1, 50)!, 1, null)?.colWidths, table.colWidths);
    assert.deepEqual(withColumnShare({ ...table, colWidths: ['100px', '200px', '100px'] }, 0, 40)?.colWidths, ['40%', '50%', '25%']);
    assert.equal(withColumnShare(grid(1, 3), 0, 40), null);
    assert.equal(columnWidth(grid(1, 3), 0), undefined);
  });

  it('become shares of the box when px widths ask for more than it has', () => {
    const table = { ...grid(1, 2), colWidths: ['900px', '900px'] };
    assert.deepEqual(squeezedColumns(table, 1000), ['50%', '50%']);
    assert.equal(squeezedColumns(table, 1800), null);
    assert.equal(squeezedColumns(table, 1799), null);
    assert.deepEqual(squeezedColumns({ ...table, colWidths: ['1200px', '400px'] }, 800), ['75%', '25%']);
    assert.equal(squeezedColumns({ ...table, colWidths: ['60%', '60%'] }, 1000), null);
    assert.equal(squeezedColumns({ ...table, colWidths: ['900px'] }, 100), null);
    assert.equal(squeezedColumns(table, 0), null);
  });

  it('are squeezed alike when the first row has them', () => {
    const table = grid(2, 2);
    const wide = (...widths: (string | undefined)[]): TableNode => ({
      ...table,
      rows: table.rows.map((row, r) => (r ? row : { ...row, cells: row.cells.map((cell, c) => ({ ...cell, style: widths[c] ? { width: widths[c] } : {} })) })),
    });
    assert.deepEqual(squeezedColumns(wide('900px', '900px'), 1000), ['50%', '50%']);
    assert.equal(squeezedColumns(wide('900px', '900px'), 1800), null);
    assert.equal(squeezedColumns(wide('900px', undefined), 800), null);
    assert.deepEqual(squeezedColumns({ ...wide('900px', '900px'), colWidths: ['600px', '200px'] }, 400), ['75%', '25%']);
    assert.equal(squeezedColumns(table, 100), null);
  });

  it('make a fixed grid with a height on every row', () => {
    const table = { ...grid(2, 2), colWidths: ['50%', '50%'] };
    const tall = { ...table, rows: table.rows.map((row) => ({ ...row, height: 80 })) };
    assert.equal(hasFixedGrid(tall), true);
    assert.equal(hasFixedGrid(table), false);
    assert.equal(hasFixedGrid({ ...tall, colWidths: undefined }), false);
    assert.equal(hasFixedGrid({ ...tall, rows: [tall.rows[0]!, table.rows[1]!] }), false);
  });
});
