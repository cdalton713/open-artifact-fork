import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fillTables, type CellPicture, type TableCell } from '../src/table-text.ts';
import { baselineOf, type Word } from '../src/text-layer.ts';

const page = { width: 1920, height: 1080 };
const word = (text: string, left: number, block: number, top = 104): Word => ({ text, left, right: left + 40, top, bottom: top + 24, size: 20, space: false, block });
const cell = (column: number, from: number, to: number, more: Partial<TableCell> = {}): TableCell => ({ row: 0, size: 20, left: column * 200, right: column * 200 + 200, top: 90, bottom: 150, from, to, pictures: [], ...more });
const picture = (text: string, at: number, more: Partial<CellPicture> = {}): CellPicture => ({ text, tags: { block: 5 }, at, left: 210, right: 270, top: 100, bottom: 140, ...more });

describe('empty table cells', () => {
  const words = [word('A', 10, 1), word('C', 410, 3)];

  it('hold a blank on the line of their row', () => {
    const filled = fillTables(words, [{ cells: [cell(0, 0, 1), cell(1, 1, 1, { blank: { block: 2 } }), cell(2, 1, 2)], figures: false }], page);
    assert.deepEqual(filled.map((entry) => entry.text), ['A', '\u00a0\u00a0', 'C']);
    const [first, blank] = filled;
    assert.deepEqual([blank!.left, blank!.right, blank!.size, blank!.block], [295, 305, 20, 2]);
    assert.ok(Math.abs(baselineOf(blank!) - baselineOf(first!)) < 1e-9);
  });

  it('stay empty in a table that is', () => {
    const empty = [{ cells: [cell(0, 0, 0, { blank: { block: 1 } }), cell(1, 0, 0, { blank: { block: 2 } })], figures: false }];
    assert.deepEqual(fillTables([], empty, page), []);
    assert.equal(fillTables([], [{ ...empty[0]!, figures: true }], page).length, 2);
  });

  it('go by their own middle in a row without text, and are left out off the page', () => {
    const other = (top: number): TableCell => cell(0, 2, 2, { row: 1, top, bottom: top + 60, blank: { block: 4 } });
    const at = (top: number): Word | undefined => fillTables(words, [{ cells: [cell(0, 0, 1), cell(2, 1, 2), other(top)], figures: false }], page)[2];
    assert.equal(baselineOf(at(200)!), 235);
    assert.equal(at(1040), undefined);
    assert.equal(at(-80), undefined);
  });
});

describe('pictures in a table cell', () => {
  const words = [word('A', 10, 1), word('Flag', 280, 5)];

  it('are read before or after its words, on their baseline', () => {
    const table = (at: number) => [{ cells: [cell(0, 0, 1), cell(1, 1, 2, { pictures: [picture('A red flag', at)] })], figures: false }];
    const before = fillTables(words, table(1), page);
    assert.deepEqual(before.map((entry) => entry.text), ['A', 'A red flag ', 'Flag']);
    assert.deepEqual([before[1]!.size, before[1]!.describes, before[1]!.block, before[1]!.left], [12, true, 5, 210]);
    assert.ok(Math.abs(baselineOf(before[1]!) - baselineOf(words[1]!)) < 1e-9);
    assert.deepEqual(fillTables(words, table(2), page).map((entry) => entry.text), ['A', 'Flag', ' A red flag']);
  });

  it('take the line of the row, or their own bottom, in a cell without words', () => {
    const only = (more: Partial<CellPicture>) => fillTables(words.slice(0, 1), [{ cells: [cell(0, 0, 1), cell(1, 1, 1, { pictures: [picture('Logo', 1, more)] })], figures: false }], page)[1]!;
    assert.ok(Math.abs(baselineOf(only({})) - baselineOf(words[0]!)) < 1e-9);
    assert.equal(only({}).size, 24);
    assert.equal(baselineOf(only({ top: 200, bottom: 260 })), 260);
    assert.equal(only({ text: 'x'.repeat(1000) }).size, 2);
  });
});
