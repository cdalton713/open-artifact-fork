/**
 * Where a paste comes down. Over a whole line, or on an empty one, its first block takes the line's place as it is, so
 * a heading stays a heading. In front of words, its last block joins them and is drawn as they are; code joins no words
 * and stands on its own. A cell of a table and a picture's caption take their lines as plain text. Over words from one
 * cell to another it goes in where they begin.
 */
import { PARAGRAPH_STYLES } from '@openartifactsai/docs-core';
import { Fragment, type Node as PMNode, type ResolvedPos, Slice } from 'prosemirror-model';
import { type EditorState, Plugin, Selection, TextSelection, type Transaction } from 'prosemirror-state';
import { __insertCells, __pastedCells, CellSelection, isInTable, selectionCell, TableMap } from 'prosemirror-tables';
import { clearAcross, crossesCells } from '../editor/across-cells.ts';
import { schema } from '../editor/schema.ts';
import { afterCells } from './filled-cells.ts';

const { paragraph, codeBlock, listItem, cell, figure, table } = schema.nodes;

/** What says how a line is drawn. */
const LOOK = ['heading', 'numbered', ...PARAGRAPH_STYLES];
/** What says which line it is, whatever it holds. */
const IDENTITY = ['bid', 'suggestId', 'suggestOp'];

const picked = (attrs: PMNode['attrs'], keys: readonly string[]) => Object.fromEntries(keys.map(key => [key, attrs[key]]));
const isLine = (node: PMNode | null): node is PMNode => node?.type === paragraph;

/** Lines there are plain text: a cell of a table, a picture's caption. */
export function holdsPlainLines($pos: ResolvedPos): boolean {
  for (let depth = $pos.depth - 1; depth > 0; depth--) if ([cell, figure].includes($pos.node(depth).type)) return true;
  return false;
}

export function withoutHeadings(content: Fragment): Fragment {
  return Fragment.from(content.content.map(node => (node.attrs.heading ? node.type.create({ ...node.attrs, heading: null, numbered: null }, node.content) : node)));
}

/** A table that goes in after a line gets an empty one under it to write on, unless something there parts the two already. */
export function lineAfterTable(slice: Slice, { $from, empty }: Selection): Slice {
  if (!empty || $from.depth !== 1 || !isLine($from.parent) || $from.parent.attrs.footnote !== null || $from.parentOffset < $from.parent.content.size) return slice;
  if (slice.openEnd > 1 || slice.content.lastChild?.type !== table) return slice;
  const next = $from.node(0).maybeChild($from.indexAfter(0));
  const parted = next && (next.isAtom || next.type.spec.isolating || (isLine(next) && !next.content.size && !next.attrs.heading));
  return parted ? slice : new Slice(slice.content.addToEnd(paragraph!.create()), slice.openStart, 1);
}

/** Lines that go between the words of an item: the last one, with the words after it, is an item of its own. */
function asItems(lines: Fragment, { $from, $to }: Selection): Slice | null {
  if ($from.depth < 2 || $from.node(-1).type !== listItem || $from.index(-1) > 0 || !$from.sameParent($to)) return null;
  if ($from.parentOffset === 0 || $to.parentOffset === $to.parent.content.size || lines.childCount < 2 || !lines.content.every(isLine)) return null;
  const checked = $from.node(-2).attrs.kind === 'check' ? false : null;
  const items = [lines.content.slice(0, -1), lines.lastChild!].map(held => listItem!.create({ checked }, held));
  return new Slice(Fragment.from(items), 2, 2);
}

/** Lines that go over the end of one line and the start of another, both as deep. */
function staysApart(lines: Fragment, openStart: number, openEnd: number, selection: Selection): boolean {
  const { $from, $to } = selection;
  if (!(selection instanceof TextSelection) || $from.sameParent($to) || $from.depth !== $to.depth || !isLine($to.parent) || $to.parentOffset === $to.parent.content.size) return false;
  return openStart === 1 && openEnd === 1 && lines.childCount > 1 && isLine(lines.lastChild);
}

