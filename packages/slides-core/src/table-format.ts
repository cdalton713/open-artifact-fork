import { composite, contrastRatio, luminance, toRgba, type Rgba } from './css/color.ts';
import { plainFill } from './css/values.ts';
import { hasHeaderRow, patchStyle, type StylePatch } from './edit.ts';
import { hasPickedHighlight, highlightInInk, isHighlighted, keepHighlightedInk, withHighlight, withoutHighlight } from './highlight.ts';
import type { Marks, Run, StyleMap, TableCell, TableNode } from './model.ts';
import { stepMergedTableCell } from './table-spans.ts';
import { hasMark, normalizeRuns, withUnderline } from './text.ts';
import { boldWeight, markedWeight, withoutWeight } from './weight-marks.ts';

export type TableScope =
  | { axis: 'row' | 'col'; lines: readonly number[] }
  | { cell: readonly [number, number] }
  | null;

export type TableMark = 'b' | 'i' | 'u';

export function includesCell(scope: TableScope, row: number, column: number): boolean {
  if (!scope) return true;
  if ('cell' in scope) return scope.cell[0] === row && scope.cell[1] === column;
  return scope.lines.includes(scope.axis === 'row' ? row : column);
}

/** The first cell picked; the first of the table when all of it is. */
export function firstCell(scope: TableScope): readonly [row: number, column: number] {
  if (!scope) return [0, 0];
  if ('cell' in scope) return scope.cell;
  return scope.axis === 'row' ? [scope.lines[0] ?? 0, 0] : [0, scope.lines[0] ?? 0];
}

/** Compute shared padding and column alignments once, without filling the source with repeated attributes. */
export function tableCellStyles(table: TableNode) {
  if (table.ownCells) {
    return (row: number, column: number): StyleMap => {
      const line = table.rows[row]!;
      const cell = line.cells[column]!;
      const style = { ...cell.style };
      if (cell.tag === 'th' && line.style['font-weight']) style['font-weight'] ??= line.style['font-weight'];
      return style;
    };
  }
  const align: (string | undefined)[] = [];
  let padding: string | undefined;
  for (const row of table.rows) {
    row.cells.forEach(({ style }, column) => {
      align[column] ??= style['text-align'];
      padding ??= style.padding;
    });
  }
  return (row: number, column: number): StyleMap => {
    const line = table.rows[row]!;
    const cell = line.cells[column]!;
    const style = { ...cell.style };
    if (align[column]) style['text-align'] ??= align[column];
    if (padding) style.padding ??= padding;
    // The built-in header weight on a th otherwise hides an explicit row weight.
    if (cell.tag === 'th' && line.style['font-weight']) style['font-weight'] ??= line.style['font-weight'];
    return style;
  };
}

export function cellStyle(table: TableNode, row: number, column: number, resolve = tableCellStyles(table)) {
  const line = table.rows[row]!;
  const cell = line.cells[column]!;
  return { ...table.style, ...(cell.tag === 'th' ? { 'font-weight': '600' } : {}), ...line.style, ...resolve(row, column) };
}

export function tableMarkActive(table: TableNode, scope: TableScope, mark: TableMark): boolean {
  let any = false;
  const resolve = tableCellStyles(table);
  for (const [r, row] of table.rows.entries()) {
    for (const [c, cell] of row.cells.entries()) {
      if (!includesCell(scope, r, c)) continue;
      const style = cellStyle(table, r, c, resolve);
      const weight = Number(style['font-weight'] ?? 400);
      const bold = weight >= 600;
      const italic = style['font-style'] === 'italic';
      const words = cell.runs.filter(run => run.text.trim());
      if (!words.length) {
        if (mark === 'u' || !(mark === 'b' ? bold : italic)) continue;
        any = true;
      }
      for (const run of words) {
        any = true;
        if (mark === 'b' ? markedWeight(run.marks, weight) >= 600 : hasMark(run.marks, mark)) continue;
        if (mark === 'i' && italic) continue;
        return false;
      }
    }
  }
  return any;
}

