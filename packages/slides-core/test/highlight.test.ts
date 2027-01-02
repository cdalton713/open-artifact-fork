import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  cellGround, compileSlide, fillTableCells, formatTableCells, highlighterFor, isHighlighted, patchNodeStyle, serializeSlide, tableIsHighlighted, toggleTableHighlight, toRgba,
  withHighlight, withoutHighlight, type Marks, type Run, type SlideNode, type TableNode, type TableScope,
} from '../src/index.ts';

const compiled = (html: string) => compileSlide(`<section id="a">${html}</section>`, { id: 'a' }).slide;
const highlight = (background: string, color?: string): Marks => ({ ...(color ? { color } : {}), look: { background } });
const cell = (table: TableNode, r: number, c: number): Run[] => table.rows[r]!.cells[c]!.runs;

describe('highlighted words', () => {
  it('counts a background as a highlight unless it is mostly see-through', () => {
    assert.equal(isHighlighted(highlight('#ff0000')), true);
    assert.equal(isHighlighted(highlight('#ff000040')), false);
    assert.equal(isHighlighted(highlight('#ff000080')), true);
    assert.equal(isHighlighted({ color: '#ff0000' }), false);
    assert.equal(isHighlighted(undefined), false);
  });

  it('picks the highlighter the words read on, the light one when either would do', () => {
    assert.equal(highlighterFor('#111111'), '#ffec99');
    assert.equal(highlighterFor('#ffffff'), '#6b5900');
    assert.equal(highlighterFor('not a color'), '#ffec99');
  });

  it('writes the color the words have, and takes back only what it wrote', () => {
    assert.deepEqual(withHighlight(undefined, '#ffffff'), highlight('#6b5900', '#ffffff'));
    assert.deepEqual(withHighlight(highlight('#ff0000'), '#ffffff'), highlight('#ff0000', '#ffffff'));
    assert.deepEqual(withoutHighlight(highlight('#6b5900', '#ffffff'), '#ffffff'), {});
    assert.deepEqual(withoutHighlight(highlight('#ffec99', '#aa0000'), '#111111', toRgba('#ffffff')), { color: '#aa0000' });
  });

  it('drops a color that could only be read on the background it had', () => {
    const page = toRgba('#ffffff');
    assert.deepEqual(withoutHighlight(highlight('#112233', '#ffffff'), '#111111', page), {});
    assert.deepEqual(withoutHighlight(highlight('#112233', '#ffffff'), '#111111'), { color: '#ffffff' });
    assert.deepEqual(withoutHighlight(highlight('#6b5900', '#ffffff'), '#111111', page), { color: '#ffffff' });
  });
});

describe('a color given to a whole text', () => {
  const words = (node: SlideNode | undefined): Run[] => (node?.kind === 'text' ? node.runs : []);

  it('is taken by words on a highlighter, which changes with it', () => {
    const slide = compiled('<p style="color:#111111">See <span data-words style="background:#ffec99"><span style="color:#111111">this</span></span> and <span data-words style="background:#ff0000"><span style="color:#111111">that</span></span></p>');
    const runs = words(patchNodeStyle(slide, [0], { color: '#ffffff' }).children[0]);
    assert.deepEqual(runs.map((run) => run.marks), [undefined, highlight('#6b5900', '#ffffff'), undefined, highlight('#ff0000', '#111111')]);
  });

  it('knows the highlighter earlier files have', () => {
    const slide = compiled('<p><span data-words style="background:#fff3a3">this</span></p>');
    assert.deepEqual(words(patchNodeStyle(slide, [0], { color: '#ffffff' }).children[0])[0]!.marks, highlight('#6b5900', '#ffffff'));
  });
});

describe('highlighting table cells', () => {
  const slide = compiled(
    '<table><tr style="background:#101828"><th style="color:#ffffff">Plan</th><th style="color:#ffffff">Price</th></tr>' +
    '<tr><td style="background:#10182820">Basic</td><td></td></tr></table>',
  );
  const table = slide.children[0] as TableNode;
  const page = { ink: '#111111', ground: '#ffffff' };
  const header: TableScope = { axis: 'row', lines: [0] };

  it('puts light words on the dark highlighter and dark words on the light one', () => {
    const on = toggleTableHighlight(table, null, page);
    assert.deepEqual(cell(on, 0, 0)[0]!.marks, highlight('#6b5900', '#ffffff'));
    assert.deepEqual(cell(on, 1, 0)[0]!.marks, highlight('#ffec99', '#111111'));
    assert.equal(tableIsHighlighted(on, null), true);
  });

  it('comes off again as it was', () => {
    const on = toggleTableHighlight(table, header, page);
    assert.deepEqual(toggleTableHighlight(on, header, page), table);
  });

  it('goes on the rest when only some of the picked cells have one', () => {
    const some = toggleTableHighlight(table, { cell: [0, 0] }, page);
    const all = toggleTableHighlight(some, header, page);
    assert.equal(tableIsHighlighted(all, header), true);
    assert.equal(tableIsHighlighted(all, null), false);
    assert.equal(tableIsHighlighted(table, { cell: [1, 1] }), false);
  });

  it('is saved and read again', () => {
    const on = toggleTableHighlight(table, null, page);
    const source = serializeSlide({ ...slide, children: [on] });
    assert.deepEqual(compileSlide(source, { id: 'a' }).slide.children[0], on);
  });

  it('knows what a cell stands on unless a fill or the page is no one color', () => {
    const veil = { r: 225, g: 226, b: 228, a: 1 };
    const over = cellGround(table, 1, 0, '#ffffff')!;
    assert.ok(Math.abs(over.r - veil.r) < 1 && Math.abs(over.g - veil.g) < 1 && Math.abs(over.b - veil.b) < 1);
    assert.equal(cellGround(table, 1, 0, undefined), undefined);
    assert.equal(cellGround(table, 1, 1, undefined), undefined);
    assert.deepEqual(cellGround(table, 0, 0, undefined), toRgba('#101828'));
  });

  it('follows a color given to the cells', () => {
    const on = toggleTableHighlight(table, header, page);
    const recolored = formatTableCells(on, header, { color: '#222222' });
    assert.deepEqual(cell(recolored, 0, 0)[0]!.marks, highlight('#ffec99', '#222222'));
  });

  it('keeps the color of highlighted words when the cells are filled, and the height of the rows', () => {
    const tall: TableNode = { ...table, rows: table.rows.map((row) => ({ ...row, height: 90 })) };
    const marked: TableNode = { ...tall, rows: tall.rows.map((row, r) => (r ? { ...row, cells: row.cells.map((one) => ({ ...one, runs: [{ text: 'x', marks: highlight('#ffec99') }] })) } : row)) };
    const dark = fillTableCells(marked, { axis: 'row', lines: [1] }, '#001133', '#ffffff', '#111111');
    assert.equal(dark.rows[1]!.height, 90);
    assert.equal(dark.rows[1]!.cells[0]!.style.color, '#ffffff');
    assert.deepEqual(cell(dark, 1, 0)[0]!.marks, highlight('#ffec99', '#111111'));
    const own: TableNode = { ...marked, rows: marked.rows.map((row) => ({ ...row, cells: row.cells.map((one) => ({ ...one, runs: [{ text: 'x', marks: highlight('#ffec99', '#222222') }] })) })) };
    assert.deepEqual(cell(fillTableCells(own, null, '#001133'), 1, 0)[0]!.marks, highlight('#ffec99', '#222222'));
  });
});
