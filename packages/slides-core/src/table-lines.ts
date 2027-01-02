/**
 * Whole rows and columns of a table: taking some out as a table of their own,
 * repeating them, putting them in another order.
 *
 * Lines are counted on the table's grid, not by the place of a cell in its
 * row: a row under a merged cell holds fewer cells than the table has columns.
 */

import type { StyleMap, TableCell, TableNode } from './model.ts';
import { buildTableSpanGrid } from './table-spans.ts';

export type TableAxis = 'row' | 'column';

/** A line of the table being laid out: line `from` of the table at hand, or one more copy of it. */
interface LaidLine {
  from: number;
  copy?: boolean;
}

/** Rows or columns of a table. */
export function tableLineCount(table: TableNode, axis: TableAxis): number {
  return axis === 'row' ? table.rows.length : buildTableSpanGrid(table).cols;
}

function everyLine(count: number): LaidLine[] {
  return Array.from({ length: count }, (_, from) => ({ from }));
}

/**
 * Where `count` lines from `start` lie among `lines`: null when another line
 * came between them, undefined when none is left. A copy between them counts
 * as theirs, so a merged cell grows over a row repeated inside it.
 */
function reach(lines: readonly LaidLine[], start: number, count: number): { at: number; size: number } | null | undefined {
  const own = lines.flatMap((line, i) => (!line.copy && line.from >= start && line.from < start + count ? [i] : []));
  const at = own[0];
  const last = own.at(-1);
  if (at === undefined || last === undefined) return undefined;
  const between = lines.slice(at, last + 1).filter((line) => !line.copy).length;
  return between === own.length ? { at, size: last - at + 1 } : null;
}

function spanning(cell: TableCell, rowspan: number, colspan: number): TableCell {
  const { rowspan: _rows, colspan: _columns, covered: _covered, ...rest } = cell;
  return { ...rest, ...(colspan > 1 ? { colspan } : {}), ...(rowspan > 1 ? { rowspan } : {}) };
}

/** Column shares of 100%, to two decimals: what rounding leaves over goes to the first. */
export function columnShares(weights: readonly number[]): string[] {
  const total = weights.reduce((sum, n) => sum + n, 0);
  if (!(total > 0)) return [];
  const hundredths = weights.map((n) => Math.round((n / total) * 10000));
  hundredths[0]! += 10000 - hundredths.reduce((sum, n) => sum + n, 0);
  return hundredths.map((n) => `${n / 100}%`);
}

/** The numbers of the table's column widths, when it has one of the same unit for each column. */
function sizesOfColumns(table: TableNode, columns: number): { sizes: number[]; unit: 'px' | '%' } | null {
  const widths = table.colWidths ?? [];
  const unit = widths[0]?.endsWith('%') ? '%' : 'px';
  if (!widths.length || widths.length !== columns || !widths.every((width) => width.endsWith(unit))) return null;
  return { sizes: widths.map(parseFloat), unit };
}

function writtenSizes({ sizes, unit }: { sizes: number[]; unit: 'px' | '%' }): string[] {
  const shares = unit === '%' ? columnShares(sizes) : [];
  return shares.length ? shares : sizes.map((size) => `${Math.round(size * 100) / 100}${unit}`);
}

function withWidths(table: TableNode, colWidths: string[] | undefined): TableNode {
  const { colWidths: _old, ...rest } = table;
  return colWidths ? { ...rest, colWidths } : rest;
}

/** `table` with the column widths it has once a column of the average width comes in at `at`. */
export function withWidthAdded(table: TableNode, at: number): TableNode {
  if (!table.colWidths) return table;
  const measured = sizesOfColumns(table, tableLineCount(table, 'column'));
  if (!measured) return withWidths(table, undefined);
  const { sizes, unit } = measured;
  const average = sizes.reduce((sum, size) => sum + size, 0) / sizes.length;
  return withWidths(table, writtenSizes({ sizes: [...sizes.slice(0, at), average, ...sizes.slice(at)], unit }));
}

/** How wide a column is written to be: by the table's own widths, or else by its cell in the first row. */
export function columnWidth(table: TableNode, column: number): string | undefined {
  const own = sizesOfColumns(table, tableLineCount(table, 'column')) && table.colWidths?.[column];
  return own || table.rows[0]?.cells[column]?.style.width;
}

