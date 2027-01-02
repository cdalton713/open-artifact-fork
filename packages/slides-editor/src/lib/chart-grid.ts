/**
 * How the chart data table in the panel answers keys and which of its rows it
 * draws. The table itself is `charts/ChartDataTable.tsx`.
 */

import { commandLetter, type ModifiedKey } from './shortcut-keys.ts';

/** What is selected in a cell's field. */
export interface CellSelection {
  start: number | null;
  end: number | null;
  length: number;
}

/** What a key does in a cell: a move to another cell, or something in this one. */
export type CellKey = { do: 'save' } | { do: 'edit' } | { do: 'revert' } | { do: 'move'; rows: number; columns: number };

const move = (rows: number, columns: number): CellKey => ({ do: 'move', rows, columns });

/**
 * What a key does in a cell of the data table, or null when the field keeps it.
 * Left and right walk through the text first: they leave a cell that is selected
 * whole, or from the end of its text. The caller lets an input method's keys go by.
 */
export function cellKey(event: ModifiedKey, selected: CellSelection, typed: boolean): CellKey | null {
  if (commandLetter(event) === 's') return { do: 'save' };
  switch (event.key) {
    case 'F2':
      return { do: 'edit' };
    case 'Escape':
      return typed ? { do: 'revert' } : null;
    case 'Enter':
      return move(event.shiftKey ? -1 : 1, 0);
  }
  if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return null;
  const whole = selected.start === 0 && selected.end === selected.length;
  switch (event.key) {
    case 'ArrowUp':
      return move(-1, 0);
    case 'ArrowDown':
      return move(1, 0);
    case 'ArrowLeft':
      return whole || selected.end === 0 ? move(0, -1) : null;
    case 'ArrowRight':
      return whole || selected.start === selected.length ? move(0, 1) : null;
  }
  return null;
}

/** Rows drawn above the scroll position, and as many below the first screenful. */
const ROWS_AROUND = 40;

/** A table taller or larger than this draws only the rows near the scroll position. */
export function drawsPartly(rows: number, columns: number): boolean {
  return rows > 400 || rows * columns > 1200;
}

/** A drawn row, and how many rows are left out just before it. */
export interface DrawnRow {
  row: number;
  skipped: number;
}

/** The rows to draw of `count`, scrolled to `top`: those around it, the first two and the one in use. */
export function drawnRows(count: number, top: number, inUse: number): { rows: DrawnRow[]; skippedAfter: number } {
  const wanted = new Set([0, 1, inUse]);
  for (let row = top - ROWS_AROUND; row < top + 2 * ROWS_AROUND; row++) wanted.add(row);
  const rows: DrawnRow[] = [];
  let next = 0;
  for (const row of [...wanted].sort((a, b) => a - b)) {
    if (row < 0 || row >= count) continue;
    rows.push({ row, skipped: row - next });
    next = row + 1;
  }
  return { rows, skippedAfter: count - next };
}
