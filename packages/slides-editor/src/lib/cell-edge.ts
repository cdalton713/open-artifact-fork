/** Backspace and Delete where the words of a table cell end, and there is nothing more to delete that way. */

import { cellPictures, isListedCell, runsText, unlistedCell, withoutNearestPicture, type TableCell } from '@openartifactsai/slides-core';

export type EdgeChange =
  /** The cell without the nearest picture there. */
  | { drops: 'picture'; cell: TableCell }
  /** The cell without its markers. */
  | { drops: 'list'; cell: TableCell }
  /** The empty first line goes, the list stays. */
  | { drops: 'line' };

/** What the key does with the caret before the first character of a cell (`start`) or after the last one (`end`); null when that is nothing. */
export function cellEdgeChange(cell: TableCell, key: 'Backspace' | 'Delete', at: { start: boolean; end: boolean }): EdgeChange | null {
  const back = key === 'Backspace';
  if (!(back ? at.start : at.end)) return null;
  const without = withoutNearestPicture(cell, back ? 'before' : 'after');
  if (cellPictures(without).length < cellPictures(cell).length) return { drops: 'picture', cell: without };
  if (!back || !isListedCell(cell)) return null;
  const [first, ...more] = runsText(cell.runs).split('\n');
  if (!more.length) return { drops: 'list', cell: unlistedCell(cell) };
  return first ? null : { drops: 'line' };
}
