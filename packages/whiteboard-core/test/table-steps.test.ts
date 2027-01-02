import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TABLE_STEP_MESSAGES, createCommandHistory, createTableEditor, findTableElement } from '../src/history.ts';
import { parseBoardContent } from '../src/normalize.ts';
import type { BoardContent, TableElement } from '../src/schema.ts';
import { TABLE_LIMITS, tableCellGrid, tableColumnIds, tableFromGrid, tableRowIds } from '../src/table.ts';

const table = (grid: string[][]): TableElement => ({ type: 'table', id: 't1', x: 0, y: 0, head: true, color: 'white', ...tableFromGrid(grid) });

/** A table editor over an in-memory board with one table. */
function setup(grid: string[][]) {
  let content: BoardContent = parseBoardContent({ elements: [table(grid)] });
  const doc = {
    content: () => content,
    setContent(next: BoardContent) {
      content = next;
    },
  };
  const history = createCommandHistory();
  const refused: string[] = [];
  const edits: string[] = [];
  const editor = createTableEditor(doc, history, { onRefused: (message) => refused.push(message), onEdit: (label) => edits.push(label) });
  const current = (): TableElement => findTableElement(content, 't1')!;
  return { doc, history, editor, refused, edits, current, grid: () => tableCellGrid(current()), rows: () => tableRowIds(current()), cols: () => tableColumnIds(current()) };
}

describe('table editor', () => {
  it('records a cell edit from the text it had when the edit started', () => {
    const t = setup([['A', 'B'], ['1', '2']]);
    const [r1] = t.rows();
    const [c1] = t.cols();
    t.editor.typeCell('t1', r1!, c1!, 'Al');
    t.editor.typeCell('t1', r1!, c1!, 'Alpha');
    assert.equal(t.history.canUndo(), false, 'typing records no step');
    assert.equal(t.editor.setCell('t1', r1!, c1!, 'Alpha', 'A'), true, 'the edit changed the cell from where it started');
    assert.deepEqual(t.edits, ['Edit cell']);
    t.history.undo();
    assert.equal(t.grid()[0]![0], 'A');
    t.history.redo();
    assert.equal(t.grid()[0]![0], 'Alpha');
  });

  it('changes several cells as one step', () => {
    const t = setup([['A', 'B'], ['1', '2']]);
    const [r1, r2] = t.rows();
    const [c1, c2] = t.cols();
    assert.equal(t.editor.setCells('t1', [[r1!, c1!, 'A', '**A**'], [r2!, c2!, '2', '**2**']]), true);
    assert.deepEqual(t.grid(), [['**A**', 'B'], ['1', '**2**']]);
    assert.deepEqual(t.edits, ['Edit cell']);
    t.editor.typeCell('t1', r2!, c2!, 'later');
    t.history.undo();
    assert.deepEqual(t.grid(), [['A', 'B'], ['1', 'later']], 'a cell changed since keeps its text');
    assert.equal(t.editor.setCells('t1', []), false);
  });

  it('keeps a later edit of the same cell on undo', () => {
    const t = setup([['A', 'B']]);
    const [r1] = t.rows();
    const [c1] = t.cols();
    t.editor.setCell('t1', r1!, c1!, 'mine');
    t.editor.typeCell('t1', r1!, c1!, 'theirs');
    t.history.undo();
    assert.equal(t.grid()[0]![0], 'theirs');
  });

  it('adds a row and takes it back while it is empty', () => {
    const t = setup([['A', 'B'], ['1', '2']]);
    const key = t.editor.addRow('t1', 2);
    assert.ok(key);
    assert.equal(t.rows().at(-1), key);
    t.history.undo();
    assert.equal(t.rows().length, 2);
    t.history.redo();
    assert.equal(t.rows().length, 3);
    t.editor.typeCell('t1', key!, t.cols()[0]!, 'kept');
    t.history.undo();
    assert.equal(t.rows().length, 3, 'a filled row stays');
  });

  it('inserts a column at an index', () => {
    const t = setup([['A', 'B']]);
    const key = t.editor.addCol('t1', 1);
    assert.equal(t.cols()[1], key);
    assert.deepEqual(t.grid(), [['A', '', 'B']]);
  });

  it('brings a deleted row back at its place with its cells', () => {
    const t = setup([['A', 'B'], ['1', '2'], ['3', '4']]);
    const middle = t.rows()[1]!;
    assert.equal(t.editor.removeRow('t1', middle), true);
    assert.deepEqual(t.grid(), [['A', 'B'], ['3', '4']]);
    t.history.undo();
    assert.deepEqual(t.grid(), [['A', 'B'], ['1', '2'], ['3', '4']]);
  });

  it('brings a deleted column back with its cells', () => {
    const t = setup([['A', 'B', 'C'], ['1', '2', '3']]);
    t.editor.removeCol('t1', t.cols()[0]!);
    assert.deepEqual(t.grid(), [['B', 'C'], ['2', '3']]);
    t.history.undo();
    assert.deepEqual(t.grid(), [['A', 'B', 'C'], ['1', '2', '3']]);
  });

  it('records a column width once the drag ends', () => {
    const t = setup([['A', 'B']]);
    const col = t.cols()[0]!;
    const start = 200;
    t.editor.colWidth('t1', col, start, start);
    t.history.clear();
    t.editor.colWidth('t1', col, 260);
    t.editor.colWidth('t1', col, 300);
    assert.equal(t.history.canUndo(), false, 'a live drag records nothing');
    t.editor.colWidth('t1', col, 320, start);
    assert.equal(t.current().cols[col]!.w, 320);
    t.history.undo();
    assert.equal(t.current().cols[col]!.w, start);
  });

  it('pastes a grid that grows the table and undoes it', () => {
    const t = setup([['A', 'B'], ['1', '2']]);
    const [, r2] = t.rows();
    const [, c2] = t.cols();
    assert.equal(
      t.editor.fill('t1', r2!, c2!, [
        ['x', 'y'],
        ['z', 'w'],
      ]),
      true,
    );
    assert.deepEqual(t.grid(), [
      ['A', 'B', ''],
      ['1', 'x', 'y'],
      ['', 'z', 'w'],
    ]);
    t.history.undo();
    assert.deepEqual(t.grid(), [
      ['A', 'B'],
      ['1', '2'],
    ]);
  });

  it('refuses a paste past the cell limit and says why', () => {
    const t = setup([['A']]);
    const [r1] = t.rows();
    const [c1] = t.cols();
    const wide = [Array.from({ length: TABLE_LIMITS.cells + 1 }, () => 'x')];
    assert.equal(t.editor.fill('t1', r1!, c1!, wide), false);
    assert.deepEqual(t.refused, [TABLE_STEP_MESSAGES.most]);
    assert.deepEqual(t.grid(), [['A']]);
  });
});

