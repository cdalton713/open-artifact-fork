import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, LIMITS, nodeAt, serializeSlide, slideBodyBytes, tableColumns, updateNodeAt, type Slide, type SlideNode, type TableNode } from '@openartifactsai/slides-core';
import { cellAtPlace, cellPasteRefusal, cellsOfPaste, gridPlace, pasteCells, type PastedCells, type PasteRoom } from '../src/lib/cell-paste.ts';

const nodesOf = (markup: string): readonly SlideNode[] => {
  const { slide, diagnostics } = compileSlide(`<section id="s">${markup}</section>`, { id: 's' });
  assert.deepEqual(diagnostics.filter((d) => d.level === 'error'), []);
  return slide.children;
};

const tableOf = (rows: string): TableNode => {
  const [table] = nodesOf(`<table data-cells>${rows}</table>`);
  assert.ok(table?.kind === 'table');
  return table;
};

const plain = (rows: number, columns: number): TableNode =>
  tableOf(Array.from({ length: rows }, (_, r) => `<tr>${Array.from({ length: columns }, (_, c) => `<td>${r}.${c}</td>`).join('')}</tr>`).join(''));

const words = (table: TableNode | undefined): string[][] | undefined =>
  table?.rows.map((row) => row.cells.map((cell) => cell.runs.map((run) => run.text).join('')));

const rowsOf = (pasted: PastedCells | 'over' | undefined): string[][] | undefined =>
  pasted && pasted !== 'over' && 'rows' in pasted ? pasted.rows : undefined;

const page = (rows: string): string => `<meta charset="utf-8"><table><tbody>${rows}</tbody></table>`;

describe('what a paste into a cell fills', () => {
  it('reads tabbed lines as cells, and one line or one word as words', () => {
    assert.deepEqual(cellsOfPaste(undefined, 'a\tb\nc\td', ''), { rows: [['a', 'b'], ['c', 'd']] });
    assert.equal(cellsOfPaste(undefined, 'a', ''), undefined);
    assert.equal(cellsOfPaste(undefined, 'a\tb', ''), undefined);
    assert.equal(cellsOfPaste(undefined, '1.\tNorth\n2.\tSouth', ''), undefined, 'a list copied as text');
    assert.equal(cellsOfPaste(undefined, '\tNorth\n\tSouth', ''), undefined, 'indented lines');
  });

  it('reads the cells of a copied row, and of a column that has no tabs', () => {
    assert.deepEqual(rowsOf(cellsOfPaste(undefined, 'a\tb', page('<tr><td>a</td><td>b</td></tr>'))), [['a', 'b']]);
    assert.deepEqual(rowsOf(cellsOfPaste(undefined, 'a\nb', page('<tr><td>a</td></tr><tr><td>b</td></tr>'))), [['a'], ['b']]);
    assert.equal(cellsOfPaste(undefined, 'a', page('<tr><td>a</td></tr>')), undefined, 'one cell is words');
  });

  it('keeps the lines of a cell, and leaves a selection that ends inside a row as words', () => {
    const two = page('<tr><td><p>a</p><p>b</p></td><td>c</td></tr>');
    assert.deepEqual(rowsOf(cellsOfPaste(undefined, 'a\nb\nc', two)), [['a\nb', 'c']]);
    const ragged = page('<tr><td>x</td><td>y</td></tr><tr><td><p>a</p><p>b</p></td></tr>');
    assert.equal(cellsOfPaste(undefined, 'x\ny\na\nb', ragged), undefined);
  });

  it('writes superscript digits as characters', () => {
    const html = page('<tr><td>x<sup>2</sup></td><td>1</td></tr><tr><td>y</td><td>2</td></tr>');
    assert.deepEqual(rowsOf(cellsOfPaste(undefined, 'x2\t1\ny\t2', html)), [['x\u00b2', '1'], ['y', '2']]);
  });

  it('leaves out the cells beside a selection', () => {
    const html = '<table><tr><td></td><td>a</td><td>b</td></tr></table><br class="Apple-interchange-newline">';
    assert.deepEqual(rowsOf(cellsOfPaste(undefined, '\ta\tb', html)), [['', 'a', 'b']]);
    const before = '<br class="Apple-interchange-newline"><table><tr><td></td><td>a</td><td>b</td></tr></table>';
    assert.deepEqual(rowsOf(cellsOfPaste(undefined, '\ta\tb', before)), [['a', 'b']]);
  });

  it('takes a table copied from a deck whole, and one with a line too many not at all', () => {
    const table = plain(2, 2);
    assert.deepEqual(cellsOfPaste([table], '', '<table></table>'), { table });
    const long: TableNode = { ...table, rows: Array.from({ length: 101 }, () => table.rows[0]!) };
    assert.equal(cellsOfPaste([long], '', ''), undefined);
    assert.equal(cellsOfPaste([table, table], '', ''), undefined, 'two objects');
    assert.equal(cellsOfPaste(nodesOf('<p>Words</p>'), 'Words', ''), undefined);
  });

  it('drops the guard a deck puts before a copied formula', () => {
    const html = page("<tr><td>'=1+1</td><td>'tis</td></tr>");
    assert.deepEqual(rowsOf(cellsOfPaste([], "'=1+1\t'tis", html)), [['=1+1', "'tis"]]);
    assert.deepEqual(rowsOf(cellsOfPaste(undefined, "'=1+1\t'tis", html)), [["'=1+1", "'tis"]]);
  });
});

