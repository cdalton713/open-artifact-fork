/**
 * Editing across the edge of a table. What is typed, deleted, cut or dropped elsewhere from a selection that begins and
 * ends in different cells, or has one end in a table, empties the cells it covers and leaves the table as it is.
 * Backspace in front of the words under a table puts the caret in its last cell first. Over picked cells it deletes the
 * rows or columns that are picked whole.
 */
import { isApplePlatform } from '@openartifactsai/editor-kit';
import { isComposingKey } from '@openartifactsai/ui/keys';
import { GapCursor } from 'prosemirror-gapcursor';
import { undoInputRule } from 'prosemirror-inputrules';
import { type EditorState, NodeSelection, Plugin, Selection, TextSelection } from 'prosemirror-state';
import { CellSelection, deleteCellSelection, deleteColumn, deleteRow, deleteTable, selectedRect, TableMap } from 'prosemirror-tables';
import { dropPoint } from 'prosemirror-transform';
import type { EditorView } from 'prosemirror-view';
import { suggestingNow } from '../suggest/mode.ts';
import { BY_CELL, clearAcross, emptyCells } from './across-cells.ts';
import { toggleChecked } from './commands.ts';
import { isTable, schema } from './schema.ts';

const { nodes } = schema;
/** The end of the last cell of the table right above, for a caret in front of the words under it, or in the gap there. */
export function intoTableAbove(state: EditorState): Selection | null {
  const { selection, doc } = state;
  const { $from } = selection;
  const gap = selection instanceof GapCursor;
  if (!gap) {
    if (!(selection instanceof TextSelection) || !selection.empty || $from.parentOffset || !$from.parent.content.size) return null;
    if ($from.node(-1).type === nodes.listItem) return null;
  }
  let end = gap ? $from.pos : $from.before();
  let above = doc.resolve(end).nodeBefore;
  const holders = gap ? [nodes.list, nodes.listItem, nodes.blockquote] : [nodes.list, nodes.listItem];
  while (above?.lastChild && holders.includes(above.type)) {
    above = above.lastChild;
    end -= 1;
  }
  if (!above) return null;
  if (gap && end < $from.pos && above.isAtom && NodeSelection.isSelectable(above)) return NodeSelection.create(doc, end - above.nodeSize);
  return isTable(above) && !undoInputRule(state) ? Selection.findFrom(doc.resolve(end - 1), -1, true) : null;
}

/** The start of the first cell of the table right below, for a caret in the gap above it. */
function intoTableBelow({ selection, doc }: EditorState): Selection | null {
  const { $from } = selection;
  const below = $from.nodeAfter;
  return selection instanceof GapCursor && below && isTable(below) ? Selection.findFrom(doc.resolve($from.pos + 1), 1, true) : null;
}

/** Which way a key deletes, if it does. */
function erases({ key, code, ctrlKey }: KeyboardEvent): -1 | 0 | 1 {
  if (key === 'Backspace') return -1;
  if (key === 'Delete') return 1;
  if (!ctrlKey || !isApplePlatform()) return 0;
  return code === 'KeyH' ? -1 : code === 'KeyD' ? 1 : 0;
}

/** Picked cells deleted: whole rows, whole columns or all of the table go; any others are emptied and stay picked. */
function takeOutCells(editor: EditorView, selection: CellSelection): void {
  const [rows, columns] = [selection.isRowSelection(), selection.isColSelection()];
  const command = rows && columns ? deleteTable : rows ? deleteRow : columns ? deleteColumn : deleteCellSelection;
  const { tableStart, top, left } = selectedRect(editor.state);
  command(editor.state, tr => {
    // The caret goes to the row or column that took the place of what went, or to the last one there is now.
    const table = rows !== columns ? tr.doc.nodeAt(tableStart - 1) : null;
    if (table) {
      const { map, width, height } = TableMap.get(table);
      const cell = rows ? Math.min(top, height - 1) * width : Math.min(left, width - 1);
      tr.setSelection(Selection.near(tr.doc.resolve(tableStart + map[cell]! + 1)));
    }
    editor.dispatch(tr.scrollIntoView());
  });
}