/** A table that has column widths, with one of them set to `percent` (null: an even share); null when it has none. */
export function withColumnShare(table: TableNode, column: number, percent: number | null): TableNode | null {
  const columns = tableLineCount(table, 'column');
  const measured = sizesOfColumns(table, columns);
  if (!measured) return null;
  const shares = measured.unit === '%' ? [...table.colWidths!] : columnShares(measured.sizes);
  shares[column] = percent === null ? columnShares(Array.from({ length: columns }, () => 1))[column]! : `${percent}%`;
  return withWidths(table, shares);
}

/** The widths a table is drawn with: its own, or else what the cells of its first row have. */
export function drawnWidths(table: TableNode): (string | undefined)[] {
  if (table.colWidths?.length) return table.colWidths;
  return (table.rows[0]?.cells ?? []).flatMap((cell) => (cell.covered ? [] : [cell.style.width]));
}

/** The shares a table's columns take of `room` px, when the px widths written for them add up to more than that. */
export function squeezedColumns(table: TableNode, room: number): string[] | null {
  const colWidths = drawnWidths(table).map((width) => width ?? '');
  const measured = sizesOfColumns({ ...table, colWidths }, tableLineCount(table, 'column'));
  if (!measured || measured.unit !== 'px' || room <= 0) return null;
  const asked = measured.sizes.reduce((sum, size) => sum + size, 0);
  return asked > room + 1 ? columnShares(measured.sizes) : null;
}

/** Whether every column has a width and every row a height, so that nothing in a cell sizes the grid. */
export function hasFixedGrid(table: TableNode): boolean {
  return Boolean(table.colWidths?.length) && table.rows.every((row) => (row.height ?? 0) > 0);
}

/** Widths of the laid columns; none when the table's widths do not match its columns. */
function laidWidths(table: TableNode, columns: number, lines: readonly LaidLine[]): string[] | undefined {
  const widths = table.colWidths;
  if (widths?.length !== columns) return undefined;
  const measured = sizesOfColumns(table, columns);
  const reordered = lines.length === columns && !lines.some((line) => line.copy);
  if (reordered || !measured) return lines.map((line) => widths[line.from]!);
  return writtenSizes({ sizes: lines.map((line) => measured.sizes[line.from]!), unit: measured.unit });
}

/** `table` with its rows or columns laid out as `lines`, or null when that would cut a merged cell. */
function layOut(table: TableNode, axis: TableAxis, lines: readonly LaidLine[]): TableNode | null {
  const grid = buildTableSpanGrid(table);
  const rows = axis === 'row' ? lines : everyLine(grid.rows);
  const columns = axis === 'column' ? lines : everyLine(grid.cols);
  const first = table.rows[0]?.cells ?? [];
  const headed = first.length > 0 && first.every((cell) => cell.tag === 'th');
  const taken: (TableCell | 'covered' | undefined)[][] = rows.map(() => []);

  for (let r = 0; r < grid.rows; r++) {
    for (let c = 0; c < grid.cols; c++) {
      const slot = grid.slots[r]![c];
      if (!slot?.origin || (slot.rowspan === 1 && slot.colspan === 1)) continue;
      const down = reach(rows, r, slot.rowspan);
      const across = reach(columns, c, slot.colspan);
      if (down === null || across === null) return null;
      if (!down || !across) continue;
      for (let y = 0; y < down.size; y++) for (let x = 0; x < across.size; x++) taken[down.at + y]![across.at + x] = 'covered';
      const cell = spanning(table.rows[r]!.cells[slot.ownerCol]!, down.size, across.size);
      const leftHeader = headed && r === 0 && rows[down.at]!.from > 0;
      taken[down.at]![across.at] = leftHeader ? { ...cell, tag: 'td' } : cell;
    }
  }

  const cellAt = (row: LaidLine, column: LaidLine): TableCell => {
    const slot = grid.slots[row.from]![column.from];
    const owner = slot ? table.rows[slot.ownerRow]!.cells[slot.ownerCol]! : undefined;
    const inHeader = headed && row.from === 0 && !row.copy;
    const tag = inHeader ? 'th' : !slot || !owner || (headed && slot.ownerRow === 0) ? 'td' : owner.tag;
    if (!owner || !slot?.origin) return { tag, runs: [], style: owner ? { ...owner.style } : {} };
    if (tag === owner.tag && slot.rowspan === 1 && slot.colspan === 1) return owner;
    return { ...spanning(owner, 1, 1), tag };
  };

  return {
    ...(axis === 'row' ? table : withWidths(table, laidWidths(table, grid.cols, lines))),
    rows: rows.map((row, y) => ({
      ...table.rows[row.from]!,
      cells: columns.flatMap((column, x) => {
        const placed = taken[y]![x];
        if (placed === 'covered') return [];
        return [placed ?? cellAt(row, column)];
      }),
    })),
  };
}

