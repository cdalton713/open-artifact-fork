/**
 * The row and column handles of a selected table: their words, which lines a
 * Shift- or Cmd-click picks, where on the table a point falls, and what the
 * picked lines copy as.
 */

import { uiFormat, uiText } from '../i18n/locale.ts';
import {
  buildTableSpanGrid, gatherMoves, reorderTableLines, tableLineCount, takeTableLines, visualBoxOfCell, type TableMove, type TableNode,
} from '@openartifactsai/slides-core';
import { cellAfterChange, type TableChange } from './cell-reentry.ts';
import { copyText, tableMarkup } from './table-paste.ts';

export type LineAxis = 'row' | 'column';

/** The line commands of a handle's menu, in menu order. */
export const LINE_COMMANDS = {
  row: ['row-above', 'row-below', 'row-delete'],
  column: ['column-left', 'column-right', 'column-delete'],
} as const;
export type LineCommand = (typeof LINE_COMMANDS)[LineAxis][number];

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function noun(row: boolean, n: number): string {
  return row ? count(n, 'row', 'rows') : count(n, 'column', 'columns');
}

/** What the handles, their menus and their announcements say. */
export const lineWords = {
  name: (row: boolean): string => (row ? uiText('Row options') : uiText('Column options')),
  tip: (row: boolean, movable: boolean): string =>
    !movable ? uiText('Click for row options') : row ? uiText('Click for row options \u00b7 drag to move') : uiText('Click for column options \u00b7 drag to move'),
  moved: (row: boolean): string => (row ? uiText('Row moved') : uiText('Column moved')),
  movedSeveral: (row: boolean, n: number): string => uiFormat`${noun(row, n)} moved`,
  remove: (row: boolean, n: number): string => uiFormat`Delete ${noun(row, n)}`,
  chosen: (row: boolean, n: number): string => uiFormat`${noun(row, n)} selected`,
  removed: (row: boolean, n: number): string => uiFormat`${noun(row, n)} deleted`,
  removedOne: (row: boolean): string => (row ? uiText('Row deleted') : uiText('Column deleted')),
  added: (row: boolean): string => (row ? uiText('Row added') : uiText('Column added')),
  header: uiText('Header row'),
  headerNow: (on: boolean): string => (on ? uiText('Header row on') : uiText('Header row off')),
  move: uiText('Move'),
  moveTo: { up: uiText('Row up'), down: uiText('Row down'), left: uiText('Column left'), right: uiText('Column right') } satisfies Record<TableMove, string>,
  table: uiText('Table'),
  command: {
    'row-above': uiText('Insert row above'),
    'row-below': uiText('Insert row below'),
    'row-delete': uiText('Delete row'),
    'column-left': uiText('Insert column left'),
    'column-right': uiText('Insert column right'),
    'column-delete': uiText('Delete column'),
  } satisfies Record<LineCommand, string>,
};

/** Lines picked on one axis, and the line a Shift-click extends from. */
export interface LinePick {
  axis: LineAxis;
  lines: number[];
  anchor: number;
}

/**
 * The pick after a Shift-click (`range`: every line from the anchor) or a
 * Cmd-click (adds the line, or drops it when picked) on `line`. A pick on the
 * other axis starts over, from the cell being typed in when there is one.
 */
export function pickLine(pick: LinePick | null, axis: LineAxis, line: number, range: boolean, typed?: number): LinePick {
  const same = pick?.axis === axis && pick.lines.length > 0 ? pick : null;
  const from = same ?? (typed === undefined ? null : { lines: [typed], anchor: typed });
  if (range) {
    const anchor = from?.anchor ?? line;
    const lines = Array.from({ length: Math.abs(line - anchor) + 1 }, (_, i) => Math.min(line, anchor) + i);
    return { axis, lines, anchor };
  }
  const others = from?.lines.filter((l) => l !== line) ?? [];
  const lines = same?.lines.includes(line) ? others : [...others, line].sort((a, b) => a - b);
  return { axis, lines, anchor: line };
}

/** The line whose span holds `offset`, from the lines' edges (first edge to last); the nearest end line outside. */
export function lineAt(edges: readonly number[], offset: number): number {
  for (let i = 0; i < edges.length - 1; i++) if (offset < edges[i + 1]!) return i;
  return Math.max(0, edges.length - 2);
}

/** The edge nearest `offset`. */
export function nearestEdge(edges: readonly number[], offset: number): number {
  return edges.reduce((best, edge, i) => (Math.abs(edge - offset) < Math.abs(edges[best]! - offset) ? i : best), 0);
}