/** `slice` as it goes in at `selection`. */
export function landed(slice: Slice, selection: Selection): Slice {
  const { $from, $to } = selection;
  const line = $from.parent;
  if (!(selection instanceof TextSelection) || !isLine(line)) return slice;
  let { content, openStart, openEnd } = slice;
  const plainLines = holdsPlainLines($from);
  if (plainLines) content = withoutHeadings(content);

  const last = content.lastChild;
  const joins = openEnd === 1 && content.childCount > 1 && isLine(last) && isLine($to.parent) && $to.parentOffset < $to.parent.content.size;
  if (joins && !staysApart(content, openStart, openEnd, selection)) {
    content = content.replaceChild(content.childCount - 1, last.type.create({ ...last.attrs, ...picked($to.parent.attrs, LOOK) }, last.content));
  }

  const first = content.firstChild;
  const wholeLines = $from.parentOffset === 0 && $to.parentOffset === $to.parent.content.size && $from.start(-1) === $to.start(-1);
  if (openStart === 1 && isLine(first) && wholeLines && line.attrs.footnote === null) {
    const attrs = { ...first.attrs, ...picked(line.attrs, IDENTITY) };
    if (!line.hasMarkup(line.type, attrs)) {
      content = content.replaceChild(0, first.type.create(attrs, first.content));
      openStart = 0;
    }
  }
  const above = $from.node(-1);
  if (!plainLines && !(first && wholeLines && above.canReplaceWith($from.index(-1), $from.indexAfter(-1), first.type))) {
    if (first?.type === codeBlock) openStart = 0;
    if (last?.type === codeBlock) openEnd = 0;
  }
  return (openStart === 1 && openEnd === 1 && asItems(content, selection)) || new Slice(content, openStart, openEnd);
}

/** `slice` over what is selected where the words left of the last line stay apart from it, as a line of their own or an item. Null where they join it. */
export function betweenLines(state: EditorState, slice: Slice): Transaction | null {
  const { $from, $to } = state.selection;
  if (!staysApart(slice.content, slice.openStart, slice.openEnd, state.selection)) return null;
  const item = $from.parentOffset > 0 && $from.depth > 1 && $from.index(-1) === 0 && $from.node(-1).type === listItem && $to.node(-1).type === listItem;
  const tr = state.tr.replaceSelection(item ? new Slice(Fragment.from(listItem!.create(null, slice.content)), 2, 0) : new Slice(slice.content, 1, 0));
  return tr.setSelection(Selection.near(tr.doc.resolve(tr.doc.resolve(tr.mapping.map($to.pos)).before()), -1));
}

/** `slice` over words from one cell to another, or out of a table: they are emptied, and it goes in where they began. A table fills the cells from there on. */
export function pasteAcross(state: EditorState, slice: Slice): Transaction | null {
  const tr = clearAcross(state);
  if (!tr) return null;
  const cleared = state.apply(tr);
  const cells = isInTable(cleared) ? __pastedCells(slice) : null;
  if (!cells) return tr.replaceSelection(landed(lineAfterTable(slice, tr.selection), tr.selection));
  const $cell = selectionCell(cleared);
  const start = $cell.start(-1);
  const fill = (filled: Transaction) => {
    for (const step of filled.steps) tr.step(step);
    if (filled.selection instanceof CellSelection) tr.setSelection(afterCells(tr.doc, filled.selection));
  };
  __insertCells(cleared, fill, start, TableMap.get($cell.node(-1)).findCell($cell.pos - start), cells);
  return tr;
}

export function pasteLanding(suggesting: () => boolean): Plugin {
  /** A drop comes down at the pointer, not at the selection. */
  let dropping = false;
  return new Plugin({
    props: {
      handleDOMEvents: {
        drop() {
          dropping = true;
          queueMicrotask(() => (dropping = false));
          return false;
        },
      },
      transformPasted(slice, view) {
        const { selection } = view.state;
        if (dropping || crossesCells(selection)) return slice;
        const roomy = lineAfterTable(slice, selection);
        return suggesting() ? roomy : landed(roomy, selection);
      },
      handlePaste(view, _event, slice) {
        const tr = suggesting() ? null : (pasteAcross(view.state, slice) ?? betweenLines(view.state, slice));
        if (!tr) return false;
        view.dispatch(tr.scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'));
        return true;
      },
    },
  });
}
