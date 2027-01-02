/** A style given to a whole element, carried on to what is set inside it: words with a size of their own, a table's cells. */

import {
  allRuns, cellStyle, firstCell, FONT_SIZE_RANGE, formatTableCells, includesCell, mapRuns, nodeAt, normalizeRuns, patchNodeStyle, pxValue, tableCellStyles, updateNodeAt,
  type CssProperty, type NodePath, type Run, type Slide, type SlideNode, type StyleMap, type StylePatch, type TableCell, type TableNode, type TableScope, type TextBlock, type WordsLook,
  type WordsLookProperty,
} from '@openartifactsai/slides-core';
import { withReadableWords } from './ink-colors.ts';
import { scaleLines } from './scale-content.ts';

const DEFAULT_SIZE = 32;
const TAG_SIZES: Readonly<Record<string, number>> = { h1: 96, h2: 64, h3: 44 };
const LONGEST_INDENT = 512;
/** The type a table and the words in its cells both set. */
const WORD_TYPE = ['font-family', 'font-size', 'line-height', 'letter-spacing', 'text-transform', 'text-shadow'] as const satisfies readonly (CssProperty & WordsLookProperty)[];

const pxOf = (value: string | undefined): number | null => {
  const px = /^([\d.]+)px$/.exec(value ?? '');
  return px ? Number(px[1]) : null;
};
const tenth = (n: number): number => Math.round(n * 10) / 10;
const sized = (size: number, factor: number): string => pxValue(Math.min(FONT_SIZE_RANGE.max, Math.max(FONT_SIZE_RANGE.min, tenth(size * factor))));

function resized<T extends StyleMap | WordsLook>(style: T, factor: number): T {
  const size = pxOf(style['font-size']);
  return size === null || factor === 1 ? style : { ...style, 'font-size': sized(size, factor) };
}

/** Runs with their own sizes times `factor` and the looks in `dropped` taken off. */
function retyped(runs: readonly Run[], factor: number, dropped: readonly WordsLookProperty[] = []): Run[] {
  return normalizeRuns(
    runs.map((run) => {
      if (!run.marks?.look) return run;
      const look = resized({ ...run.marks.look }, factor);
      for (const property of dropped) delete look[property];
      const { look: _look, ...marks } = run.marks;
      return { ...run, marks: Object.keys(look).length > 0 ? { ...marks, look } : marks };
    }),
  );
}

function retypedCell(cell: TableCell, factor: number, dropped: readonly WordsLookProperty[], lineHeight: boolean): TableCell {
  const style = resized({ ...cell.style }, factor);
  if (lineHeight) delete style['line-height'];
  const indent = pxOf(style['text-indent']);
  if (indent !== null && factor !== 1) style['text-indent'] = pxValue(Math.min(LONGEST_INDENT, tenth(indent * factor)));
  return { ...cell, ...(factor === 1 ? {} : scaleLines(cell, factor)), style, runs: retyped(cell.runs, factor, dropped) };
}

/**
 * `after`, the table `before` in another style: sizes, indents and spaces set in its cells keep their proportion to its
 * type, and words lose their own version of what changed. Words keep a size of their own where cells have styles.
 */
export function restyledTable(before: TableNode, after: TableNode, inherited = DEFAULT_SIZE): TableNode {
  const changed = WORD_TYPE.filter((property) => before.style[property] !== after.style[property]);
  if (changed.length === 0) return after;
  const factor = (pxOf(after.style['font-size']) ?? inherited) / (pxOf(before.style['font-size']) ?? inherited);
  const dropped = changed.filter((property) => property !== 'font-size' || !after.ownCells);
  return {
    ...after,
    rows: after.rows.map((row) => ({
      ...row,
      style: resized(row.style, factor),
      cells: row.cells.map((cell) => retypedCell(cell, factor, dropped, changed.includes('line-height'))),
    })),
  };
}

/** The size of the type in the picked cells: a cell's own where cells have styles, else the table's. Undefined when neither sets one. */
export function tableTypeSize(table: TableNode, scope: TableScope): number | undefined {
  const [row, column] = firstCell(scope);
  const style = table.ownCells && scope && table.rows[row]?.cells[column] ? cellStyle(table, row, column) : table.style;
  return pxOf(style['font-size']) ?? undefined;
}

/**
 * Sets the type of the picked cells, each from the size it has, where cells have styles; else that of the whole table.
 * Words with a size of their own keep their proportion to it. `inherited` is the size of a table that sets none.
 */