describe('cells filled from a clipboard', () => {
  const four = { rows: [['a', 'b'], ['c', 'd']] };

  it('fills over the cells there are, and grows the table where they end', () => {
    assert.deepEqual(words(pasteCells(plain(2, 2), { row: 0, column: 0 }, four)), [['a', 'b'], ['c', 'd']]);
    assert.deepEqual(words(pasteCells(plain(2, 2), { row: 1, column: 1 }, four)), [['0.0', '0.1', ''], ['1.0', 'a', 'b'], ['', 'c', 'd']]);
    assert.deepEqual(words(pasteCells(plain(3, 3), { row: 2, column: 2 }, four)), [
      ['0.0', '0.1', '0.2', ''], ['1.0', '1.1', '1.2', ''], ['2.0', '2.1', 'a', 'b'], ['', '', 'c', 'd'],
    ]);
  });

  it('empties a cell under an empty one', () => {
    assert.deepEqual(words(pasteCells(plain(1, 3), { row: 0, column: 0 }, { rows: [['a', '', 'c']] })), [['a', '', 'c']]);
  });

  it('goes to the limits of a table and not past them', () => {
    const lines = (n: number): PastedCells => ({ rows: Array.from({ length: n }, () => ['x']) });
    assert.equal(pasteCells(plain(98, 1), { row: 96, column: 0 }, lines(4))?.rows.length, 100);
    assert.equal(pasteCells(plain(98, 1), { row: 96, column: 0 }, lines(5)), undefined);
    const wide = (n: number): PastedCells => ({ rows: [Array.from({ length: n }, () => 'x')] });
    assert.equal(tableColumns(pasteCells(plain(1, 62), { row: 0, column: 60 }, wide(4))!), 64);
    assert.equal(pasteCells(plain(1, 62), { row: 0, column: 60 }, wide(5)), undefined);
  });

  it('splits a merged cell that words go under, and leaves one that only takes empty cells', () => {
    const merged = tableOf('<tr><td colspan="2" style="font-style:italic">wide</td><td>x</td></tr><tr><td>1</td><td>2</td><td>3</td></tr>');
    const split = pasteCells(merged, { row: 0, column: 0 }, four);
    assert.deepEqual(words(split), [['a', 'b', 'x'], ['c', 'd', '3']]);
    assert.equal(split?.rows[0]?.cells[0]?.colspan, undefined);
    assert.equal(split?.rows[0]?.cells[1]?.style['font-style'], 'italic');
    const kept = pasteCells(merged, { row: 0, column: 0 }, { rows: [['a', ''], ['c', 'd']] });
    assert.deepEqual(words(kept), [['a', 'x'], ['c', 'd', '3']]);
    assert.equal(kept?.rows[0]?.cells[0]?.colspan, 2);
  });

  it('grows past merged cells at the edges', () => {
    const merged = tableOf('<tr><td rowspan="2">tall</td><td>x</td><td>y</td></tr><tr><td colspan="2" style="color:#ff0000">wide</td></tr>');
    const grown = pasteCells(merged, { row: 2, column: 0 }, { rows: [['a', 'b', 'c', 'd']] });
    assert.deepEqual(words(grown), [['tall', 'x', 'y', ''], ['wide', ''], ['a', 'b', 'c', 'd']]);
    assert.deepEqual([grown?.rows[0]?.cells[0]?.rowspan, grown?.rows[1]?.cells[0]?.colspan], [2, 2]);
    assert.deepEqual(grown?.rows[2]?.cells.map((cell) => cell.style.color), [undefined, '#ff0000', '#ff0000', '#ff0000']);
  });

  it('keeps a merged cell in its place when the table grows beside it', () => {
    const merged = tableOf('<tr><td rowspan="2">tall</td><td>x</td></tr><tr><td>y</td></tr>');
    const wider = pasteCells(merged, { row: 1, column: 2 }, { rows: [['a']] });
    assert.deepEqual(words(wider), [['tall', 'x', ''], ['y', 'a']]);
    assert.equal(wider?.rows[0]?.cells[0]?.rowspan, 2);
    const across = tableOf('<tr><td>1</td><td>2</td></tr><tr><td colspan="2">wide</td></tr>');
    const larger = pasteCells(across, { row: 2, column: 1 }, { rows: [['a', 'b']] });
    assert.deepEqual(words(larger), [['1', '2', ''], ['wide', ''], ['', 'a', 'b']]);
    assert.equal(larger?.rows[1]?.cells[0]?.colspan, 2);
  });

  it('counts places on the grid, not in the row', () => {
    const merged = tableOf('<tr><td rowspan="2">tall</td><td>x</td></tr><tr><td>y</td></tr>');
    assert.deepEqual(gridPlace(merged, [1, 0]), { row: 1, column: 1 });
    assert.deepEqual(cellAtPlace(merged, { row: 1, column: 1 }), [1, 0]);
    assert.deepEqual(cellAtPlace(merged, { row: 1, column: 0 }), [0, 0]);
    assert.deepEqual(words(pasteCells(merged, gridPlace(merged, [1, 0]), { rows: [['new']] })), [['tall', 'x'], ['new']]);
  });

  it('brings the marks, weight and slant of a copied table, and nothing else of its look', () => {
    const copied = tableOf('<tr><td style="font-weight:700;color:#ff0000;background:#00ff00"><i>a</i>b</td></tr>');
    const [cell] = pasteCells(plain(1, 1), { row: 0, column: 0 }, { table: copied })!.rows[0]!.cells;
    assert.deepEqual(cell?.runs, [{ text: 'a', marks: { i: true } }, { text: 'b' }]);
    assert.deepEqual(cell?.style, { 'font-weight': '700' });
  });

  it('writes words from elsewhere as the cell had them, or as its column does', () => {
    const table = tableOf('<tr><td><b>a</b></td><td>1</td></tr><tr><td><b>b</b></td><td>2</td></tr><tr><td></td><td></td></tr>');
    const filled = pasteCells(table, { row: 1, column: 0 }, four);
    assert.deepEqual(filled?.rows.map((row) => row.cells.map((cell) => cell.runs[0]?.marks?.b === true)), [[true, false], [true, false], [true, false]]);
  });

  it('gives words a color that shows on the fill of their row', () => {
    const colorsOf = (table: TableNode): (string | undefined)[] =>
      pasteCells(table, { row: 0, column: 1 }, { rows: [['new']] }, '#141413')!.rows[0]!.cells.map((cell) => cell.style.color);
    const row = (fill: string, first: string): TableNode => tableOf(`<tr style="background:${fill}"><td${first}>a</td><td>b</td></tr>`);
    assert.deepEqual(colorsOf(row('#101010', '')), [undefined, '#ffffff']);
    assert.deepEqual(colorsOf(row('#101010', ' style="color:#ffee00"')), ['#ffee00', '#ffee00']);
    assert.deepEqual(colorsOf(row('#ffffff', ' style="color:#ffee00"')), ['#ffee00', undefined]);
  });
});

