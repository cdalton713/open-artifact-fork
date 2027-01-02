import {
  buildTableSpanGrid, composite, contrastRatio, countSlideCells, hasHeaderRow, LIMITS, normalizeRuns, parseHtml, plainRuns, resizeTable, runsLength, slideBodyBytes, slideTooLarge, tableColumns, toRgba,
  unmergeTableCell, updateNodeAt, visualBoxOfCell, walkNodes,
  type NodePath, type Run, type Slide, type SlideNode, type TableCell, type TableNode, type WordsLook,
} from '@openartifactsai/slides-core';
import { uiText } from '../i18n/locale.ts';
import { raiseDigits } from './raised-digits.ts';
import { cellWords, elementsIn, holdsTable, isTabbedList, rowsBeside, saysAsMuch, tabbedRows, tableBeside } from './table-paste.ts';

/** Pasting copied cells over the cells of a table. */

/** A copied table, whose cells bring their marks, or only the words of cells from elsewhere. */
export type PastedCells = { table: TableNode } | { rows: string[][] };

/** A cell by its place on the table's grid, where a merged cell takes several. */
export interface GridPlace {
  row: number;
  column: number;
}

const isWithin = (rows: number, columns: number): boolean => rows <= LIMITS.tableRows && columns <= LIMITS.tableColumns;

/** Whether a copied table is read whole: nothing in it is over a limit. */
const isWhole = (table: TableNode): boolean =>
  isWithin(table.rows.length, buildTableSpanGrid(table).cols) &&
  table.rows.reduce((sum, row) => sum + row.cells.length, 0) <= LIMITS.slideCells &&
  table.rows.every((row) => row.cells.every((cell) => runsLength(cell.runs) <= LIMITS.textChars));

const wordsIn = (text: string): string[] => raiseDigits(text.toUpperCase()).split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word));

/** Whether `cells` have every word of `text`, in its order. */
function holdsAll(cells: readonly string[], text: string): boolean {
  const said = wordsIn(cells.join(' '));
  let at = 0;
  return wordsIn(text).every((word) => (at = said.indexOf(word, at) + 1) > 0);
}

/** The column the last cell of the copied table starts in. */
function lastCellColumn(html: string): number {
  const takenUntil: number[] = [];
  let last = -1;
  elementsIn(parseHtml(html)).filter((el) => el.tag === 'tr').forEach((line, r) => {
    let column = 0;
    last = -1;
    for (const cell of elementsIn(line.children).filter((el) => el.tag === 'td' || el.tag === 'th')) {
      while ((takenUntil[column] ?? 0) > r) column++;
      last = column;
      const span = (name: string): number => Math.min(LIMITS.tableRows, Number(cell.attrs.find((attr) => attr.name === name)?.value) || 1);
      for (const end = column + span('colspan'); column < end; column++) takenUntil[column] = r + span('rowspan');
    }
  });
  return last;
}

/**
 * The words of a table's cells when they are cells to fill although the text doesn't say so with tabs: one column, or
 * cells of several lines that hold all the text does. A selection that ends inside a row is words.
 */
function cellsOfMarkup(html: string, words: string[][], text: string): string[][] | undefined {
  const columns = words[0]?.length ?? 0;
  if (columns === 1) return words.length > 1 && words.some(([cell]) => cell) ? words : undefined;
  const cells = words.flat();
  if (cells.filter(Boolean).length < 2 || !cells.some((cell) => cell.includes('\n')) || lastCellColumn(html) !== columns - 1) return undefined;
  return holdsAll(cells, text) ? words : undefined;
}

/** A web page's selection can carry empty cells before and after the ones it covers. */
function withoutUnselected(rows: string[][], html: string): string[][] | undefined {
  const isRow = rows.length === 1;
  if (!html.includes('Apple-interchange-newline') || (!isRow && rows[0]?.length !== 1)) return rows;
  const cells = rows.flat();
  const startsBefore = html.split('</table')[0]!.includes('Apple-interchange-newline');
  const first = startsBefore ? cells.findIndex((cell) => cell !== '') : 0;
  const kept = cells.slice(first, cells.findLastIndex((cell) => cell !== '') + 1);
  if (kept.length < 2) return undefined;
  return isRow ? [kept] : kept.map((cell) => [cell]);
}

