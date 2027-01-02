/**
 * Where typing goes back to after a row or column command chosen from the
 * menu of the cell being typed in, or after the table changed some other way:
 * the same text, wherever the change moved it, or the nearest cell left when
 * its row or column went away.
 */

import { tableColumns, type TableNode } from '@openartifactsai/slides-core';

export type TableChange = 'addRow' | 'addColumn' | 'removeRow' | 'removeColumn';

/** A table's size, in rows and columns. */
export interface TableSize {
  rows: number;
  columns: number;
}

/** Keeps a cell inside a table of `size`. */
export function clampCell(cell: readonly [number, number], size: TableSize): [number, number] {
  return [Math.max(0, Math.min(cell[0], size.rows - 1)), Math.max(0, Math.min(cell[1], size.columns - 1))];
}

/**
 * The cell that holds what `cell` held once `change` happened at `at` (before
 * the change; inserting goes before it, the end when omitted; removing takes
 * the last when omitted), inside a table now of `size`.
 */
export function cellAfterChange(cell: readonly [number, number], change: TableChange, at: number | undefined, size: TableSize): [number, number] {
  let [row, column] = cell;
  if (at !== undefined) {
    if (change === 'addRow' && at <= row) row += 1;
    if (change === 'addColumn' && at <= column) column += 1;
    if (change === 'removeRow' && at < row) row -= 1;
    if (change === 'removeColumn' && at < column) column -= 1;
  }
  return clampCell([row, column], size);
}

/** Where the line at `at` went, going by what the lines say, one text a line. */
function lineWithSameWords(before: readonly string[], after: readonly string[], at: number): number {
  const said = before[at]!;
  const onlyOnce = (lines: readonly string[]): boolean => lines.indexOf(said) >= 0 && lines.indexOf(said) === lines.lastIndexOf(said);
  if (onlyOnce(before) && onlyOnce(after)) return after.indexOf(said);
  const moved = at + after.length - before.length;
  const changedByHere = before.some((line, i) => i <= at && line !== after[i]);
  const restMovedAlong = before.every((line, i) => i < at || line === after[moved + i - at]);
  return changedByHere && restMovedAlong ? moved : Math.min(at, after.length - 1);
}

/** The cell of `after` that says what `cell` said in `before`: its row and its column are each found by their words, else by their place. */
export function cellWithSameWords(before: TableNode, after: TableNode, cell: readonly [number, number]): [number, number] {
  const rows = (table: TableNode): string[] => table.rows.map((row) => JSON.stringify(row.cells.map((cell) => cell?.runs)));
  const columns = (table: TableNode): string[] => Array.from({ length: tableColumns(table) }, (_, column) => JSON.stringify(table.rows.map((row) => row.cells[column]?.runs)));
  return [lineWithSameWords(rows(before), rows(after), cell[0]), lineWithSameWords(columns(before), columns(after), cell[1])];
}

/**
 * Whether undo or redo in a cell may run a step made at `madeAt`. Those from before the table was picked stay out of
 * reach, but the command that has just put typing in the cell (adding the table, say) can always be undone.
 */
export function reachesStep(madeAt: number, pickedAt: number, justPutHere: boolean): boolean {
  return justPutHere || madeAt >= pickedAt;
}
