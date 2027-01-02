/**
 * What a selection covers when its ends are not in one cell: words and whole blocks, never a cell or a row, so that the
 * table keeps its shape whatever is taken out.
 */
import type { Node as PMNode, ResolvedPos } from 'prosemirror-model';
import { type EditorState, Selection, TextSelection, type Transaction } from 'prosemirror-state';
import { cellAround, CellSelection, inSameTable } from 'prosemirror-tables';
import { isTable, schema } from './schema.ts';

/** On an edit that already goes cell by cell. */
export const BY_CELL = 'byCell';

export interface Range {
  from: number;
  to: number;
}

const isCell = (node: PMNode | null): boolean => node?.type === schema.nodes.cell;
const inTable = ($pos: ResolvedPos): boolean => Array.from({ length: $pos.depth }, (_, above) => $pos.node(above + 1)).some(isTable);

/** Whether the two ends are not in one cell, nor both outside every table. */
export function crossesCells({ $from, $to }: Pick<Selection, '$from' | '$to'>): boolean {
  return cellAround($from)?.pos !== cellAround($to)?.pos;
}

/** The two cells a selection of cells was drawn between, by id. */
export interface PickedCells {
  anchorCell: string;
  headCell: string;
}

const cellId = ($cell: ResolvedPos): string => String($cell.nodeAfter?.attrs.bid ?? '');

export const pickedCells = ({ $anchorCell, $headCell }: CellSelection): PickedCells => ({ anchorCell: cellId($anchorCell), headCell: cellId($headCell) });

/** The same cells selected in `doc`; null when either is gone. */
export function pickCells(doc: PMNode, { anchorCell, headCell }: PickedCells): CellSelection | null {
  const at = new Map<string, number>();
  doc.descendants((node, pos) => {
    if (isCell(node) && node.attrs.bid) at.set(String(node.attrs.bid), pos);
    return !node.isTextblock;
  });
  const [anchor, head] = [at.get(anchorCell), at.get(headCell)];
  if (anchor === undefined || head === undefined || !inSameTable(doc.resolve(anchor), doc.resolve(head))) return null;
  return CellSelection.create(doc, anchor, head);
}

/** What empties a cell: its first block stays, with no words in it. */
export function wordsOfCell(cell: PMNode, pos: number): Range[] {
  const first = cell.firstChild;
  if (!first) return [];
  const words: Range[] = [];
  const add = (block: PMNode, at: number) => {
    if (block.isTextblock && block.content.size) words.push({ from: at + 1, to: at + 1 + block.content.size });
  };
  add(first, pos + 1);
  first.descendants((block, at) => {
    add(block, pos + 2 + at);
    return !block.isTextblock;
  });
  const rest = { from: pos + 1 + first.nodeSize, to: pos + cell.nodeSize - 1 };
  return rest.from < rest.to ? [...words, rest] : words;
}

/** The words and whole blocks to take out of `from`..`to`, in the order they stand in. */
export function coveredIn(doc: PMNode, from: number, to: number): Range[] {
  const ranges: Range[] = [];
  doc.nodesBetween(from, to, (node, pos, parent) => {
    const end = pos + node.nodeSize;
    if (pos >= from && end <= to) {
      if (isCell(node)) {
        ranges.push(...wordsOfCell(node, pos));
        return false;
      }
      if (isCell(parent) || !inTable(doc.resolve(pos))) {
        ranges.push({ from: pos, to: end });
        return false;
      }
    }
    if (!node.isTextblock) return true;
    const words = { from: Math.max(from, pos + 1), to: Math.min(to, end - 1) };
    if (words.from < words.to) ranges.push(words);
    return false;
  });
  return ranges;
}

/** Deletes a selection that crosses the edges of cells. The caret stays where it began. Null for any other selection. */
export function clearAcross(state: EditorState): Transaction | null {
  const { selection, doc } = state;
  if (!(selection instanceof TextSelection) || selection.empty || !crossesCells(selection)) return null;
  const ranges = coveredIn(doc, selection.from, selection.to);
  if (!ranges.length) return null;
  const tr = state.tr;
  for (const { from, to } of ranges.reverse()) tr.delete(from, to);
  return tr.setSelection(Selection.near(tr.doc.resolve(Math.min(tr.mapping.map(selection.from, -1), tr.doc.content.size)), -1)).setMeta(BY_CELL, true);
}

/** The selected cells with an empty line in each. The caret goes to the one that stands first. */
export function emptyCells({ doc, tr }: EditorState, { ranges }: CellSelection): Transaction {
  const cells = ranges.map(({ $from }) => $from.pos - 1).sort((one, other) => one - other);
  for (const pos of [...cells].reverse()) {
    const cell = doc.nodeAt(pos)!;
    const line = cell.childCount === 1 && cell.firstChild!.type === schema.nodes.paragraph;
    if (!line || cell.firstChild!.content.size) tr.replaceWith(pos + 1, pos + cell.nodeSize - 1, schema.nodes.paragraph!.create());
  }
  return tr.setSelection(Selection.near(tr.doc.resolve(cells[0]! + 1)));
}
