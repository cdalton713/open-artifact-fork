import { parseTsv } from '@openartifactsai/editor-kit';
import {
  LIMITS, cellPictures, chartToCells, compileSlide, nodeText, normalizeRuns, parseHtml, plainRuns, serializeNode, withoutCellPictures, wordsOrPictures,
  type HtmlElement, type HtmlNode, type Run, type SlideNode, type StyleMap, type TableCell, type TableNode,
} from '@openartifactsai/slides-core';
import { keepSpaces, linesMarkup, linesOfNode, readyToCopy } from './copy-words.ts';
import { isSeen, lineText, linesAsText, runsOfLines, withLead, type PasteLine } from './paste-lines.ts';
import { markdownTable } from './paste-markdown.ts';
import { linesOfMarkup } from './paste-markup.ts';
import { saysInOrder } from './paste-words.ts';
import { pastedWords, raisedCount, raiseDigits, runsForCopy } from './raised-digits.ts';

export type ClipboardTable = TableNode | 'over' | undefined;

const PASTE_ROOM = { text: 1_000_000, html: 2_000_000 };
/** What a cell can hold as its markup says; anything else is read as lines. */
const CELL_TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 'sup', 'sub', 'a', 'span', 'br', 's', 'del', 'ins', 'code', 'mark', 'small']);

export const holdsTable = (html: string): boolean => /<table[\s>]/i.test(html);
const isListMarker = (words: string): boolean => /^\s*(?:[\u2022\u25e6\u25aa\u00b7o\u00a7*\u2013\u27a2\u2610\uf0b7\uf0a7-]|\(?[\w.]{1,4}[.)])\s*$/.test(words);

/** Two columns whose first holds only list markers: a list, not a table. */
export const isTabbedList = (rows: readonly (readonly string[])[]): boolean => rows.every((row) => row.length === 2 && isListMarker(row[0]!));

function checked(rows: TableNode['rows']): ClipboardTable {
  const columns = rows[0]?.cells.length ?? 0;
  if (!columns || rows.length * columns <= 1) return;
  if (rows.length > LIMITS.tableRows || columns > LIMITS.tableColumns || rows.length * columns > LIMITS.slideCells) return 'over';
  return { kind: 'table', rows, style: { 'font-size': '32px' } };
}

export const elementsIn = (nodes: readonly HtmlNode[]): HtmlElement[] => nodes.flatMap((node) => (node.type === 'element' ? [node, ...elementsIn(node.children)] : []));

/** The words of a cell that holds paragraphs, a list or pictures. `withAlts` reads pictures as their descriptions where there are no words. */
function wordsOfCell(html: string, withAlts: boolean): Run[] {
  const read = (withAlts ? [false, true] : [false]).map((alts) => linesOfMarkup(html, alts)).find(({ lines }) => lines.some((line) => isSeen(lineText(line))));
  return read ? runsOfLines(read.lines.map((line) => withLead(line, read.ticks.get(line) ?? ''))) : [];
}

/** `source` with a number in place of what each such cell holds, and their words by number. Undefined for a table in a cell. */
function withNumberedCells(source: string, withAlts: boolean): { source: string; words: Run[][] } | undefined {
  const words: Run[][] = [];
  let out = '';
  let from = 0;
  for (const cell of elementsIn(parseHtml(source))) {
    if (cell.tag !== 'td' && cell.tag !== 'th') continue;
    const inside = elementsIn(cell.children);
    if (inside.some((el) => el.tag === 'table')) return undefined;
    if (inside.every((el) => CELL_TAGS.has(el.tag))) continue;
    const end = cell.closeStart < 0 ? cell.end : cell.closeStart;
    out += `${source.slice(from, cell.openEnd)}\ue000${words.length}`;
    words.push(wordsOfCell(source.slice(cell.openEnd, end), withAlts));
    from = end;
  }
  return { source: out + source.slice(from), words };
}

/** The one table copied markup holds, when nothing is written around it. */
export function readTable(html: string, withAlts = true): ClipboardTable {
  const start = html.search(/<table(?:\s|>)/i);
  const end = html.toLowerCase().lastIndexOf('</table>');
  if (start < 0 || end <= start) return;
  const before = html.slice(0, start).replace(/<(?:head|style)\b[^>]*>[\s\S]*?<\/(?:head|style)>/gi, '');
  const outside = (before + html.slice(end + 8)).replace(/<[^>]*>/g, '').trim();
  if (outside) return;
  const numbered = withNumberedCells(html.slice(start, end + 8), withAlts);
  if (!numbered) return;
  const result = compileSlide(`<section id="clip">${numbered.source}</section>`, { id: 'clip', lints: false, clipboardTable: true });
  const table = result.slide.children[0];
  if (result.slide.children.length !== 1 || table?.kind !== 'table') return;
  const rows = numbered.words.length === 0 ? table.rows : table.rows.map((row) => ({
    ...row,
    cells: row.cells.map((cell): TableCell => {
      const [mark] = cell.runs;
      if (!mark?.text.startsWith('\ue000')) return cell;
      const words = numbered.words[Number(mark.text.slice(1))] ?? [];
      return { ...cell, runs: normalizeRuns(words.map((run) => ({ ...run, marks: { ...mark.marks, ...run.marks } }))) };
    }),
  }));
  const parsed = checked(rows);
  if (parsed === 'over' || !parsed) return parsed;
  if (result.diagnostics.some(d => d.level === 'error')) return;
  return parsed;
}

