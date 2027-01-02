/**
 * Selecting text next to a table, with the mouse or with Shift and an arrow key. A selection that starts outside the
 * table takes all of it or none of it.
 */
import { type Node as PMNode, type ResolvedPos } from 'prosemirror-model';
import { Plugin, Selection, TextSelection } from 'prosemirror-state';
import { CellSelection, TableMap, cellAround, nextCell } from 'prosemirror-tables';
import type { EditorView } from 'prosemirror-view';
import { isTable } from './schema.ts';

type Way = 1 | -1;

/** The depth of the table a position is in; 0 outside one. */
function tableDepth($pos: ResolvedPos): number {
  let depth = $pos.depth;
  while (depth && !isTable($pos.node(depth))) depth--;
  return depth;
}

/** The end of a drag down to a table: before the table when it only touches the start of the first cell. */
export function dragEnd($anchor: ResolvedPos, $head: ResolvedPos): ResolvedPos {
  let $end = $head;
  while ($end.pos > $anchor.pos && !$end.parentOffset && tableDepth($end)) {
    const before = Selection.findFrom($end.doc.resolve($end.before()), -1, true);
    if (!before || before.head < $anchor.pos) break;
    $end = before.$head;
  }
  return $end;
}

/** The nearest text before or after `pos` that is in no table. */
export function textPastTables(doc: PMNode, pos: number, way: Way): ResolvedPos | null {
  let near = Selection.findFrom(doc.resolve(pos), way, true);
  for (let depth; near && (depth = tableDepth(near.$head)); ) {
    near = Selection.findFrom(doc.resolve(way > 0 ? near.$head.after(depth) : near.$head.before(depth)), way, true);
  }
  return near?.$head ?? null;
}

/** The table right after or before the block a position is in, however deep the block is. */
export function tableNextTo($pos: ResolvedPos, way: Way): { node: PMNode; pos: number } | null {
  for (let depth = $pos.depth; depth > 0; depth--) {
    const edge = $pos.doc.resolve(way > 0 ? $pos.after(depth) : $pos.before(depth));
    const node = way > 0 ? edge.nodeAfter : edge.nodeBefore;
    if (node) return isTable(node) ? { node, pos: way > 0 ? edge.pos : edge.pos - node.nodeSize } : null;
  }
  return null;
}

interface Row {
  top: number;
  bottom: number;
}

/** `a` is drawn on a row of text above `b`'s. */
const isAbove = (a: Row, b: Row): boolean => a.bottom - b.top < Math.min(a.bottom - a.top, b.bottom - b.top) / 2;

/** The rows a wrapped line breaks between, when the position is at the break. */
function rowsAtWrap(view: EditorView, $pos: ResolvedPos): [Row, Row] | null {
  const { nodeBefore, nodeAfter, pos } = $pos;
  if (!nodeBefore || !nodeAfter || nodeBefore.type.name === 'hardBreak' || nodeBefore.text?.endsWith('\n')) return null;
  const rows: [Row, Row] = [view.coordsAtPos(pos - 1, 1), view.coordsAtPos(pos, 1)];
  return isAbove(...rows) ? rows : null;
}

/** The head of the selection is on the last row of its block (the first, going up). */
function onLastRow(view: EditorView, $head: ResolvedPos, way: Way, drawnAbove: boolean): boolean {
  const rows = rowsAtWrap(view, $head);
  const row = rows ? rows[drawnAbove ? 0 : 1] : view.coordsAtPos($head.pos, 1);
  return way > 0 ? !isAbove(row, view.coordsAtPos($head.end(), -1)) : !isAbove(view.coordsAtPos($head.start(), 1), row);
}

const extendTo = (view: EditorView, head: number) =>
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.selection.anchor, head)).scrollIntoView());