/** The guard a copied cell gets in front of what a spreadsheet would run. */
const withoutGuard = (cell: string): string => (cell.startsWith("'") && /^[\s"]*[=+@-]/.test(cell.slice(1)) ? cell.slice(1) : cell);

/**
 * The cells a paste over a table's cells fills, or undefined when the clipboard holds words. `own`: the objects copied
 * out of a deck.
 */
export function cellsOfPaste(own: readonly SlideNode[] | undefined, text: string, html: string): PastedCells | 'over' | undefined {
  const [table] = own ?? [];
  if (own?.length === 1 && table?.kind === 'table' && isWhole(table)) return { table };
  if (!holdsTable(html)) {
    const rows = tabbedRows(text);
    return rows && rows.length > 1 && rows.some((row) => row[0] !== '') && !isTabbedList(rows) ? { rows } : undefined;
  }
  const beside = tableBeside(text, html);
  if (beside === 'over') return beside;
  const words = beside && cellWords(beside);
  const marked = words && cellsOfMarkup(html, words, text);
  if (own) {
    const rows = tabbedRows(text) ?? marked;
    return rows && { rows: rows.map((row) => row.map(withoutGuard)) };
  }
  const beyond = words?.some((row) => row.some((cell) => cell.includes('\n')));
  const tabbed = rowsBeside(text, beside)?.map((row, r) => row.map((cell, c) => {
    const said = words?.[r]?.[c];
    return said !== undefined && saysAsMuch(said, cell) ? said : cell;
  }));
  const rows = tabbed ?? marked ?? (beyond ? undefined : tabbedRows(text));
  const kept = rows && withoutUnselected(rows, html);
  return kept && { rows: kept };
}

/** `table` with a cell for every place on its grid, so rows and columns count alike. */
function squared(table: TableNode): TableNode {
  if (!table.rows.some((row) => row.cells.some((cell) => cell.covered || (cell.colspan ?? 1) > 1 || (cell.rowspan ?? 1) > 1))) return table;
  const grid = buildTableSpanGrid(table);
  return {
    ...table,
    rows: table.rows.map((row, r) => ({
      ...row,
      cells: Array.from({ length: grid.cols }, (_, c): TableCell => {
        const slot = grid.slots[r]![c];
        if (slot?.origin) return table.rows[slot.ownerRow]!.cells[slot.ownerCol]!;
        return { tag: row.cells[0]?.tag ?? 'td', runs: [], style: {}, ...(slot && { covered: true as const }) };
      }),
    })),
  };
}

/** Where a cell is on the grid of its table. */
export function gridPlace(table: TableNode, [row, column]: readonly [number, number]): GridPlace {
  const box = visualBoxOfCell(buildTableSpanGrid(table), row, column);
  return box ? { row: box.row, column: box.col } : { row, column };
}

/** Which cell of its row takes a place on the grid. */
export function cellAtPlace(table: TableNode, { row, column }: GridPlace): readonly [number, number] {
  const slot = buildTableSpanGrid(table).slots[row]?.[column];
  return slot ? [slot.ownerRow, slot.ownerCol] : [row, column];
}

const PROPERTY = { b: 'font-weight', i: 'font-style' } as const;
const LETTERING = ['font-family', 'letter-spacing', 'text-transform'] as const;

interface CellLook {
  written: boolean;
  /** Whether all its words are bold (italic), and whether the cell itself says so. */
  b: boolean;
  i: boolean;
  own: { b: boolean; i: boolean };
  /** The font, spacing and case all its words share. */
  lettering: WordsLook;
}

const plainText = (runs: readonly Run[]): string => runs.map((run) => run.text).join('');

function lookOf(cell: TableCell): CellLook {
  const [first, ...rest] = cell.runs.filter((run) => run.text.trim() !== '').map((run) => run.marks ?? {});
  const all = (test: (marks: NonNullable<Run['marks']>) => boolean): boolean => first !== undefined && [first, ...rest].every(test);
  const shared = LETTERING.filter((name) => first?.look?.[name] !== undefined && all((marks) => marks.look?.[name] === first.look?.[name]));
  return {
    written: first !== undefined,
    b: all((marks) => marks.b === true),
    i: all((marks) => marks.i === true),
    own: { b: cell.style[PROPERTY.b] !== undefined, i: cell.style[PROPERTY.i] !== undefined },
    lettering: Object.fromEntries(shared.map((name) => [name, first!.look![name]])),
  };
}

/**
 * How words without a look of their own go into the cells of `table`: as the words the cell had, else as the rest of
 * its column. Rows that are bold all across say nothing about a column, and a header cell takes only the lettering of
 * its row.
 */
function marksByCell(table: TableNode): (row: number, column: number) => Run['marks'] {
  const looks = table.rows.map((row) => row.cells.map(lookOf));
  const header = hasHeaderRow(table) ? 0 : -1;
  const across = looks.map((row) => ({ b: row.every((cell) => !cell.written || cell.own.b || cell.b), i: row.every((cell) => !cell.written || cell.own.i || cell.i) }));
  const body = looks.map((_, r) => r).filter((r) => r !== header && looks[r]!.some((cell) => cell.written));
  return (row, column) => {
    const cell = looks[row]![column]!;
    const others = body.filter((r) => r !== row);
    const written = others.filter((r) => looks[r]![column]?.written);
    const takes = (slant: 'b' | 'i'): boolean =>
      !cell.own[slant] &&
      (cell.written
        ? cell[slant]
        : row !== header && written.length * 2 >= others.length && written.every((r) => looks[r]![column]![slant]) && written.some((r) => !across[r]![slant]));
    const like = cell.written ? [cell] : row === header ? looks[row]!.filter((other) => other.written) : written.map((r) => looks[r]![column]!);
    const [first] = like;
    const alike = first && Object.keys(first.lettering).length > 0 && like.every((other) => LETTERING.every((name) => other.lettering[name] === first.lettering[name]));
    return { ...(takes('b') && { b: true as const }), ...(takes('i') && { i: true as const }), ...(alike && { look: first.lettering }) };
  };
}

const READS = { text: 4.5, large: 3 };

/** The color `cell` needs where the table's text doesn't show on the fill of its row: that of the row's other words when they share one. */
function inkInRow(table: TableNode, fill: string | undefined, cells: readonly TableCell[], cell: TableCell, ink: string): string | undefined {
  const under = toRgba(table.style.background ?? '');
  const over = fill === undefined ? under : toRgba(fill);
  const ground = over && over.a < 1 && under?.a === 1 ? composite(over, under) : over;
  const own = toRgba(table.style.color ?? ink);
  if (cell.style.color !== undefined || cell.style.background !== undefined || ground?.a !== 1 || !own) return undefined;
  const reads = (color: string | undefined): number => {
    const parsed = toRgba(color ?? '');
    return parsed ? contrastRatio(parsed, ground) : 0;
  };
  if (contrastRatio(own, ground) >= READS.text) return undefined;
  const [shared, ...rest] = new Set(cells.filter((other) => other !== cell && (plainText(other.runs).trim() !== '' || other.style.color !== undefined)).map((other) => other.style.color));
  if (rest.length === 0 && reads(shared) >= READS.large) return shared === table.style.color ? undefined : shared;
  if (contrastRatio(own, ground) >= READS.large) return undefined;
  return reads('#ffffff') > reads('#000000') ? '#ffffff' : '#000000';
}

/** `cell` with the words of a copied one, their marks, weight and slant. */
function writtenLike(cell: TableCell, from: TableCell, ownCells: boolean): TableCell {
  const { lineLooks: _was, ...rest } = cell;
  const slants = Object.values(PROPERTY).filter((name) => from.style[name] !== undefined).map((name) => [name, from.style[name]!]);
  return { ...rest, runs: from.runs, style: { ...cell.style, ...Object.fromEntries(slants) }, ...(ownCells && from.lineLooks && { lineLooks: from.lineLooks }) };
}

function writtenWith(cell: TableCell, text: string, marks: Run['marks']): TableCell {
  const { lineLooks, ...rest } = cell;
  const looks = lineLooks?.slice(0, text.split('\n').length);
  return { ...rest, runs: normalizeRuns(plainRuns(text).map((run) => ({ ...run, marks }))), ...(looks?.some(Boolean) && { lineLooks: looks }) };
}

/** A `squared` table with `rows` and `columns`: the added cells look like those beside them, a merged one too, and merges end where they did. */
function enlarged(table: TableNode, rows: number, columns: number): TableNode {
  const { slots } = buildTableSpanGrid(table);
  const apart = table.rows.map((row, r) => ({
    ...row,
    cells: row.cells.map((cell, c): TableCell => {
      const slot = slots[r]![c];
      const { tag, style, runs } = slot ? table.rows[slot.ownerRow]!.cells[slot.ownerCol]! : cell;
      return { tag, style, runs };
    }),
  }));
  const larger = resizeTable({ ...table, rows: apart }, rows, columns);
  return { ...larger, rows: larger.rows.map((row, r) => ({ ...row, cells: row.cells.map((cell, c) => table.rows[r]?.cells[c] ?? cell) })) };
}

/** `table` with the merge over a place split, its other cells in the look of the one that was merged. */
function splitAt(table: TableNode, row: number, column: number): TableNode {
  const { ownerRow, ownerCol } = buildTableSpanGrid(table).slots[row]![column]!;
  const { tag, style: { height: _height, width: _width, ...style } } = table.rows[ownerRow]!.cells[ownerCol]!;
  const split = squared(unmergeTableCell(table, ownerRow, ownerCol));
  return {
    ...split,
    rows: split.rows.map((line, r) => ({
      ...line,
      cells: line.cells.map((cell, c) => (table.rows[r]!.cells[c]!.covered && !cell.covered ? { ...cell, tag, style } : cell)),
    })),
  };
}

/** `table` without the merges that words from `at` on go under. */
function splitUnder(table: TableNode, at: GridPlace, isWritten: readonly (readonly boolean[])[]): TableNode {
  let split = table;
  isWritten.forEach((line, y) => line.forEach((written, x) => {
    const [row, column] = [at.row + y, at.column + x];
    if (written && split.rows[row]!.cells[column]!.covered) split = splitAt(split, row, column);
  }));
  return split;
}

/**
 * `table` with `pasted` over its cells from `at` on, larger where they reach past its edge. A merged cell that new
 * words go under is split. `ink`: the color of the slide's text. Undefined when the table would be over its limits.
 */
export function pasteCells(table: TableNode, at: GridPlace, pasted: PastedCells, ink = '#111111'): TableNode | undefined {
  const lines: readonly (readonly (TableCell | string)[])[] = 'table' in pasted ? squared(pasted.table).rows.map((row) => row.cells) : pasted.rows;
  const start = squared(table);
  const rows = Math.max(start.rows.length, at.row + lines.length);
  const columns = Math.max(tableColumns(start), at.column + (lines[0]?.length ?? 0));
  if (!isWithin(rows, columns)) return undefined;
  const isWritten = lines.map((line) => line.map((words) => (typeof words === 'string' ? words : plainText(words.runs)) !== ''));
  const split = splitUnder(enlarged(start, rows, columns), at, isWritten);
  const marksIn = marksByCell(split);
  const filled = split.rows.map((row) => ({ ...row, cells: [...row.cells] }));
  lines.forEach((line, y) => line.forEach((words, x) => {
    const [row, column] = [at.row + y, at.column + x];
    const { cells, style } = filled[row]!;
    const cell = cells[column]!;
    if (cell.covered) return;
    const next = typeof words === 'string' ? writtenWith(cell, words, marksIn(row, column)) : writtenLike(cell, words, table.ownCells === true);
    const text = plainText(next.runs);
    const color = text.trim() === '' || text === plainText(cell.runs) ? undefined : inkInRow(table, style.background, cells, cell, ink);
    cells[column] = color === undefined ? next : { ...next, style: { ...next.style, color } };
  }));
  return { ...split, rows: filled.map((row) => ({ ...row, cells: row.cells.filter((cell) => !cell.covered) })) };
}

/** What a slide and its deck may hold. */
export interface PasteRoom {
  /** Table cells in the whole deck now. */
  deckCells: number;
  /** Objects one slide may have. */
  elements: number;
  /** The file a slide is saved as. */
  fileOf: (slide: Slide) => string;
}

export const noRoomForCells = (): string => uiText('This slide can\u2019t hold this table\u2019s cells \u2014 remove some first.');

/** Why `slide` or its deck has no room for `added` more table cells, or null. `slideFull`: what to say when it is the slide. */
export function cellCountRefusal(slide: Slide, added: number, deckCells: number, slideFull: string): string | null {
  if (added <= 0) return null;
  if (countSlideCells(slide) + added > LIMITS.slideCells) return slideFull;
  return deckCells + added > LIMITS.deckCells ? uiText('This presentation can\u2019t hold more table cells \u2014 remove some first.') : null;
}

function countObjects(slide: Slide): number {
  let count = 0;
  walkNodes(slide, () => void count++);
  return count;
}

/** Why a change to a table can't turn `slide` into `next`, or null. */
export function tableChangeRefusal(slide: Slide, next: Slide, room: PasteRoom): string | null {
  const tooMany = cellCountRefusal(slide, countSlideCells(next) - countSlideCells(slide), room.deckCells, uiText('This slide can\u2019t hold more table cells \u2014 remove some first.'));
  if (tooMany) return tooMany;
  // A slide that is over one of these already can still be worked on. One over the size of a file can't be opened again.
  const goesOver = (size: (of: Slide) => number, limit: number): boolean => size(next) > limit && size(slide) <= limit;
  const isFull =
    goesOver(countObjects, room.elements) ||
    goesOver((of) => slideBodyBytes(room.fileOf(of)), LIMITS.slideBodyBytes) ||
    slideTooLarge(room.fileOf(next)) !== undefined;
  return isFull ? noRoomForCells() : null;
}

/** Why the table at `path` can't become `filled`, with `pasted` over its cells, or null. */
export function cellPasteRefusal(slide: Slide, path: NodePath, pasted: PastedCells, filled: TableNode, room: PasteRoom): string | null {
  const texts = 'table' in pasted ? pasted.table.rows.flatMap((row) => row.cells.map((cell) => plainText(cell.runs))) : pasted.rows.flat();
  if (texts.some((text) => text.length > LIMITS.textChars)) return noRoomForCells();
  return tableChangeRefusal(slide, updateNodeAt(slide, path, () => filled), room);
}