/** Picked lines as runs of neighbours, [first, last]. */
export function lineRuns(lines: readonly number[]): [number, number][] {
  const sorted = [...lines].sort((a, b) => a - b);
  const runs: [number, number][] = [];
  for (const line of sorted) {
    const last = runs[runs.length - 1];
    if (last && line === last[1] + 1) last[1] = line;
    else runs.push([line, line]);
  }
  return runs;
}

/** Whether `lines` are some of the table's rows or columns but not all: with every one picked it is the table that is. */
export function picksPart(table: TableNode, axis: LineAxis, lines: readonly number[]): boolean {
  return lines.length > 0 && lines.length < tableLineCount(table, axis);
}

/** What copying picked rows or columns puts on the clipboard. */
export interface CopiedLines {
  /** A table holding only them. */
  table: TableNode;
  /** Its cells, tabs between them and a line for each row. */
  text: string;
  /** Its `<table>`, for other apps. */
  markup: string;
}

/** Picked rows or columns as copied; null when none of the table or all of it is picked. */
export function copyLines(table: TableNode, axis: LineAxis, lines: readonly number[], rtl: boolean): CopiedLines | null {
  const part = picksPart(table, axis, lines) ? takeTableLines(table, axis, lines) : null;
  return part && { table: part, text: copyText(part), markup: tableMarkup(part, rtl) };
}

/** The moves that gather `lines` at the edge before line `edge`: none when they are there, or a merged cell would come apart. */
export function lineMoves(table: TableNode, axis: LineAxis, lines: readonly number[], edge: number): [number, number][] {
  const moves = gatherMoves(lines, edge);
  return reorderTableLines(table, axis, moves) === table ? [] : moves;
}

/** Names a table as its lines were picked in it: another slide, place or size is another table. */
export function tableStamp(slideId: string, path: readonly number[], table: TableNode): string {
  return `${slideId}:${path.join('.')}:${table.rows.length}x${tableLineCount(table, 'column')}`;
}

/** Where a cell, named by its place among its row's cells, lies on the table's grid. */
export function cellBox(table: TableNode, cell: readonly [number, number]): { row: number; col: number; rowspan: number; colspan: number } {
  return visualBoxOfCell(buildTableSpanGrid(table), cell[0], cell[1]) ?? { row: cell[0], col: cell[1], rowspan: 1, colspan: 1 };
}

/** The cell of `after` holding what `cell` of `before` held, once `change` happened at line `at` (see `cellAfterChange`). */
export function cellAfterLineChange(before: TableNode, after: TableNode, cell: readonly [number, number], change: TableChange, at: number | undefined): [number, number] {
  const box = cellBox(before, cell);
  const grid = buildTableSpanGrid(after);
  const [row, column] = cellAfterChange([box.row, box.col], change, at, { rows: grid.rows, columns: grid.cols });
  const slot = grid.slots[row]?.[column];
  return slot ? [slot.ownerRow, slot.ownerCol] : [row, column];
}

/** A cell that begins or ends at an edge between two lines. */
export interface EdgeCell {
  cell: [number, number];
  side: 'start' | 'end';
}

/** For each edge, the first to the last, a cell to measure it by; undefined where merged cells reach over all of it. */
export function edgeCells(table: TableNode, axis: LineAxis): (EdgeCell | undefined)[] {
  const grid = buildTableSpanGrid(table);
  const [count, across] = axis === 'row' ? [grid.rows, grid.cols] : [grid.cols, grid.rows];
  const slot = (line: number, i: number) => (axis === 'row' ? grid.slots[line]?.[i] : grid.slots[i]?.[line]);
  return Array.from({ length: count + 1 }, (_, edge) => {
    for (let i = 0; i < across; i++) {
      const before = slot(edge - 1, i);
      const after = slot(edge, i);
      if (after && (after.ownerRow !== before?.ownerRow || after.ownerCol !== before.ownerCol)) return { cell: [after.ownerRow, after.ownerCol], side: 'start' };
      if (before && !after) return { cell: [before.ownerRow, before.ownerCol], side: 'end' };
    }
    return undefined;
  });
}

/** Edges with the missing ones spread evenly between their neighbours; null without the first or the last. */
export function spreadEdges(edges: readonly (number | undefined)[]): number[] | null {
  if (edges[0] === undefined || edges.at(-1) === undefined) return null;
  const out: number[] = [];
  for (const [i, edge] of edges.entries()) {
    const next = edges.findIndex((later, j) => j >= i && later !== undefined);
    const last = out[i - 1] ?? 0;
    out.push(edge ?? last + (edges[next]! - last) / (next - i + 1));
  }
  return out;
}