/** Writes `text` over picked cells, or over words in more than one cell. */
function writeOver(editor: EditorView, text: string): boolean {
  if (editor.composing || suggestingNow()) return false;
  const { state } = editor;
  const tr = state.selection instanceof CellSelection ? emptyCells(state, state.selection) : clearAcross(state);
  if (!tr) return false;
  editor.dispatch(tr.insertText(text).scrollIntoView());
  return true;
}

/** Moves what is dragged across cells to `at`. */
function moveAcross(view: EditorView, at: number): void {
  const { state } = view;
  const { from, to } = state.selection;
  const tr = clearAcross(state);
  if (!tr || (at > from && at < to)) return;
  const slice = state.selection.content();
  const place = tr.mapping.map(at);
  const point = dropPoint(tr.doc, place, slice) ?? place;
  tr.replaceRange(point, point, slice);
  view.focus();
  view.dispatch(tr.setSelection(Selection.near(tr.doc.resolve(tr.mapping.slice(tr.mapping.maps.length - 1).map(point)), -1)).setMeta('uiEvent', 'drop'));
}

export function tableEdges(): Plugin {
  let view: EditorView | null = null;
  /** The key that moved the caret into a table is still down: it takes no words there until it is let go. */
  let held = false;
  return new Plugin({
    view(editor) {
      view = editor;
      return { destroy: () => (view = null) };
    },
    props: {
      handleDOMEvents: {
        keydown(_view, event) {
          if (!event.repeat && !['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) held = false;
          return false;
        },
        // An emoji or a dictated word comes without a key, and the browser writes none across cells.
        beforeinput(editor, event) {
          if (event.inputType !== 'insertText' || !event.data || !editor.editable || !writeOver(editor, event.data)) return false;
          event.preventDefault();
          return true;
        },
      },
      handleKeyDown(editor, event) {
        if (suggestingNow() || isComposingKey(event)) return false;
        const { state } = editor;
        const way = erases(event);
        if (way && held && event.repeat) return true;
        if (state.selection instanceof CellSelection) {
          if (way) takeOutCells(editor, state.selection);
          return way !== 0 || (event.key === 'Enter' && event.shiftKey);
        }
        const enters = event.key === 'Enter' && !event.altKey && !((event.metaKey || event.ctrlKey) && toggleChecked(state));
        const cleared = way || enters ? clearAcross(state) : null;
        if (cleared) {
          editor.dispatch(cleared.scrollIntoView());
          return true;
        }
        const next = way ? (way < 0 ? intoTableAbove(state) : intoTableBelow(state)) : null;
        if (!next) return false;
        if (!event.repeat) {
          editor.dispatch(state.tr.setSelection(next).scrollIntoView());
          held = true;
        }
        return true;
      },
      handleTextInput: (editor, _from, _to, text) => writeOver(editor, text),
      handleDrop(editor, event, _slice, moved) {
        const dragged = editor.dragging as { node?: NodeSelection } | null;
        if (!moved || !dragged || dragged.node || suggestingNow() || !clearAcross(editor.state)) return false;
        const at = editor.posAtCoords({ left: event.clientX, top: event.clientY });
        if (at) moveAcross(editor, at.pos);
        return true;
      },
    },
    filterTransaction(tr, state) {
      if (tr.getMeta('uiEvent') !== 'cut' || tr.getMeta(BY_CELL) || suggestingNow() || !clearAcross(state)) return true;
      // Once this one is done with, the cut is made cell by cell.
      queueMicrotask(() => {
        const cleared = view && !view.isDestroyed && view.state.doc.eq(state.doc) ? clearAcross(view.state) : null;
        if (cleared) view?.dispatch(cleared.scrollIntoView().setMeta('uiEvent', 'cut'));
      });
      return false;
    },
  });
}