/** Shift with the up or down arrow. `came` is the key pressed before this one, or null after the mouse. */
function extendByRow(view: EditorView, way: Way, came: string | null): boolean {
  const { selection, doc } = view.state;
  if (!(selection instanceof TextSelection) || !selection.$head.parent.isTextblock) return false;
  const { $head, head, anchor, empty } = selection;
  const shown = view.dom.ownerDocument.getSelection();
  const back = !empty && head > anchor !== way > 0;
  // A word taken with a double click has no end that moves: the browser moves the end the key points to.
  if (back && !came && shown?.direction === 'none') return false;
  // At a wrap, a caret that came by End or up from below is drawn at the end of the row above.
  if (!onLastRow(view, $head, way, came === 'End' || (came === 'ArrowUp' && head < anchor))) {
    const beyond = Selection.findFrom(doc.resolve(way > 0 ? $head.after() : $head.before()), way);
    if (empty || !beyond || cellAround(beyond.$head)?.pos === cellAround($head)?.pos) return false;
    // The table's own keys go by the end of the selection rather than its head, and would leave the row out.
    shown?.modify('extend', way > 0 ? 'forward' : 'backward', 'line');
    return true;
  }
  const table = tableDepth($head) ? null : tableNextTo($head, way);
  if (!table) return false;
  const past = textPastTables(doc, way > 0 ? table.pos + table.node.nodeSize : table.pos, way);
  if (past) {
    extendTo(view, past.pos);
    return true;
  }
  const { map } = TableMap.get(table.node);
  if (!empty || !map.length) return false;
  const ends = [table.pos + 1 + map[0]!, table.pos + 1 + map.at(-1)!] as const;
  view.dispatch(view.state.tr.setSelection(CellSelection.create(doc, ends[way > 0 ? 0 : 1], ends[way > 0 ? 1 : 0])));
  return true;
}

const isHidden = (view: EditorView, $pos: ResolvedPos): boolean => {
  const block = view.nodeDOM($pos.before(1));
  return block instanceof HTMLElement && !block.getClientRects().length;
};

const isIsolated = ($pos: ResolvedPos): boolean => Array.from({ length: $pos.depth }, (_, above) => $pos.node(above + 1)).some(block => block.type.spec.isolating);

/** Shift with the left or right arrow. */
function extendByLetter(view: EditorView, way: Way): boolean {
  const { selection, doc } = view.state;
  if (!(selection instanceof TextSelection) || !selection.$head.parent.inlineContent) return false;
  const { $head, $anchor } = selection;
  const side = way > 0 ? 'right' : 'left';
  if ($head.parentOffset !== (way > 0 ? $head.parent.content.size : 0) || !view.endOfTextblock(side)) return false;
  const depth = tableDepth($head);
  if (depth) {
    // Past the last cell the browser would leave the table and take the text above it.
    const cell = way > 0 && Selection.findFrom(doc.resolve($head.end(depth)), -1, true)?.head === $head.pos ? cellAround($head) : null;
    return !!cell && !nextCell(cell, 'horiz', 1);
  }
  const next = Selection.findFrom(doc.resolve(way > 0 ? $head.after() : $head.before()), way, true)?.$head;
  const nextDepth = next && tableDepth(next);
  if (!next || !nextDepth || isHidden(view, next)) return false;
  if (way > 0 && (tableDepth($anchor) || $anchor.pos < next.after(nextDepth))) return false;
  const table = tableNextTo($head, way);
  const past = table && textPastTables(doc, way > 0 ? table.pos + table.node.nodeSize : table.pos, way);
  if (past && (past.sameParent($anchor) || (!past.parent.type.spec.code && !isIsolated(past)))) extendTo(view, past.pos);
  return true;
}

const MODIFIERS: ReadonlySet<string> = new Set(['Shift', 'Control', 'Alt', 'Meta']);

export function selectByTables(): Plugin {
  let key: string | null = null;
  let came: string | null = null;
  return new Plugin({
    props: {
      createSelectionBetween(_view, $anchor, $head) {
        if ($anchor.pos === $head.pos || tableDepth($anchor) || !tableDepth($head)) return null;
        const selection = TextSelection.between($anchor, $head, $head.pos > $anchor.pos ? 1 : -1);
        const $end = dragEnd(selection.$anchor, selection.$head);
        return $end === selection.$head ? selection : TextSelection.create($anchor.doc, selection.anchor, $end.pos);
      },
      handleKeyDown(view, event) {
        if (!event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
        switch (event.key) {
          case 'ArrowDown':
            return extendByRow(view, 1, came);
          case 'ArrowUp':
            return extendByRow(view, -1, came);
          case 'ArrowRight':
            return extendByLetter(view, 1);
          case 'ArrowLeft':
            return extendByLetter(view, -1);
          default:
            return false;
        }
      },
      handleDOMEvents: {
        pointerdown() {
          key = came = null;
        },
        keydown(_view, event) {
          if (MODIFIERS.has(event.key)) return;
          came = key;
          key = event.metaKey && event.key === 'ArrowRight' ? 'End' : event.key;
        },
      },
    },
  });
}