/** Rows of tab-separated text, all of one width and wider than one column. */
export function tabbedRows(text: string, readsQuotes = true): string[][] | undefined {
  if (!text.includes('\t')) return;
  const rows = parseTsv(text.replace(/[\r\n]+$/, ''), () => readsQuotes);
  const width = rows[0]?.length ?? 0;
  return width > 1 && rows.every((row) => row.length === width) ? rows : undefined;
}

export const cellWords = (table: TableNode): string[][] => table.rows.map((row) => row.cells.map((cell) => pastedWords(cell.runs).replace(/\n+/g, '\n')));

/**
 * The rows of tab-separated text beside the table its markup holds. A spreadsheet quotes cells in the text only, so
 * quotes the table has too are part of the words.
 */
export function rowsBeside(text: string, table: TableNode | undefined): string[][] | undefined {
  if (!table) return tabbedRows(text);
  const words = cellWords(table);
  const quotes = (value: string): number => value.split('"').length;
  const readsQuotes = quotes(text) > quotes(words.flat().join());
  const rows = tabbedRows(text, readsQuotes);
  const fits = rows?.length === words.length && rows[0]?.length === words[0]?.length;
  return !readsQuotes && !fits && words.flat().some((cell) => cell.includes('\n')) ? undefined : rows;
}

/** Whether a cell of the markup says what the text does, with as many raised digits. With more, its line breaks stand for spaces of the text. */
export function saysAsMuch(words: string, text: string): boolean {
  const more = raisedCount(words) - raisedCount(text);
  const [said, asked] = [words, text].map((value) => raiseDigits(more > 0 ? value.replace(/\s+/g, ' ').trim() : value));
  return more >= 0 && said === asked;
}

/** The rows without the empty ones around them, while two rows and two columns are left. */
function withoutEmptyEdges<T>(rows: readonly (readonly T[])[], isEmpty: (cell: T) => boolean): T[][] {
  const columns = rows[0]?.map((_, c) => rows.map((row) => row[c]!)) ?? [];
  const span = (lines: readonly (readonly T[])[]): [number, number] => {
    const filled = lines.map((line) => !line.every(isEmpty));
    return [filled.indexOf(true), filled.lastIndexOf(true) + 1];
  };
  const [top, bottom] = span(rows);
  const [left, right] = span(columns);
  return bottom - top > 1 && right - left > 1 ? rows.slice(top, bottom).map((row) => row.slice(left, right)) : rows.map((row) => [...row]);
}

function markedDownTable(text: string): ClipboardTable {
  const table = markdownTable(text.trim().split(/\r\n?|\n/).map((line) => line.trim()));
  if (!table) return;
  return tableOfRuns(table.rows, (_, c) => (table.align[c] ? { 'text-align': table.align[c] } : {}));
}

/** A table with its first row as the header. */
export function tableOfRuns(rows: readonly (readonly Run[][])[], styleAt: (row: number, column: number) => StyleMap): ClipboardTable {
  return checked(rows.map((row, r) => ({
    style: {},
    cells: row.map((runs, c): TableCell => ({ tag: r === 0 ? 'th' : 'td', runs, style: styleAt(r, c) })),
  })));
}

const saysTable = (text: string, table: TableNode): boolean => saysInOrder(text, cellWords(table).flat());

/** The table of `html`, its pictures as their descriptions unless `text` doesn't have those. */
export function tableBeside(text: string, html: string): ClipboardTable {
  const table = readTable(html);
  if (!table || table === 'over' || !text.trim() || !/<img[\s>]/i.test(html) || saysTable(text, table)) return table;
  return readTable(html, false);
}

const isGrid = (rows: readonly (readonly unknown[])[]): boolean => rows.length > 1 && (rows[0]?.length ?? 0) > 1;