function recolor(cell: TableCell, patch: StylePatch, underline?: boolean): Run[] {
  const changes = (run: Run) => {
    let marks: Marks = 'font-weight' in patch ? withoutWeight(run.marks ?? {}) : { ...run.marks };
    if ('font-style' in patch) delete marks.i;
    if ('color' in patch) {
      if (!hasPickedHighlight(marks)) delete marks.color;
      else if (patch.color) marks = highlightInInk(marks, patch.color);
    }
    return { text: run.text, marks: underline === undefined ? marks : withUnderline(marks, underline) };
  };
  return normalizeRuns(cell.runs.map(changes));
}

export function formatTableCells(table: TableNode, scope: TableScope, patch: StylePatch, underline?: boolean): TableNode {
  const rows = table.rows.map((row, r) => {
    let changed = false;
    const cells = row.cells.map((cell, c) => {
      if (!includesCell(scope, r, c)) return cell;
      changed = true;
      const style = patchStyle(cell.style, patch);
      return { ...cell, style, runs: recolor(cell, patch, underline) };
    });
    return changed ? { ...row, cells } : row;
  });
  return { ...table, rows };
}

export function toggleTableMark(table: TableNode, scope: TableScope, key: TableMark): TableNode {
  const on = !tableMarkActive(table, scope, key);
  if (key === 'u') return formatTableCells(table, scope, {}, on);
  return formatTableCells(table, scope, key === 'b' ? { 'font-weight': String(boldWeight(on ? 400 : 700, Number(table.style['font-weight'] ?? 400), on)) } : { 'font-style': on ? 'italic' : 'normal' });
}

/** The slide a table is on: the color its text has by default, and the background when that is one color. */
export interface TablePage {
  ink: string;
  ground?: string;
}

/** Changes the marks of the words in the picked cells. */
export function changeTableWords(table: TableNode, scope: TableScope, change: (marks: Marks | undefined, row: number, column: number) => Marks | undefined): TableNode {
  const rows = table.rows.map((row, r) => {
    let changed = false;
    const cells = row.cells.map((cell, c) => {
      if (!cell.runs.length || !includesCell(scope, r, c)) return cell;
      changed = true;
      return { ...cell, runs: normalizeRuns(cell.runs.map((run) => ({ text: run.text, marks: change(run.marks, r, c) }))) };
    });
    return changed ? { ...row, cells } : row;
  });
  return { ...table, rows };
}

/** The runs with words in the picked cells. */
export function tableWords(table: TableNode, scope: TableScope): Run[] {
  return table.rows.flatMap((row, r) => row.cells.flatMap((cell, c) => (includesCell(scope, r, c) ? cell.runs.filter((run) => run.text.trim()) : [])));
}

/** Whether all the words in the picked cells stand on a highlight; false when there are none. */
export function tableIsHighlighted(table: TableNode, scope: TableScope): boolean {
  const words = tableWords(table, scope);
  return words.length > 0 && words.every((run) => run.marks?.look?.background);
}

/** Raises or lowers the words of the picked cells, or puts them back on the line when all of them are. */
export function toggleTableScript(table: TableNode, scope: TableScope, kind: 'sup' | 'sub'): TableNode {
  const words = tableWords(table, scope);
  const on = !words.length || !words.every((run) => hasMark(run.marks, kind));
  return changeTableWords(table, scope, (marks) => {
    const { sup: _sup, sub: _sub, ...rest } = marks ?? {};
    return on ? { ...rest, ...(kind === 'sup' ? { sup: true } : { sub: true }) } : rest;
  });
}

const struckWhole = (table: TableNode): boolean => Boolean(table.style['text-decoration']?.includes('line-through'));

/** Whether all the words in the picked cells are struck through, each or with the whole table; false when there are none. */
export function tableIsStruck(table: TableNode, scope: TableScope): boolean {
  const words = tableWords(table, scope);
  return words.length > 0 && (struckWhole(table) || words.every((run) => run.marks?.look?.['text-decoration-line'] === 'line-through'));
}

