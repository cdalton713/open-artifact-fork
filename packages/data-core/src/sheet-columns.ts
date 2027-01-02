/** Picking named columns out of a sheet's cells, wherever in the range their heading row is. */
import { normalizeColumnNames } from './tables.ts';
import { isPlainObject } from './text.ts';

export interface SheetColumnsRequest {
  columns: readonly string[];
  /** The column number the range starts at (A is 1); `null` when the answer doesn't say. */
  firstColumn: number | null;
  keepTotals: boolean;
  /** A cell as the table shows it. */
  show: (cell: unknown) => unknown;
}

interface Heading {
  at: number;
  cells: readonly unknown[];
  /** Where each wanted column is in the row. */
  places: number[];
}

/** The functions that make a total row; `SUBTOTAL` takes its function's number before the range. */
const TOTAL_FUNCTIONS = ['SUM', 'AVERAGE', 'COUNT', 'COUNTA', 'MIN', 'MAX'];

/** A formula that shows nothing answers `''`: that cell is in use. */
const isEmptyCell = (cell: unknown): boolean => cell === null || cell === undefined;

/** The column number a range's first letters name, or `null`. */
export function parseSheetFirstColumn(range: unknown): number | null {
  const letters = typeof range === 'string' ? /^\$?([A-Z]+)/.exec(range)?.[1] : undefined;
  return letters === undefined ? null : columnNumber(letters);
}

function columnNumber(letters: string): number {
  let total = 0;
  for (const letter of letters) total = total * 26 + letter.charCodeAt(0) - 64;
  return total;
}

function isTotalCell(cell: unknown, column: number): boolean {
  if (!isPlainObject(cell) || typeof cell.formula !== 'string') return false;
  const formula = cell.formula.replace(/[\s$]/g, '').toUpperCase();
  const [, name = '', inside = ''] = /^=([A-Z]+)\((.*)\)$/.exec(formula) ?? [];
  let range: string;
  if (TOTAL_FUNCTIONS.includes(name)) range = inside;
  else if (name === 'SUBTOTAL' && /^\d+,/.test(inside)) range = inside.slice(inside.indexOf(',') + 1);
  else return false;
  // A total runs down the cell's own column: from a cell of it to another, or to the column's end.
  const [from = '', to = '', ...more] = range.split(':');
  const start = /^([A-Z]+)\d+$/.exec(from)?.[1];
  const end = /^([A-Z]+)\d*$/.exec(to)?.[1];
  return more.length === 0 && start !== undefined && start === end && columnNumber(start) === column;
}

/** The indexes of each stretch of filled cells in a row. */
function filledStretches(cells: readonly unknown[]): number[][] {
  const stretches: number[][] = [];
  cells.forEach((cell, index) => {
    if (isEmptyCell(cell)) return;
    const last = stretches.at(-1);
    if (last?.at(-1) === index - 1) last.push(index);
    else stretches.push([index]);
  });
  return stretches;
}

function findPlaces(cells: readonly unknown[], request: SheetColumnsRequest, within?: readonly number[]): number[] {
  const names = normalizeColumnNames(cells.map((cell, index) => (within?.includes(index) === false ? null : request.show(cell))));
  return request.columns.map((column) => names.indexOf(column));
}

/** Of the rows naming every wanted column, the heading with the most data under it (of equals, the lower one). */
function findHeading(lines: readonly (readonly unknown[])[], request: SheetColumnsRequest): Heading | undefined {
  const headings = lines
    .map((cells, at): Heading => ({ at, cells, places: findPlaces(cells, request) }))
    .filter((heading) => !heading.places.includes(-1));
  let best: Heading | undefined;
  let most = -1;
  headings.forEach((heading, index) => {
    // A later heading in the same stretch of the row starts another table: this one's data ends there.
    const next = headings
      .slice(index + 1)
      .find((other) =>
        filledStretches(other.cells).some((stretch) =>
          [heading.places, other.places].every((places) => places.some((place) => stretch.includes(place))),
        ),
      );
    const count = lines
      .slice(heading.at + 1, next?.at)
      .filter((cells) => heading.places.some((place) => !isEmptyCell(cells[place]))).length;
    if (count >= most) [best, most] = [heading, count];
  });
  // A heading row repeated down the same columns: the topmost one starts the table.
  return headings.find((heading) => heading.places.join() === best?.places.join());
}

/**
 * The wanted columns as `[names, ...rows]` of raw cells, without the heading's repeats and (unless kept) total
 * rows; `null` when no row names them all.
 */
export function selectSheetColumns(lines: readonly (readonly unknown[])[], wanted: SheetColumnsRequest): unknown[][] | null {
  const request = { ...wanted, columns: normalizeColumnNames(wanted.columns) };
  const heading = findHeading(lines, request);
  if (heading === undefined) return null;
  // Side by side tables: take the columns from the one stretch that names them all, and judge totals by it.
  const stretch = filledStretches(heading.cells).find((indexes) => !findPlaces(heading.cells, request, indexes).includes(-1));
  const places = stretch === undefined ? heading.places : findPlaces(heading.cells, request, stretch);
  const { firstColumn, keepTotals, show } = request;
  const isTotalRow = (cells: readonly unknown[]): boolean =>
    firstColumn !== null && (stretch ?? places).some((index) => isTotalCell(cells[index], firstColumn + index));
  const isHeadingRow = (cells: readonly unknown[]): boolean =>
    places.every((place) => show(cells[place]) === show(heading.cells[place]));
  const body = lines
    .slice(heading.at + 1)
    .filter((cells) => !isHeadingRow(cells) && (keepTotals || !isTotalRow(cells)));
  return [[...request.columns], ...body.map((cells) => places.map((place) => cells[place] ?? null))];
}