export function sizeTableType(table: TableNode, scope: TableScope, next: (size: number) => number, inherited = DEFAULT_SIZE): TableNode {
  if (!table.ownCells || !scope) {
    const size = pxOf(table.style['font-size']) ?? inherited;
    const wanted = next(size);
    return wanted === size ? table : restyledTable(table, { ...table, style: { ...table.style, 'font-size': pxValue(wanted) } }, inherited);
  }
  const resolve = tableCellStyles(table);
  let changed = false;
  const rows = table.rows.map((row, r) => ({
    ...row,
    cells: row.cells.map((cell, c) => {
      if (!includesCell(scope, r, c)) return cell;
      const size = pxOf(cellStyle(table, r, c, resolve)['font-size']) ?? inherited;
      const wanted = next(size);
      if (wanted === size) return cell;
      changed = true;
      const scaled = retypedCell(cell, wanted / size, [], false);
      return { ...scaled, style: { ...scaled.style, 'font-size': pxValue(wanted) } };
    }),
  }));
  return changed ? { ...table, rows } : table;
}

/** Takes the size of the picked cells off, each to that of the table. Words with a size of their own keep their proportion to it. */
export function cellsInTableSize(table: TableNode, scope: TableScope, inherited = DEFAULT_SIZE): TableNode {
  const plain = formatTableCells(table, scope, { 'font-size': undefined });
  const resolve = tableCellStyles(plain);
  const rows = plain.rows.map((row, r) => ({
    ...row,
    cells: row.cells.map((cell, c) => {
      const own = pxOf(table.rows[r]?.cells[c]?.style['font-size']);
      if (own === null || !includesCell(scope, r, c)) return cell;
      return retypedCell(cell, (pxOf(cellStyle(plain, r, c, resolve)['font-size']) ?? inherited) / own, [], false);
    }),
  }));
  return { ...plain, rows };
}

/** `after`, a change of `before`'s style, with what is set inside it in step. `inherited` is the size it has when it sets none. */
export function withTypeInside(before: SlideNode, after: SlideNode, inherited = DEFAULT_SIZE): SlideNode {
  if (before.kind === 'table' && after.kind === 'table') return restyledTable(before, after, inherited);
  if (before.kind === 'shape' && after.kind === 'shape') {
    if (!before.label || !after.label) return after;
    const label = withTypeInside(before.label, after.label, inherited);
    return label.kind === 'text' ? { ...after, label } : after;
  }
  if (before.kind !== after.kind || (before.kind !== 'text' && before.kind !== 'list' && before.kind !== 'textbox')) return after;
  const own = (before.kind === 'text' && TAG_SIZES[before.tag]) || inherited;
  const factor = (pxOf(after.style['font-size']) ?? own) / (pxOf(before.style['font-size']) ?? own);
  const dropped = before.style['text-shadow'] === after.style['text-shadow'] ? [] : (['text-shadow'] as const);
  if (factor === 1 && dropped.length === 0) return after;
  const again = mapRuns(after, (runs) => retyped(runs, factor, dropped));
  if (again.kind !== 'textbox') return again;
  return { ...again, blocks: again.blocks.map((block): TextBlock => ({ ...block, style: resized(block.style, factor) })) };
}

function sizeAround(slide: Slide, path: NodePath): number {
  for (let depth = path.length - 1; depth >= 0; depth--) {
    const size = pxOf((depth ? nodeAt(slide, path.slice(0, depth)) : slide)?.style['font-size']);
    if (size !== null) return size;
  }
  return DEFAULT_SIZE;
}

/** Whether a node still is what it was in `before`, but for the properties in `patch` and what follows from them. */
function onlyRestyled(before: SlideNode, node: SlideNode, patch: StylePatch): boolean {
  const rest = ({ style, ...others }: SlideNode): string =>
    JSON.stringify([others.kind, others.id, Object.entries(style).filter(([property]) => !(property in patch)).sort()]);
  return rest(before) === rest(node) && allRuns(before).map((run) => run.text).join('') === allRuns(node).map((run) => run.text).join('');
}

/**
 * Gives the element at `path`, or the slide itself, a style, and what is inside it the type and ink that go with it.
 * `start` is the slide as it was before the drag this is a step of: sizes come from there, and do not wear off on the way.
 */
export function patchWholeStyle(slide: Slide, path: NodePath, patch: StylePatch, start: Slide = slide): Slide {
  if (path.length === 0) {
    const next = patchNodeStyle(slide, path, patch);
    return 'background' in patch && !('color' in patch) ? withReadableWords(next, start) : next;
  }
  const node = nodeAt(slide, path);
  if (!node || !WORD_TYPE.some((property) => property in patch)) return patchNodeStyle(slide, path, patch);
  const first = nodeAt(start, path);
  const before = first && onlyRestyled(first, node, patch) ? first : node;
  const next = patchNodeStyle(before === node ? slide : updateNodeAt(slide, path, () => before), path, patch);
  return updateNodeAt(next, path, (after) => withTypeInside(before, after, sizeAround(start, path)));
}