function withStrike(marks: Marks | undefined, on: boolean): Marks {
  const { 'text-decoration-line': _line, ...look } = marks?.look ?? {};
  return { ...marks, look: on ? { ...look, 'text-decoration-line': 'line-through' } : look };
}

/** Strikes the words of the picked cells through, or stops. The other cells keep the line a table has as a whole. */
export function strikeTableWords(table: TableNode, scope: TableScope, on: boolean): TableNode {
  const whole = struckWhole(table);
  if ((whole && on) || !tableWords(table, scope).length) return table;
  const spread = whole
    ? changeTableWords({ ...table, style: patchStyle(table.style, { 'text-decoration': undefined }) }, null, (marks) => withStrike(marks, true))
    : table;
  return changeTableWords(spread, scope, (marks) => withStrike(marks, on));
}

/** What the words of a cell stand on: its fills over the page, or undefined when that is no one color. */
export function cellGround(table: TableNode, row: number, column: number, page: string | undefined): Rgba | undefined {
  let ground = page === undefined ? null : toRgba(page);
  for (const fill of [table.style, table.rows[row]?.style, table.rows[row]?.cells[column]?.style]) {
    if (!fill?.background || fill.background === 'none') continue;
    const over = toRgba(plainFill(fill.background) ?? '');
    if (!over) ground = null;
    else ground = ground ? composite(over, ground) : over;
  }
  return ground && ground.a >= 0.5 ? ground : undefined;
}

/** Highlights the words of the picked cells, each cell for its own text color, or takes the highlight off: when they all have one, unless told. */
export function toggleTableHighlight(table: TableNode, scope: TableScope, page: TablePage, on = !tableIsHighlighted(table, scope)): TableNode {
  const resolve = tableCellStyles(table);
  return changeTableWords(table, scope, (marks, r, c) => {
    const ink = cellStyle(table, r, c, resolve).color ?? page.ink;
    return on ? withHighlight(marks, ink) : withoutHighlight(marks, ink, cellGround(table, r, c, page.ground));
  });
}

/** Whether a cell is a list, or its first line has a marker of its own. */
export function isListedCell(cell: TableCell): boolean {
  const type = cell.style['list-style-type'];
  return (type !== undefined && type !== 'none') || cell.lineLooks?.[0]?.type !== undefined;
}

/** A cell that was a list as plain words: no markers, no room kept for them, no looks of its lines. */
export function unlistedCell(cell: TableCell): TableCell {
  const { lineLooks: _looks, ...rest } = cell;
  return { ...rest, style: patchStyle(cell.style, { 'list-style-type': undefined, 'list-style-position': undefined, 'text-indent': undefined }) };
}

/** Changes one cell of a table. */
export function changeTableCell(table: TableNode, [row, column]: readonly [number, number], change: (cell: TableCell) => TableCell): TableNode {
  const cell = table.rows[row]?.cells[column];
  const next = cell && change(cell);
  if (!next || next === cell) return table;
  return { ...table, rows: table.rows.map((line, r) => (r === row ? { ...line, cells: line.cells.map((old, c) => (c === column ? next : old)) } : line)) };
}

const PLAIN_CELL: StylePatch = { 'font-weight': undefined, 'font-style': undefined };
const PLAIN_TABLE: StylePatch = { ...PLAIN_CELL, 'text-decoration': undefined, 'text-transform': undefined, background: undefined };

/** Plain words in the picked cells: only links and formulas stay, in the weight and slant a cell has by itself. */
export function clearTableFormat(table: TableNode, scope: TableScope): TableNode {
  const plain = formatTableCells(scope ? table : { ...table, style: patchStyle(table.style, PLAIN_TABLE) }, scope, PLAIN_CELL);
  return changeTableWords(plain, scope, (marks) => ({ href: marks?.href, plainLink: marks?.plainLink, math: marks?.math }));
}

