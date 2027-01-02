/**
 * Plain text that isn't Markdown but shows more than one line after another: lines that open with a bullet or a number
 * are a list, whatever stands between them; rows of cells parted by tabs, as a spreadsheet copies them, are a table; and
 * blank lines between groups of lines keep the groups apart.
 */
import { numberedRuns, type NumberedLine, type PastedInto, startsOver } from '@openartifactsai/docs-core';
import type { Node as PMNode } from 'prosemirror-model';
import { schema } from '../editor/schema.ts';
import { talliedLines } from './reads-as-markdown.ts';

const { paragraph, list: listType, listItem, table, tableRow, cell } = schema.nodes;

const LINES_MAX = 2000;
const CELLS_MAX = 2000;
const COLUMNS_MAX = 64;
const TAB_WIDTH = 4;

const lineOf = (words: string): PMNode => paragraph!.create(null, words ? schema.text(words) : null);

// ---- lists -----------------------------------------------------------------------------------------------------

const BULLET = /^\s*[-*+·•‣▪◦][\ufe0e\ufe0f]?\s+/;
const NUMBER = /^\s*(\d+)[.)]\s+/;
/** `a.`, `iv)`: only under a number, and further in. */
const LETTER = /^\s+(?:[a-z]|[ivx]{2,6})[.)]\s+/;

interface Entry {
  sign: string;
  number: string | null;
  words: string;
  lists: TextList[];
}

interface TextList {
  ordered: boolean;
  indent: number;
  entries: Entry[];
}

function indentOf(line: string): number {
  let width = 0;
  for (const ch of /^[\t \u00a0]*/.exec(line)![0]) width += ch === '\t' ? TAB_WIDTH : 1;
  return width;
}

const numbersOf = (list: TextList): NumberedLine[] => list.entries.map(({ number, words }) => ({ number: number ?? '', words }));

/** The lists among the lines, and the lines between them as they are; null with fewer than two items. */
function readLists(lines: readonly string[]): Array<TextList | string> | null {
  const blocks: Array<TextList | string> = [];
  const tallied = talliedLines(lines);
  /** The lists the next line may go on with, each inside the one before. */
  let open: TextList[] = [];
  let items = 0;

  for (const [at, line] of lines.entries()) {
    if (!line.trim()) continue;
    const afterBlank = lines[at - 1]?.trim() === '';
    const indent = indentOf(line);
    const around = () => open.findLast(list => list.indent <= indent);
    const numbered = NUMBER.exec(line);
    const over = around();
    // Past a blank line, only the next number of the same list goes on with it.
    if (afterBlank && !(numbered && over?.indent === indent && over.entries[0]!.number && over.entries.at(-1)!.number && !startsOver(numbersOf(over), numbered[1]!))) open = [];

    const bullet = tallied.has(at) && !around() ? null : BULLET.exec(line);
    const sign = bullet ?? numbered ?? (around()?.ordered ? LETTER.exec(line) : null);
    if (!sign) {
      open = [];
      blocks.push(line);
      continue;
    }
    open = open.filter(list => list.indent <= indent);
    if (open.at(-1)?.indent === indent && open.at(-1)!.ordered === !!bullet) open.pop();
    let into = open.at(-1);
    if (into?.indent !== indent) {
      const inside: Array<TextList | string> = into?.entries.at(-1)!.lists ?? blocks;
      into = { ordered: !bullet, indent, entries: [] };
      inside.push(into);
      open.push(into);
    }
    into.entries.push({ sign: sign[0].trim(), number: numbered?.[1] ?? null, words: line.slice(sign[0].length).trim(), lists: [] });
    items++;
  }
  return items > 1 ? blocks : null;
}

/** Text that shows a list, as blocks. Numbers that count nothing, like days, stay words. */
export function listsIn(text: string, into: PastedInto): PMNode[] | null {
  const lines = text.split(/\r?\n/);
  if (lines.length > LINES_MAX || lines.filter(line => BULLET.test(line) || NUMBER.test(line)).length < 2) return null;
  const blocks = readLists(lines);
  if (!blocks) return null;
  const beside = new Set(lines.flatMap(line => NUMBER.exec(line)?.[1] ?? []));
  let made = 0;

  const draw = (list: TextList, underWords: boolean): PMNode[] => {
    const lettered = !list.entries.some(entry => entry.number !== null);
    const starts = !lettered ? numberedRuns(numbersOf(list), list === blocks[0] ? into : undefined, beside) : list.ordered && underWords ? null : [0];
    if (!starts) return list.entries.flatMap(({ sign, words, lists }) => [lineOf(`${sign} ${words}`.trim()), ...lists.flatMap(inside => draw(inside, true))]);
    made++;
    const items = list.entries.map(({ words, lists }) => listItem!.create(null, [lineOf(words), ...lists.flatMap(inside => draw(inside, false))]));
    return starts.map((from, at) => {
      const start = Number(list.entries[from]!.number ?? 1);
      return listType!.create({ kind: list.ordered ? 'ordered' : 'bullet', start: start > 1 ? start : null }, items.slice(from, starts[at + 1]));
    });
  };
  const drawn = blocks.flatMap(block => (typeof block === 'string' ? [lineOf(block)] : draw(block, false)));
  return made ? drawn : null;
}

// ---- tables ----------------------------------------------------------------------------------------------------

/** Rows of the same number of cells as a table, the first one its head unless it goes `inTable`. */
export function tableIn(text: string, inTable: boolean): PMNode | null {
  const rows = text.replace(/[\r\n]+$/, '').split(/\r\n?|\n/).map(line => line.split('\t').map(words => words.trim()));
  const columns = rows[0]!.length;
  if (rows.length < 2 || columns < 2 || columns > COLUMNS_MAX || rows.length * columns > CELLS_MAX) return null;
  if (rows.some(row => row.length !== columns) || [0, columns - 1].some(at => rows.every(row => !row[at]))) return null;
  return table!.create(null, rows.map((row, at) => tableRow!.create(null, row.map(words => cell!.create({ header: at === 0 && !inTable }, lineOf(words))))));
}

// ---- groups of lines -------------------------------------------------------------------------------------------

/** The lines with the blank ones between them, when most groups have a second line; else a blank line only parts them. */
export function groupsIn(text: string): string[] | null {
  const lines = text.split(/\r\n?|\n/);
  const first = lines.findIndex(Boolean);
  const last = lines.findLastIndex(Boolean);
  if (first < 0 || !lines.slice(first, last).includes('')) return null;
  const groups = lines.filter((line, at) => line.trim() && !lines[at - 1]?.trim()).length;
  const longer = lines.filter((line, at) => line.trim() && lines[at - 1]?.trim() && !lines[at - 2]?.trim()).length;
  return longer * 2 > groups ? lines.slice(Math.max(0, first - 1), last + 2) : null;
}
