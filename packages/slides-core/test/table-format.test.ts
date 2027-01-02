import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  alignTableColumns, changeTableCell, clearTableFormat, compileSlide, fillTableCells, formatTableCells, isListedCell, serializeSlide, stepTableCell, strikeTableWords,
  cellStyle, tableCellStyles, tableIsStruck, tableMarkActive, toggleTableMark, toggleTableScript, unlistedCell, withoutNearestPicture, type CellPicture, type TableCell, type TableNode, type TableScope,
} from '../src/index.ts';

const slide = compileSlide(
  '<section id="qa"><table><tr><th>Kind</th><th>N</th></tr><tr><td><b>A</b></td><td>B</td></tr><tr><td>C</td><td>D</td></tr></table></section>',
  { id: 'qa' },
).slide;
const table = slide.children[0] as TableNode;
const column: TableScope = { axis: 'col', lines: [1] };
const cell: TableScope = { cell: [1, 0] };

describe('table formatting', () => {
  it('shares one padding and the column alignments without expanding the saved markup', () => {
    const slide = compileSlide('<section id="a"><table><tr style="font-weight:400"><th style="padding:12px 16px">Item</th><th>Size</th></tr>' +
      '<tr><td>A</td><td style="text-align:right">12</td></tr></table></section>', { id: 'a' }).slide;
    const grid = slide.children[0] as TableNode;
    const resolve = tableCellStyles(grid);
    assert.equal(resolve(0, 1)['text-align'], 'right');
    assert.equal(cellStyle(grid, 0, 1)['font-weight'], '400');
    assert.equal(resolve(1, 0).padding, '12px 16px');
    assert.equal(resolve(0, 0)['text-align'], undefined);
    assert.equal(serializeSlide(slide).match(/text-align:/g)?.length, 1);
    assert.equal(serializeSlide(slide).match(/padding:/g)?.length, 1);
  });

  it('respects a row, a set of columns or one cell, and clears competing inline styles', () => {
    const first = toggleTableMark(table, cell, 'b');
    assert.equal(tableMarkActive(first, cell, 'b'), false);
    assert.equal(tableMarkActive(table, cell, 'b'), true);
    const second = toggleTableMark(first, column, 'i');
    assert.equal(tableMarkActive(second, column, 'i'), true);
    assert.equal(second.rows[1]!.cells[0], first.rows[1]!.cells[0]);
    const colored = formatTableCells(second, { axis: 'row', lines: [0, 2] }, { color: '#00cc33' });
    const underlined = toggleTableMark(colored, cell, 'u');
    assert.equal(tableMarkActive(underlined, cell, 'u'), true);
    assert.equal(underlined.rows[1]!.cells[0]!.style.color, undefined);
    assert.equal(underlined.rows[2]!.cells[0]!.style.color, '#00cc33');
    const source = serializeSlide({ ...slide, children: [underlined] });
    assert.deepEqual(compileSlide(source, { id: 'qa' }).slide.children[0], underlined);
  });

  it('changes the selected column without losing the header band and keeps words legible', () => {
    const blue = fillTableCells(table, column, '#001133');
    assert.equal(blue.rows[0], table.rows[0]);
    assert.equal(blue.rows[1]!.cells[0], table.rows[1]!.cells[0]);
    assert.deepEqual(blue.rows[1]!.cells[1]!.style, { background: '#001133', color: '#ffffff' });
    const orange = fillTableCells(blue, { axis: 'row', lines: [1] }, '#ffee22');
    assert.equal(orange.rows[1]!.style.background, '#ffee22');
    assert.equal(orange.rows[1]!.cells[1]!.style.background, undefined);
    assert.equal(orange.rows[1]!.cells[1]!.style.color, '#000000');
    const aligned = alignTableColumns(orange, cell, 'right');
    assert.deepEqual(aligned.rows.map(row => row.cells.map(c => c.style['text-align'])), Array(3).fill(['right', undefined]));
  });

  it('tabs through rows, steps vertically with Enter and never lands outside the table', () => {
    assert.deepEqual(stepTableCell(table, [0, 1], 'Tab', false), [1, 0]);
    assert.deepEqual(stepTableCell(table, [1, 0], 'Tab', true), [0, 1]);
    assert.deepEqual(stepTableCell(table, [1, 1], 'Enter', false), [2, 1]);
    assert.deepEqual(stepTableCell(table, [1, 1], 'Enter', true), [0, 1]);
    assert.equal(stepTableCell(table, [0, 0], 'Tab', true), null);
    assert.equal(stepTableCell(table, [2, 0], 'Enter', false), null);
  });

  it('clears the format of whole cells, but not where their words link to', () => {
    const linked: TableNode = {
      ...table,
      rows: table.rows.map((row, r) => (r !== 1 ? row : {
        ...row,
        cells: row.cells.map((one) => ({
          ...one,
          style: { 'font-weight': '700', 'font-style': 'italic', background: '#eeeeee' },
          runs: [{ text: 'see ', marks: { b: true as const } }, { text: 'this', marks: { href: 'https://example.com/', i: true as const, look: { background: '#ffec99' } } }],
        })),
      })),
    };
    const plain = clearTableFormat(linked, cell);
    assert.deepEqual(plain.rows[1]!.cells[0]!.style, { background: '#eeeeee' });
    assert.deepEqual(plain.rows[1]!.cells[0]!.runs, [{ text: 'see ' }, { text: 'this', marks: { href: 'https://example.com/' } }]);
    assert.equal(plain.rows[1]!.cells[1], linked.rows[1]!.cells[1]);
  });
});