/** Alignment belongs to the column unless the table uses per-cell styling (`data-cells`). */
export function alignTableColumns(table: TableNode, scope: TableScope, value?: string): TableNode {
  if (table.ownCells && scope && 'cell' in scope) {
    return formatTableCells(table, scope, { 'text-align': value });
  }
  const columns = scope && 'cell' in scope ? { axis: 'col' as const, lines: [scope.cell[1]] } : scope?.axis === 'col' ? scope : null;
  return formatTableCells(table, columns, { 'text-align': value });
}

function readableInk(ink: string | undefined, fill: string | undefined, page: string): string | undefined {
  const back = toRgba(fill ?? '');
  if (!back) return ink;
  const flat = composite(back, toRgba(page) ?? toRgba('#fff')!);
  if (contrastRatio(toRgba(ink ?? '') ?? toRgba('#111')!, flat) >= 4.5) return ink;
  return luminance(flat) < 0.18 ? '#ffffff' : '#000000';
}

/** Applying a column color keeps the header's separate band. Highlighted words keep the color they are drawn in. */
export function fillTableCells(table: TableNode, scope: TableScope, color?: string, canvas = '#ffffff', pageInk = '#000000'): TableNode {
  const header = hasHeaderRow(table);
  const wholeRow = !scope || ('axis' in scope && scope.axis === 'row');
  const rows = table.rows.map((row, r) => {
    if (scope && 'axis' in scope && scope.axis === 'col' && r === 0 && header) return row;
    if (wholeRow && !includesCell(scope, r, 0)) return row;
    const style = wholeRow ? patchStyle(row.style, { background: color }) : row.style;
    const cells = row.cells.map((cell, c) => {
      if (!includesCell(scope, r, c)) return cell;
      const background = wholeRow ? undefined : color;
      const ink = cell.style.color ?? table.style.color;
      const ground = background ?? style.background ?? table.style.background;
      const readable = readableInk(ink, ground, canvas);
      const next = patchStyle(cell.style, { background });
      if (ink !== readable) next.color = readable;
      const drawn = cell.style.color ?? row.style.color ?? table.style.color ?? pageInk;
      const runs = cell.runs.map(run => {
        if (isHighlighted(run.marks)) return { ...run, marks: keepHighlightedInk(run.marks, drawn) };
        if (!run.marks?.color) return run;
        const adjusted = readableInk(run.marks.color, ground, canvas);
        return adjusted === run.marks.color ? run : { ...run, marks: { ...run.marks, color: adjusted } };
      });
      return { ...cell, style: next, runs: normalizeRuns(runs) };
    });
    return { ...row, style, cells };
  });
  return { ...table, rows };
}

export function stepTableCell(
  table: TableNode,
  [row, col]: readonly [number, number],
  key: 'Enter' | 'Tab' | 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight',
  back: boolean,
): readonly [number, number] | null {
  const hasMerges = table.rows.some((r) => r.cells.some((c) => (c.colspan ?? 1) > 1 || (c.rowspan ?? 1) > 1 || c.covered));
  if (hasMerges || key.startsWith('Arrow')) {
    const dir =
      key === 'Tab'
        ? back
          ? 'prev'
          : 'next'
        : key === 'Enter'
          ? back
            ? 'up'
            : 'down'
          : key === 'ArrowUp'
            ? 'up'
            : key === 'ArrowDown'
              ? 'down'
              : key === 'ArrowLeft'
                ? 'left'
                : 'right';
    const next = stepMergedTableCell(table, { row, col }, dir);
    return next ? [next.row, next.col] : null;
  }
  const width = table.rows[0]?.cells.length ?? 0;
  const next = row * width + col + (back ? -1 : 1) * (key === 'Enter' ? width : 1);
  if (!width || next < 0 || next >= table.rows.length * width) return null;
  return [Math.floor(next / width), next % width];
}
