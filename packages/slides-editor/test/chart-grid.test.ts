import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cellKey, drawnRows, drawsPartly, type CellSelection } from '../src/lib/chart-grid.ts';

const press = (key: string, held: { meta?: boolean; ctrl?: boolean; shift?: boolean; alt?: boolean } = {}) => ({
  key,
  code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key,
  metaKey: Boolean(held.meta),
  ctrlKey: Boolean(held.ctrl),
  shiftKey: Boolean(held.shift),
  altKey: Boolean(held.alt),
});
const whole: CellSelection = { start: 0, end: 4, length: 4 };
const caret = (at: number): CellSelection => ({ start: at, end: at, length: 4 });
const to = (rows: number, columns: number) => ({ do: 'move', rows, columns });

describe('keys in the chart data table', () => {
  it('moves down with Enter, up with Shift+Enter, and by the arrows from a whole cell', () => {
    assert.deepEqual(cellKey(press('Enter'), caret(2), true), to(1, 0));
    assert.deepEqual(cellKey(press('Enter', { shift: true }), whole, false), to(-1, 0));
    assert.deepEqual(cellKey(press('ArrowUp'), caret(2), false), to(-1, 0));
    assert.deepEqual(cellKey(press('ArrowDown'), caret(2), false), to(1, 0));
    assert.deepEqual(cellKey(press('ArrowLeft'), whole, false), to(0, -1));
    assert.deepEqual(cellKey(press('ArrowRight'), whole, false), to(0, 1));
  });

  it('walks through the text before leaving it sideways', () => {
    assert.equal(cellKey(press('ArrowLeft'), caret(2), true), null);
    assert.equal(cellKey(press('ArrowRight'), caret(3), true), null);
    assert.deepEqual(cellKey(press('ArrowLeft'), caret(0), true), to(0, -1));
    assert.deepEqual(cellKey(press('ArrowRight'), caret(4), true), to(0, 1));
    assert.equal(cellKey(press('ArrowRight'), { start: 1, end: 4, length: 4 }, true), null);
  });

  it('leaves arrows held with another key, and Tab, to the field', () => {
    for (const held of [{ shift: true }, { alt: true }, { meta: true }, { ctrl: true }]) assert.equal(cellKey(press('ArrowRight', held), whole, false), null);
    assert.equal(cellKey(press('Tab'), whole, true), null);
    assert.equal(cellKey(press('7'), whole, false), null);
  });

  it('takes Escape only while something typed can be dropped', () => {
    assert.deepEqual(cellKey(press('Escape'), caret(1), true), { do: 'revert' });
    assert.equal(cellKey(press('Escape'), whole, false), null);
  });

  it('saves the cell with the save key, on any layout, and edits it with F2', () => {
    assert.deepEqual(cellKey(press('s', { meta: true }), caret(1), true), { do: 'save' });
    assert.deepEqual(cellKey({ ...press('s', { ctrl: true }), key: '\u044b' }, caret(1), true), { do: 'save' });
    assert.deepEqual(cellKey(press('F2'), whole, false), { do: 'edit' });
  });
});

describe('rows drawn of a large chart data table', () => {
  it('draws a table whole up to 400 rows and 1,200 cells', () => {
    assert.equal(drawsPartly(400, 3), false);
    assert.equal(drawsPartly(401, 2), true);
    assert.equal(drawsPartly(301, 4), true);
  });

  it('keeps the headings, the first row and the row in use, and counts every row it leaves out', () => {
    const { rows, skippedAfter } = drawnRows(2000, 1000, 1500);
    const drawn = rows.map((one) => one.row);
    assert.deepEqual(drawn.slice(0, 3), [0, 1, 960]);
    assert.ok(drawn.includes(1500));
    assert.equal(rows.length + rows.reduce((sum, one) => sum + one.skipped, 0) + skippedAfter, 2000);
  });

  it('leaves nothing out at the ends', () => {
    assert.equal(drawnRows(500, 0, 1).rows.every((one) => one.skipped === 0), true);
    const end = drawnRows(500, 480, 1);
    assert.equal(end.rows.at(-1)?.row, 499);
    assert.equal(end.skippedAfter, 0);
  });
});