/** `lines` of the table in order, each once. */
function linesOf(table: TableNode, axis: TableAxis, lines: readonly number[]): number[] {
  const count = tableLineCount(table, axis);
  return [...new Set(lines)].filter((line) => Number.isInteger(line) && line >= 0 && line < count).sort((a, b) => a - b);
}

function scaledWidth(style: StyleMap, share: number): StyleMap {
  const width = /^(\d*\.?\d+)(px|%)$/.exec(style.width ?? '');
  return width ? { ...style, width: `${Math.round(Number(width[1]) * share * 100) / 100}${width[2]}` } : style;
}

/** How much of the table's width `lines` take up, 0 to 1. */
function shareOfWidth(table: TableNode, lines: readonly number[]): number {
  const columns = tableLineCount(table, 'column');
  const sizes = sizesOfColumns(table, columns)?.sizes ?? Array.from({ length: columns }, () => 1);
  const total = sizes.reduce((sum, size) => sum + size, 0);
  return total > 0 ? lines.reduce((sum, line) => sum + sizes[line]!, 0) / total : lines.length / columns;
}

/**
 * A table of only `lines` of `table`, as copied: without the table's id, and
 * for columns as wide as they are in it. Null when `lines` names none.
 * A merged cell keeps its text and spans what is left of it.
 */
export function takeTableLines(table: TableNode, axis: TableAxis, lines: readonly number[]): TableNode | null {
  const picked = linesOf(table, axis, lines);
  const taken = picked.length ? layOut(table, axis, picked.map((from) => ({ from }))) : null;
  if (!taken) return null;
  const { id: _id, origin: _origin, ...copy } = taken;
  return axis === 'row' ? copy : { ...copy, style: scaledWidth(copy.style, shareOfWidth(table, picked)) };
}

/**
 * `table` with a copy of `lines` after the last of them, and where the copies
 * are. The copies hold single cells: only the cells first merged stay merged.
 */
export function repeatTableLines(table: TableNode, axis: TableAxis, lines: readonly number[]): { table: TableNode; lines: number[] } {
  const picked = linesOf(table, axis, lines);
  const last = picked.at(-1);
  if (last === undefined) return { table, lines: [] };
  const order = everyLine(tableLineCount(table, axis));
  order.splice(last + 1, 0, ...picked.map((from) => ({ from, copy: true })));
  const repeated = layOut(table, axis, order);
  return repeated ? { table: repeated, lines: picked.map((_, i) => last + 1 + i) } : { table, lines: [] };
}

/**
 * `table` after `moves` (each from one place to another, in turn), looked at
 * as one change of order: the table itself when nothing moves or the order
 * they end in would pull a merged cell apart.
 */
export function reorderTableLines(table: TableNode, axis: TableAxis, moves: readonly (readonly [number, number])[]): TableNode {
  const order = everyLine(tableLineCount(table, axis));
  for (const [from, to] of moves) {
    const line = order[from];
    if (!line || !order[to]) continue;
    order.splice(from, 1);
    order.splice(to, 0, line);
  }
  if (order.every((line, i) => line.from === i)) return table;
  return layOut(table, axis, order) ?? table;
}

/** `table` without `lines` (at least one stays); a merged cell reaching past them gets shorter. */
export function removeTableLines(table: TableNode, axis: TableAxis, lines: readonly number[]): TableNode {
  const gone = new Set(lines);
  const kept = everyLine(tableLineCount(table, axis)).filter((line) => !gone.has(line.from));
  return kept.length ? (layOut(table, axis, kept) ?? table) : table;
}
