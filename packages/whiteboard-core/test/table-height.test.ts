import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkBoardDocuments } from '../src/check.ts';
import { composeBoard, decomposeBoard } from '../src/codec.ts';
import { takeElementGeometry } from '../src/edits.ts';
import { elementLayoutBox } from '../src/geometry.ts';
import { applyBoardDiff, diffBoardContents, diffChangesOnlyGeometry } from '../src/history/board-diff.ts';
import { normalizeElement } from '../src/normalize.ts';
import type { BoardContent, TableElement } from '../src/schema.ts';
import { applyResizeDrag, type ResizeDrag, type TextResizeFitting } from '../src/selection.ts';
import { columnWidth, fitColumnWidth, mergeTableEdit, tableFromGrid, tableRowHeights } from '../src/table.ts';

const table: TableElement = {
  id: 'budget', type: 'table', x: 100, y: 80, head: true, color: 'white',
  ...tableFromGrid([['City', 'Cost'], ['West', '30'], ['East', '42']]),
};
const board = (entry: TableElement): BoardContent => ({ elements: [entry] });

describe('minimum table row height', () => {
  it('measures unbroken words and scales automatic widths above the largest preset', () => {
    const words = { ...table, cols: { a: { at: 0 } }, rows: { one: { at: 0, a: 'WWWWWWWW' } } };
    assert.equal(fitColumnWidth(words, 'a'), 170);
    assert.equal(columnWidth(words, 'a'), 170);
    assert.equal(columnWidth({ ...words, size: 96 }, 'a'), 280);
    assert.equal(columnWidth({ ...words, size: 192 }, 'a'), 560);
  });

  it('survives the document round trip, including a fractional size', () => {
    const entry = { ...table, rowH: 60.25 };
    const documents = decomposeBoard({ title: 'Year', content: board(entry) });
    assert.equal(documents.get('elements/budget')?.rowH, entry.rowH);
    const read = composeBoard(documents).content.elements[0];
    assert.ok(read?.type === 'table');
    assert.equal(read.rowH, entry.rowH);
    assert.equal(elementLayoutBox(read)?.h, 180.75);
    assert.deepEqual(tableRowHeights(read), [60.25, 60.25, 60.25]);
  });

  it('ignores non-positive sizes and limits oversized ones', () => {
    const from = (rowH: unknown) => {
      const entry = normalizeElement({ ...table, rowH });
      assert.ok(entry?.type === 'table');
      return entry;
    };
    for (const invalid of [0, -10, Infinity, 'invalid', true, null, undefined]) assert.equal('rowH' in from(invalid), false);
    assert.equal(from('260.5').rowH, 260.5);
    assert.equal(from(900).rowH, 800);
    const levels = (rowH: unknown) => {
      const documents = new Map<string, Record<string, unknown>>([
        ['board/meta', { v: 1, title: 'B', order: [table.id] }],
        ['elements/budget', { ...table, rowH }],
      ]);
      return checkBoardDocuments(documents).filter(({ message }) => message.includes('rowH')).map(({ level }) => level);
    };
    assert.deepEqual(levels(70.2), []);
    assert.deepEqual(levels('oops'), ['warning']);
    assert.deepEqual(levels(801), ['info']);
  });

  it('keeps row height independent of remote cell and column edits', () => {
    const taller = { ...table, rowH: 65 };
    const remote = { ...table, ...tableFromGrid([['North', '75']]), rowH: 90 };
    assert.equal(mergeTableEdit(taller, remote, table).rowH, 65);
    assert.deepEqual(mergeTableEdit(taller, remote, table).rows, remote.rows);
    assert.equal(mergeTableEdit(table, remote, table).rowH, 90);
    assert.equal('rowH' in mergeTableEdit(table, remote, taller), false);
    assert.equal('rowH' in takeElementGeometry(taller, table), false);
    assert.equal(takeElementGeometry(remote, taller).rowH, 65);
  });

  it('undoes and redoes the height while preserving new words', () => {
    const taller = { ...table, rowH: 100 };
    const diff = diffBoardContents(board(table), board(taller));
    assert.ok(diff && diffChangesOnlyGeometry(diff));
    const current = { ...taller, ...tableFromGrid([['Total', '75']]) };
    const undo = applyBoardDiff(board(current), diff, 'back');
    const reset = undo.elements[0];
    assert.ok(reset?.type === 'table');
    assert.equal('rowH' in reset, false);
    assert.deepEqual(reset.rows, current.rows);
    const next = applyBoardDiff(undo, diff, 'forward').elements[0];
    assert.ok(next?.type === 'table');
    assert.equal(next.rowH, 100);
    assert.deepEqual(next.rows, current.rows);
  });

  it('redistributes the room below a tall row and keeps the opposite edge fixed', () => {
    const fitting: TextResizeFitting = { fitTextToWidth: (item) => item, minResizeSizeForText: (_item, _box, w, h) => ({ w, h }) };
    const entry = { ...table, rowH: 80 };
    const start = elementLayoutBox(entry)!;
    const drag: ResizeDrag = {
      before: board(entry), start, edge: { x: null, y: 'top' }, members: new Map([[entry.id, start]]),
      freeEnds: new Map(), rowWords: () => [50, 100, 40],
    };
    const resize = (h: number) => {
      const [result] = applyResizeDrag([entry], drag, { ...start, h, y: start.y + start.h - h }, fitting);
      assert.ok(result?.type === 'table');
      return result;
    };
    assert.equal(resize(220).rowH, 60);
    assert.equal(resize(191).rowH, 41);
    assert.equal('rowH' in resize(190.5), false);
    assert.equal(resize(144).y, start.y + start.h - 190);
    assert.equal(resize(3600).rowH, 800);
    assert.equal(resize(3600).y, start.y + start.h - 2400);
  });
});