/** The table a paste is, to add to the slide as one. */
export function pastedTable(text: string, html: string): ClipboardTable {
  if (html.length > PASTE_ROOM.html || text.length > PASTE_ROOM.text) return;
  const rich = html ? tableBeside(text, html) : undefined;
  if (rich === 'over') return rich;
  const rows = !html || holdsTable(html) ? rowsBeside(text, rich) : undefined;
  if (rows && isGrid(rows) && (html || !isTabbedList(rows))) {
    const original = rich && isGrid(rich.rows.map((row) => row.cells)) && rich.rows.length === rows.length && rich.rows[0]!.cells.length === rows[0]!.length ? rich.rows : undefined;
    const cells = rows.map((row, r) => row.map((value, c): TableCell => {
      const from = original?.[r]!.cells[c];
      const runs = from && saysAsMuch(pastedWords(from.runs), value) ? from.runs : plainRuns(value.slice(0, LIMITS.textChars));
      return { tag: from?.tag ?? (r === 0 ? 'th' : 'td'), runs, style: from?.style ?? {} };
    }));
    const kept = withoutEmptyEdges(cells.map((row, r) => row.map((cell) => ({ cell, row: original?.[r]!.style ?? {} }))), ({ cell }) => cell.runs.length === 0);
    if (kept.some((row) => row[0]!.cell.runs.length > 0)) return checked(kept.map((row) => ({ style: row[0]!.row, cells: row.map(({ cell }) => cell) })));
  }
  if (rich && (text.trim() === '' || (isGrid(rich.rows.map((row) => row.cells)) && saysTable(text, rich)))) return rich;
  return markedDownTable(text);
}

/**
 * The text of pasted cells for a grid that takes tables of any shape: a table,
 * lines of cells apart by tabs, or several lines of one cell each. `over` when
 * all there is to read is a table larger than a slide's may be.
 */
export function pastedCells(text: string, html: string): string[][] | 'over' | undefined {
  const table = pastedTable(text, html);
  if (table && table !== 'over') return table.rows.map(row => row.cells.map(cell => cell.runs.map(run => run.text).join('')));
  const rows = parseTsv(text.replace(/[\r\n]+$/, ''), () => true);
  return rows.length > 1 || (rows[0]?.length ?? 0) > 1 ? rows : table;
}

function cellText(cell: TableCell): string {
  let value = runsForCopy(cellForOthers(cell).runs).map(run => run.text).join('');
  if (/^\s*[=+@-]/.test(value) && !/^[+-]?\d+(?:\.\d+)?$/.test(value)) value = "'" + value;
  return /[\t\r\n"]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export function copyText(node: SlideNode): string {
  if (node.kind === 'chart') {
    return chartToCells(node.chart)
      .map((row) => row.join('\t'))
      .join('\n');
  }
  if (node.kind === 'box') return node.children.map(copyText).filter(Boolean).join('\n');
  if (node.kind !== 'table') {
    const lines = linesOfNode(node);
    return lines ? linesAsText(readyToCopy(lines)) : nodeText(node);
  }
  return node.rows.map(row => row.cells.map(cellText).join('\t')).join('\n');
}

/** Other apps cannot reach a cell's pictures: a cell of nothing else is copied as the words that stand for them. */
function cellForOthers(cell: TableCell): TableCell {
  if (!cellPictures(cell).length) return cell;
  return { ...withoutCellPictures(cell), runs: cell.runs.length ? cell.runs : plainRuns(wordsOrPictures(cell)) };
}

export function tableMarkup(node: TableNode, rtl: boolean): string {
  const rows = node.rows.map((row) => ({ ...row, cells: row.cells.map(cellForOthers).map((cell) => ({ ...cell, runs: runsForCopy(cell.runs) })) }));
  const markup = serializeNode({ kind: 'table', rows, style: { color: node.style.color, 'font-size': node.style['font-size'] } }).replaceAll(/>\n +</g, '>\n<');
  return rtl ? markup.replace('<table', '<table dir="rtl"') : markup;
}

/** `nodes` as markup for other applications: tables, and the words between them line by line. */
export function copyMarkup(nodes: readonly SlideNode[], rtl: boolean): string {
  const leaves = nodes.flatMap(function inside(node): SlideNode[] {
    return node.kind === 'box' ? node.children.flatMap(inside) : [node];
  });
  let markup = '';
  let lines: PasteLine[] = [];
  const endWords = (): void => {
    markup += linesMarkup(readyToCopy(lines));
    lines = [];
  };
  for (const node of leaves) {
    if (node.kind !== 'table') {
      lines.push(...(linesOfNode(node) ?? copyText(node).split('\n').map((text) => ({ runs: plainRuns(text) }))));
      continue;
    }
    endWords();
    markup += tableMarkup(node, rtl);
  }
  endWords();
  return keepSpaces(markup);
}
