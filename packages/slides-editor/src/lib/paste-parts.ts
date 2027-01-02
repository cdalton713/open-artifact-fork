import {
  SLIDE_HEIGHT, SLIDE_WIDTH, newTextBox, pinNode, tableColumns, type SlideNode, type TableNode,
} from '@openartifactsai/slides-core';
import { blocksOfLines, lineText, PASTE_LIMITS, withLead, type BlockOptions, type PasteLine } from './paste-lines.ts';
import { markdownParts } from './paste-markdown.ts';
import { linesOfMarkup } from './paste-markup.ts';
import { labelled, matchedLines, saysInOrder, saysMoreThan, settled } from './paste-words.ts';
import { cellWords, tableBeside, tableOfRuns } from './table-paste.ts';

/** Words and tables pasted together, in the order they were written. */
export type PastePart = { lines: PasteLine[] } | { table: TableNode };
type PasteParts = PastePart[] | 'over' | undefined;

const WHOLE_TABLE = /<table[\s>][\s\S]*?<\/table>/gi;

/** Blank lines one at a time and only between words. Undefined for no words at all. */
function wordsPart(lines: readonly PasteLine[]): { lines: PasteLine[] } | undefined {
  const isBlank = (line: PasteLine | undefined): boolean => !line || lineText(line).trim() === '';
  const kept = lines.filter((line, i) => !isBlank(line) || !isBlank(lines[i - 1]));
  if (isBlank(kept[0])) kept.shift();
  if (isBlank(kept.at(-1))) kept.pop();
  return kept.length ? { lines: kept } : undefined;
}

function mixed(parts: readonly (PastePart | undefined)[]): PasteParts {
  const kept = parts.filter((part) => part !== undefined);
  return kept.length > 1 && kept.some((part) => 'table' in part) ? kept : undefined;
}

function partsOfText(text: string): PasteParts {
  const read = text.includes('|') && text.length <= PASTE_LIMITS.text ? markdownParts(text.replace(/\r\n?/g, '\n')) : [];
  if (read.filter((part) => 'table' in part).length > PASTE_LIMITS.tables) return undefined;
  const parts: (PastePart | undefined)[] = [];
  for (const part of read) {
    if ('lines' in part) {
      parts.push(wordsPart(settled(part.lines)));
      continue;
    }
    const table = tableOfRuns(part.table.rows, (_, c) => (part.table.align[c] ? { 'text-align': part.table.align[c] } : {}));
    if (table === 'over') return table;
    parts.push(table && { table });
  }
  return mixed(parts);
}

function partsOfHtml(text: string, html: string): PasteParts {
  if (text.length > PASTE_LIMITS.text || html.length > PASTE_LIMITS.html) return undefined;
  const written = html.match(WHOLE_TABLE) ?? [];
  if (written.length === 0 || written.length > PASTE_LIMITS.tables) return undefined;
  const tables: TableNode[] = [];
  for (const source of written) {
    const table = tableBeside(text, source);
    if (table === 'over') return table;
    if (!table || table.rows.length < 2 || tableColumns(table) < 2) return undefined;
    tables.push(table);
  }
  const between = html.split(WHOLE_TABLE);
  if (between.some((source) => /<\/?t(?:able|[rdh])[\s>]/i.test(source))) return undefined;
  return wordsAround(text, between, tables, false) ?? wordsAround(text, between, tables, true);
}

/** The words of `between` with the tables after each, when `text` says all of it in that order. */
function wordsAround(text: string, between: readonly string[], tables: readonly TableNode[], withAlts: boolean): PasteParts {
  const read = between.map((source) => linesOfMarkup(source, withAlts));
  const cells = tables.map((table) => cellWords(table).flat());
  const lines = read.flatMap((piece) => piece.lines);
  if (lines.length > PASTE_LIMITS.lines || saysMoreThan(text, lines, cells.flat())) return undefined;
  if (!saysInOrder(text, read.flatMap((piece, i) => [...piece.lines.map(lineText), ...(cells[i] ?? [])]))) return undefined;
  const matched = matchedLines(text, { lines, spaced: new Set(read.flatMap((piece) => [...piece.spaced])) });
  if (!matched) return undefined;
  const pieceOf = (line: PasteLine | undefined): number => read.findIndex((piece) => line !== undefined && piece.lines.includes(line));
  const owners = matched.map((line, i) => (pieceOf(line) < 0 ? pieceOf(matched[i + 1]) : pieceOf(line)));
  const ticked = matched.map((line, i) => withLead(line, read[owners[i]!]?.ticks.get(line) ?? ''));
  const shown = labelled(settled(ticked), ticked);
  return mixed(between.flatMap((_, piece) => [
    wordsPart(shown.filter((_line, i) => owners[i] === piece)),
    tables[piece] && { table: tables[piece] },
  ]));
}

