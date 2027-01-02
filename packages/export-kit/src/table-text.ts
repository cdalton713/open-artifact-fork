/**
 * The parts of a table's text that no text node holds: a blank in each empty cell, so text copied
 * out of the PDF keeps its columns, and what the pictures in a cell show, read with its words.
 */

import { baselineOf, wordOn, type TextTags, type Word } from './text-layer.ts';

export interface PlacedBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** A picture in a cell, with its description. */
export interface CellPicture extends PlacedBox {
  text: string;
  tags: TextTags;
  /** How many words came before it, on the whole page. */
  at: number;
}

export interface TableCell extends PlacedBox {
  row: number;
  size: number;
  /** Its words: from this place among the page's words, up to that one. */
  from: number;
  to: number;
  pictures: CellPicture[];
  /** Where a blank goes when nothing else does. */
  blank?: TextTags;
}

export interface MeasuredTable {
  cells: TableCell[];
  /** Holds a picture that is not among its words. */
  figures: boolean;
}

const BLANK = '\u00a0\u00a0';
/** The size of a description, with no words in the cell to take it from. */
const DESCRIPTION_SIZE = 24;
const SMALLEST = 2;

const level = (word: Word): boolean => word.turn === undefined;

function describe(picture: CellPicture, cell: TableCell, own: readonly Word[], row: readonly Word[]): Word {
  const { text, left, right, top, bottom } = picture;
  const beside = [...own.slice(0, 1), ...row].find((word) => level(word) && baselineOf(word) > top && baselineOf(word) <= bottom);
  return wordOn(beside ? baselineOf(beside) : bottom, {
    text: picture.at > cell.from ? ` ${text}` : `${text} `,
    left,
    right,
    size: Math.max(SMALLEST, Math.min(own[0]?.size ?? DESCRIPTION_SIZE, (2 * (right - left)) / text.length)),
    ...picture.tags,
    describes: true,
  });
}

function blankIn(cell: TableCell, row: readonly Word[], page: { width: number; height: number }): Word | undefined {
  const { size } = cell;
  if (!cell.blank || !(size > 0)) return undefined;
  const middle = (cell.top + cell.bottom) / 2;
  const own = middle + size / 4;
  const [beside] = row.filter(level).map(baselineOf).sort((a, b) => Math.abs(a - own) - Math.abs(b - own));
  if (beside === undefined && (middle < 0 || middle > page.height - size)) return undefined;
  const width = size / 2;
  const left = Math.min(page.width - width, Math.max(0, (cell.left + cell.right - width) / 2));
  return wordOn(beside ?? own, { text: BLANK, left, right: left + width, size, ...cell.blank });
}

/** The words of a page with those its tables lack, each in its place in reading order. */
export function fillTables(words: readonly Word[], tables: readonly MeasuredTable[], page: { width: number; height: number }): Word[] {
  const added = new Map<number, Word[]>();
  const add = (at: number, word: Word): void => void added.set(at, [...(added.get(at) ?? []), word]);
  for (const { cells, figures } of tables) {
    if (!figures && cells.every((cell) => cell.from === cell.to && !cell.pictures.length)) continue;
    const rows = new Map<number, Word[]>();
    for (const cell of cells) rows.set(cell.row, [...(rows.get(cell.row) ?? []), ...words.slice(cell.from, cell.to)]);
    for (const cell of cells) {
      const row = rows.get(cell.row)!;
      const own = words.slice(cell.from, cell.to);
      for (const picture of cell.pictures) {
        const word = describe(picture, cell, own, row);
        add(picture.at, word);
        row.push(word);
      }
    }
    for (const cell of cells) {
      if (cell.from !== cell.to || cell.pictures.length) continue;
      const blank = blankIn(cell, rows.get(cell.row)!, page);
      if (blank) add(cell.from, blank);
    }
  }
  if (!added.size) return [...words];
  return Array.from({ length: words.length + 1 }, (_, at) => [...(added.get(at) ?? []), ...words.slice(at, at + 1)]).flat();
}