describe('the room a slide has', () => {
  it('counts the bytes of its markup without drawings and embeds', () => {
    const body = '<section id="s"><p>caf\u00e9</p></section>';
    assert.equal(slideBodyBytes(body), 38);
    assert.equal(slideBodyBytes(body.replace('</p>', '</p><svg viewBox="0 0 1 1"><path d="M0 0"/></svg><x-embed>text</x-embed>')), 38);
  });

  const NO_ROOM = 'This slide can\u2019t hold this table\u2019s cells \u2014 remove some first.';
  const room: PasteRoom = { deckCells: 0, elements: LIMITS.elements, fileOf: serializeSlide };
  const long = (cells: number, length: number): PastedCells => ({ rows: Array.from({ length: cells }, () => ['w'.repeat(length)]) });
  const drawing = (bytes: number): string => `<svg viewBox="0 0 1 1" width="10" height="10"><path d="M0 0${'h1'.repeat(bytes / 2)}"/></svg>`;

  const slideOf = (table: TableNode, beside = ''): Slide => {
    const { slide } = compileSlide(`<section id="s"><p>table</p>${beside}</section>`, { id: 's' });
    return updateNodeAt(slide, [0], () => table);
  };

  const refusalOf = (slide: Slide, pasted: PastedCells, limits: Partial<PasteRoom> = {}): string | null => {
    const table = nodeAt(slide, [0]);
    assert.ok(table?.kind === 'table');
    const before = serializeSlide(slide);
    const filled = pasteCells(table, { row: 0, column: 0 }, pasted);
    assert.ok(filled);
    const refusal = cellPasteRefusal(slide, [0], pasted, filled, { ...room, ...limits });
    assert.equal(serializeSlide(slide), before);
    return refusal;
  };

  it('refuses long cells on a slide near the size of its markup', () => {
    const near = slideOf(plain(2, 2), Array.from({ length: 12 }, () => `<p>${'w'.repeat(19_000)}</p>`).join(''));
    assert.ok(slideBodyBytes(serializeSlide(near)) < LIMITS.slideBodyBytes);
    assert.equal(refusalOf(near, long(2, 15_000)), NO_ROOM);
    assert.equal(refusalOf(near, long(2, 100)), null);
  });

  it('refuses long cells on a slide near the size of a file', () => {
    const near = slideOf(plain(2, 2), drawing(450_000) + drawing(450_000));
    assert.ok(serializeSlide(near).length > 900_000 && serializeSlide(near).length < LIMITS.slideFileBytes);
    assert.equal(refusalOf(near, long(10, 15_000)), NO_ROOM);
    assert.equal(refusalOf(near, long(2, 15_000)), null);
  });

  it('pastes on a slide already over what one should hold, until its file is too large', () => {
    const over = slideOf(plain(2, 2), Array.from({ length: 14 }, () => `<p>${'w'.repeat(19_000)}</p>`).join(''));
    assert.ok(slideBodyBytes(serializeSlide(over)) > LIMITS.slideBodyBytes);
    assert.equal(refusalOf(over, long(10, 15_000)), null);
    assert.equal(refusalOf(over, long(50, 19_000)), NO_ROOM);
    assert.equal(refusalOf(over, long(1, 1), { fileOf: () => 'w'.repeat(LIMITS.slideFileBytes + 1) }), NO_ROOM, 'already too large');
  });

  it('measures the file that will be written, which may leave the styles to a sheet', () => {
    const styled = slideOf(plain(2, 2));
    assert.equal(refusalOf(styled, long(20, 15_000)), NO_ROOM);
    assert.equal(refusalOf(styled, long(20, 15_000), { fileOf: () => '<section id="a"></section>' }), null);
  });

  it('counts table cells before sizes, and names the slide or the deck', () => {
    const full = updateNodeAt(slideOf(plain(1, 1), '<p>other</p>'), [1], () => plain(63, 63));
    assert.equal(refusalOf(full, long(40, 1)), 'This slide can\u2019t hold more table cells \u2014 remove some first.');
    assert.equal(refusalOf(full, long(20, 1)), null);
    assert.equal(refusalOf(slideOf(plain(1, 1)), long(20, 1), { deckCells: LIMITS.deckCells - 5 }), 'This presentation can\u2019t hold more table cells \u2014 remove some first.');
    assert.equal(refusalOf(full, long(40, LIMITS.textChars + 1)), NO_ROOM, 'the length of a cell comes first');
  });

  it('looks at the length of the cells that are pasted, not of those the table has', () => {
    const table = plain(2, 2);
    const had: TableNode = { ...table, rows: table.rows.map((row, r) => (r === 1 ? { ...row, cells: row.cells.map((cell) => ({ ...cell, runs: [{ text: 'w'.repeat(LIMITS.textChars + 1) }] })) } : row)) };
    assert.equal(refusalOf(slideOf(had), long(1, 5)), null);
    assert.equal(refusalOf(slideOf(table), long(1, LIMITS.textChars + 1)), NO_ROOM);
    assert.equal(refusalOf(slideOf(table), long(1, LIMITS.textChars - 1000)), null);
  });

  it('is not held up by the objects a slide already has too many of', () => {
    assert.equal(refusalOf(slideOf(plain(1, 1), '<p>a</p><p>b</p>'), long(2, 1), { elements: 2 }), null);
  });
});