/** Words with tables among them. Undefined for one table, or words alone. */
export const partsOfPaste = (text: string, html: string): PasteParts => partsOfText(text) ?? (html ? partsOfHtml(text, html) : undefined);

const TEXT_SIZE = 40;
const TABLE_SIZE = 32;
const SMALLEST = 24;
const GAP = 32;
const SIDE = 128;
const EDGE = 64;
const COLUMN = 320;

/** How many characters wide a line is, wide scripts counted twice. */
const widthOf = (line: string): number => line.length + (line.match(/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/g)?.length ?? 0);
const wrapped = (text: string, size: number, width: number): number =>
  text.split('\n').reduce((rows, line) => rows + Math.max(1, Math.ceil((widthOf(line) * 0.55 * size) / width)), 0);

function heightOf(part: PastePart, size: number, width: number): number {
  if ('lines' in part) return part.lines.reduce((sum, line) => sum + wrapped(lineText(line), size, width) * size * 1.4, 0);
  const cellSize = Math.min(size, TABLE_SIZE);
  const cellWidth = width / tableColumns(part.table) - 24;
  return cellWords(part.table).reduce((sum, row) => sum + Math.max(...row.map((cell) => wrapped(cell, cellSize, cellWidth))) * cellSize * 1.4 + 20, 0);
}

/** The parts one under another in one column, in the largest type that fits the slide. Undefined when some words are too long. */
export function stackOfParts(parts: readonly PastePart[]): SlideNode | undefined {
  const widest = SLIDE_WIDTH - 2 * SIDE;
  const room = SLIDE_HEIGHT - 2 * EDGE;
  const columns = Math.max(3, ...parts.map((part) => ('table' in part ? tableColumns(part.table) : 0)));
  const height = (size: number, width: number): number => parts.reduce((sum, part) => sum + heightOf(part, size, width), GAP * (parts.length - 1));
  let width = Math.min(columns * COLUMN, widest);
  let size = TEXT_SIZE;
  if (height(size, width) > room) width = widest;
  while (size > SMALLEST && height(size, width) > room) size -= 2;
  const children: SlideNode[] = [];
  for (const part of parts) {
    if ('table' in part) {
      children.push({ ...part.table, style: { ...part.table.style, 'font-size': `${Math.min(size, TABLE_SIZE)}px` } });
      continue;
    }
    const blocks = blocksOfLines(part.lines);
    if (!blocks) return undefined;
    children.push({ kind: 'textbox', style: { 'font-size': `${size}px` }, blocks });
  }
  const top = Math.max(EDGE, Math.round((SLIDE_HEIGHT - height(size, width)) / 2));
  const stack = pinNode({ kind: 'box', style: { display: 'flex', 'flex-direction': 'column', gap: `${GAP}px` }, children }, { x: SIDE, y: top, w: width, h: 1 }, false);
  delete stack.style.height;
  return stack;
}

/** The words as a text box, or as a list of its own when they are one numbered list. Undefined when they are too long. */
export function nodeOfLines(lines: readonly PasteLine[], options: BlockOptions = {}): SlideNode | undefined {
  const rect = { w: 1100, h: Math.min(800, 80 + lines.length * 56) };
  const style = { 'font-size': `${TEXT_SIZE}px` };
  const place = { ...rect, x: Math.round((SLIDE_WIDTH - rect.w) / 2), y: Math.round((SLIDE_HEIGHT - rect.h) / 2) };
  const [own] = lines.every((line) => line.list === 'ol') ? (blocksOfLines(lines, { ...options, ownList: true }) ?? []) : [];
  if (own?.kind === 'list' && (own.start !== undefined || own.reversed)) {
    const list = pinNode({ ...own, style }, place);
    delete list.style.height;
    return list;
  }
  const blocks = blocksOfLines(lines, options);
  return blocks && { ...newTextBox(place, '', style), blocks };
}
