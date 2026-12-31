/**
 * Enter pressed while a word is composed is the browser's to carry out in Safari. In a list item that holds more than its
 * line it leaves the rest with the first half, where Enter sends it on with the second. Its change is turned down, and
 * Enter pressed for the editor instead.
 */
import { type EditorState, Plugin, TextSelection, type Transaction } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { isSyncedTransaction } from './binding.ts';
import { schema } from './schema.ts';

/** Only what the browser did to the page says no more of itself than which word it belongs to. */
const saysMore = (tr: Transaction): boolean => ['appendedTransaction', 'addToHistory', 'paste', 'uiEvent', 'history$'].some(key => tr.getMeta(key) !== undefined);

/** Whether the change cuts the first line of a list item in two at the caret and leaves all below it with the first half. */
export function splitsItem(tr: Transaction, { doc, selection }: EditorState): boolean {
  const { $from: $caret, empty } = selection;
  if (!empty || $caret.depth < 2 || tr.steps.length !== 1 || isSyncedTransaction(tr) || saysMore(tr)) return false;
  const line = $caret.parent;
  const item = $caret.node(-1);
  if (item.type !== schema.nodes.listItem || $caret.index(-1) || item.childCount < 2 || !line.isTextblock) return false;
  const at = $caret.before(-1);
  const first = tr.doc.nodeAt(at);
  const second = first && tr.doc.nodeAt(at + first.nodeSize);
  if (!second || second.type !== item.type || tr.doc.content.size !== doc.content.size + 4) return false;
  const [head, tail] = [first.firstChild!, second.firstChild!];
  return (
    second.childCount === 1 &&
    head.type === line.type &&
    tail.type === line.type &&
    head.content.eq(line.content.cut(0, $caret.parentOffset)) &&
    tail.content.eq(line.content.cut($caret.parentOffset)) &&
    first.content.cut(head.nodeSize).eq(item.content.cut(line.nodeSize))
  );
}

function pressEnter(view: EditorView): boolean {
  const { tr, storedMarks, selection } = view.state;
  // The editor lets go of the word it takes the browser to be composing.
  if (view.composing) view.dispatch(tr.setStoredMarks(storedMarks ?? selection.$from.marks()));
  const enter = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true });
  return !!view.someProp('handleKeyDown', handle => handle(view, enter));
}

export function browserSplit(): Plugin {
  let view: EditorView | null = null;
  let allowed: Transaction | null = null;
  return new Plugin({
    view(editor) {
      view = editor;
      return { destroy: () => (view = null) };
    },
    filterTransaction(tr, state) {
      if (!view || view.state !== state || tr === allowed || !splitsItem(tr, state)) return true;
      const editor = view;
      const { bid } = state.selection.$from.parent.attrs;
      queueMicrotask(() => {
        if (editor.isDestroyed || editor.state.selection.$from.parent.attrs.bid !== bid) return;
        if (pressEnter(editor) || !editor.state.doc.eq(state.doc)) return;
        allowed = editor.state.tr.step(tr.steps[0]!);
        allowed.setSelection(TextSelection.create(allowed.doc, tr.selection.anchor, tr.selection.head)).scrollIntoView();
        editor.dispatch(allowed);
      });
      return false;
    },
  });
}