describe('raised and lowered words of table cells', () => {
  const marks = (node: TableNode, r: number, c: number) => node.rows[r]!.cells[c]!.runs[0]!.marks;

  it('go back to the line only when all the picked ones are off it', () => {
    const raised = toggleTableScript(table, cell, 'sup');
    assert.deepEqual(marks(raised, 1, 0), { b: true, sup: true });
    assert.equal(marks(raised, 1, 1), undefined);
    const row = toggleTableScript(raised, { axis: 'row', lines: [1] }, 'sup');
    assert.deepEqual([marks(row, 1, 0), marks(row, 1, 1)], [{ b: true, sup: true }, { sup: true }]);
    const plain = toggleTableScript(row, { axis: 'row', lines: [1] }, 'sup');
    assert.deepEqual([marks(plain, 1, 0), marks(plain, 1, 1)], [{ b: true }, undefined]);
    assert.deepEqual(marks(toggleTableScript(row, cell, 'sub'), 1, 0), { b: true, sub: true });
  });
});

describe('struck words of table cells', () => {
  const row: TableScope = { axis: 'row', lines: [1] };
  const struck = (node: TableNode): string[] => node.rows.flatMap((line) => line.cells.flatMap(({ runs }) => runs.filter((run) => run.marks?.look?.['text-decoration-line']).map((run) => run.text)));

  it('are those of the picked cells, and keep their other marks', () => {
    const one = strikeTableWords(table, cell, true);
    assert.deepEqual(struck(one), ['A']);
    assert.equal(one.rows[1]!.cells[0]!.runs[0]!.marks?.b, true);
    assert.deepEqual([tableIsStruck(one, cell), tableIsStruck(one, row)], [true, false]);
    const both = strikeTableWords(one, row, true);
    assert.deepEqual(struck(both), ['A', 'B']);
    assert.deepEqual(strikeTableWords(both, row, false).rows, table.rows);
  });

  it('leave the line of the whole table on the other cells', () => {
    const whole: TableNode = { ...table, style: { ...table.style, 'text-decoration': 'line-through' } };
    assert.equal(tableIsStruck(whole, row), true);
    assert.equal(strikeTableWords(whole, row, true), whole);
    const rest = strikeTableWords(whole, row, false);
    assert.equal(rest.style['text-decoration'], undefined);
    assert.deepEqual(struck(rest), ['Kind', 'N', 'C', 'D']);
  });

  it('stay as they are in cells without words', () => {
    const empty = changeTableCell(table, [1, 0], (one) => ({ ...one, runs: [] }));
    assert.equal(tableIsStruck(empty, cell), false);
    assert.equal(strikeTableWords(empty, cell, true), empty);
  });

  it('come back from the file', () => {
    const saved = serializeSlide({ ...slide, children: [strikeTableWords(table, row, true)] });
    assert.deepEqual(struck(compileSlide(saved, { id: 'qa' }).slide.children[0] as TableNode), ['A', 'B']);
  });
});

describe('one cell of a table', () => {
  const picture = (name: string): CellPicture => ({ kind: 'image', src: `${name}.png`, style: {} });
  const words: TableCell = { tag: 'td', style: {}, runs: [{ text: 'a' }] };

  it('loses the picture nearest its words, from either end', () => {
    const [far, near] = [picture('far'), picture('near')];
    const cell: TableCell = { ...words, before: [far, near], after: [near, far] };
    assert.deepEqual(withoutNearestPicture(cell, 'before'), { ...words, before: [far], after: [near, far] });
    assert.deepEqual(withoutNearestPicture(cell, 'after'), { ...words, before: [far, near], after: [far] });
    assert.deepEqual(withoutNearestPicture({ ...words, before: [near], stacked: true }, 'before'), words);
  });

  it('stops being a list with the room its markers had', () => {
    const listed: TableCell = { ...words, style: { 'list-style-type': 'disc', 'text-indent': '24px', color: '#222222' }, lineSpaces: [0, 8], lineLooks: [{ shift: 24 }] };
    assert.equal(isListedCell(listed), true);
    assert.equal(isListedCell({ ...words, lineLooks: [{ type: 'decimal' }] }), true);
    assert.equal(isListedCell({ ...words, style: { 'list-style-type': 'none' } }), false);
    assert.deepEqual(unlistedCell(listed), { ...words, style: { color: '#222222' }, lineSpaces: [0, 8] });
  });

  it('changes alone, and the table stays the same object when nothing did', () => {
    const changed = changeTableCell(table, [1, 0], (one) => ({ ...one, style: { color: '#222222' } }));
    assert.deepEqual(changed.rows[1]!.cells[0]!.style, { color: '#222222' });
    assert.equal(changed.rows[1]!.cells[1], table.rows[1]!.cells[1]);
    assert.equal(changeTableCell(table, [1, 0], (one) => one), table);
    assert.equal(changeTableCell(table, [9, 9], () => words), table);
  });
});