describe('duplicating rows and columns', () => {
  it('adds copies of picked rows after the last of them, as one step', () => {
    const t = setup([['A', 'B'], ['1', '2'], ['3', '4'], ['5', '6']]);
    const [, r2, r3] = t.rows();
    const keys = t.editor.duplicateLines('t1', 'rows', [r2!, r3!]);
    assert.equal(keys?.length, 2);
    assert.deepEqual(t.grid(), [['A', 'B'], ['1', '2'], ['3', '4'], ['1', '2'], ['3', '4'], ['5', '6']]);
    assert.deepEqual(t.rows().slice(3, 5), keys);
    assert.deepEqual(t.edits, ['Duplicate row']);
    t.history.undo();
    assert.deepEqual(t.grid(), [['A', 'B'], ['1', '2'], ['3', '4'], ['5', '6']]);
    t.history.redo();
    assert.equal(t.grid().length, 6);
  });

  it('copies a column with its width, fills and alignment, and a row with its heat map', () => {
    const t = setup([['A', 'B'], ['1', '2']]);
    const [r1, r2] = t.rows();
    const [c1, c2] = t.cols();
    t.editor.colWidth('t1', c1!, 220, 120);
    t.editor.setFills('t1', [[r2!, c1!, 'green']]);
    t.editor.setAlign('t1', c1!, 'right');
    const [copy] = t.editor.duplicateLines('t1', 'cols', [c1!]) ?? [];
    assert.deepEqual(t.cols(), [c1, copy, c2]);
    assert.deepEqual(t.grid(), [['A', 'A', 'B'], ['1', '1', '2']]);
    const after = t.current();
    assert.equal(after.cols[copy!]?.w, 220);
    assert.equal(after.fills?.[r2!]?.[copy!], 'green');
    assert.equal(after.aligns?.[copy!], 'right');
    assert.equal(after.fills?.[r1!]?.[copy!], undefined);
    t.editor.setHeat('t1', 'rows', r2!, 'blue');
    const [row] = t.editor.duplicateLines('t1', 'rows', [r2!]) ?? [];
    assert.equal(t.current().heat?.rows?.[row!], 'blue');
  });

  it('refuses copies past the cell limit', () => {
    const wide = Math.floor(TABLE_LIMITS.cells / 2);
    const t = setup([Array.from({ length: wide }, () => 'x'), Array.from({ length: wide }, () => 'y')]);
    assert.equal(t.editor.duplicateLines('t1', 'rows', [t.rows()[0]!]), undefined);
    assert.deepEqual(t.refused, [TABLE_STEP_MESSAGES.tooBig]);
  });
});

describe('undoing a duplicate', () => {
  it('keeps a copy someone has typed in since', () => {
    const t = setup([['A', 'B'], ['1', '2']]);
    const [, r2] = t.rows();
    const [copy] = t.editor.duplicateLines('t1', 'rows', [r2!]) ?? [];
    t.editor.typeCell('t1', copy!, t.cols()[0]!, 'mine');
    t.history.undo();
    assert.deepEqual(t.grid(), [['A', 'B'], ['1', '2'], ['mine', '']], 'only the untouched cell is taken back');
  });
});
