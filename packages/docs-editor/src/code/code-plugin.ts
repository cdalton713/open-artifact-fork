/** Keeps carets out of closed sources, carries the keys around them, marks what is wrong in open ones. */
import { nextItem } from '@openartifactsai/docs-core';
import { type EditorState, NodeSelection, Plugin, type Selection, TextSelection, type Transaction } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import { commentsKey, isDraft } from '../comments/plugin.ts';
import { isSyncedTransaction } from '../editor/binding.ts';
import { suggestingNow } from '../suggest/mode.ts';
import { arrowOntoClosed, besideClosed, closedAround, deleteOntoClosed, wayInto } from './closed-source.ts';
import { closedIn, codeBlocksIn, heldIn } from './code-view.ts';
import { renameLanguages } from './language-name.ts';
import { findLanguage } from './languages.ts';

const ARROWS: Record<string, { axis: 'horizontal' | 'vertical'; way: -1 | 1; edge: 'up' | 'down' | 'left' | 'right' }> = {
  ArrowUp: { axis: 'vertical', way: -1, edge: 'up' },
  ArrowDown: { axis: 'vertical', way: 1, edge: 'down' },
  ArrowLeft: { axis: 'horizontal', way: -1, edge: 'left' },
  ArrowRight: { axis: 'horizontal', way: 1, edge: 'right' },
};

const isHistory = (tr: Transaction): boolean => !!tr.getMeta('history$');

/** A caret sent out of closed sources this many times on end is given up on: the block is selected whole. */
const MOST_MOVES = 4;

/** Whether the line the selection is on runs from right to left, where the left arrow goes on in the text. */
function runsLeft(view: EditorView): boolean {
  const { $from, from } = view.state.selection;
  const block = view.nodeDOM($from.depth ? $from.before() : from);
  return getComputedStyle(block instanceof HTMLElement ? block : view.dom).direction === 'rtl';
}

function arrowKey(view: EditorView, { axis, way, edge }: (typeof ARROWS)[string]): boolean {
  const on = axis === 'horizontal' && runsLeft(view) ? (way > 0 ? -1 : 1) : way;
  const atEdge = view.state.selection instanceof TextSelection && view.endOfTextblock(edge);
  const next = arrowOntoClosed(view.state, { axis, way: on, atEdge }, closedIn(view));
  if (next === null) return false;
  if (next !== 'stay') view.dispatch(view.state.tr.setSelection(next).scrollIntoView());
  return true;
}

function enterInMarkdown(view: EditorView): boolean {
  const { $from, empty } = view.state.selection;
  if (!empty || !view.editable || $from.parent.type.name !== 'codeBlock' || findLanguage($from.parent.attrs.language as string | null)?.key !== 'markdown') return false;
  const before = $from.parent.textBetween(0, $from.parentOffset);
  const line = before.slice(before.lastIndexOf('\n') + 1);
  const start = nextItem(line);
  if (start === null) return false;
  view.dispatch(view.state.tr.insertText(`\n${start}`).scrollIntoView());
  return true;
}

export function codePlugin(): Plugin {
  /** An arrow key is on its way: a caret it brings into a closed source selects the block instead. */
  let arrowing = false;
  let moves = 0;
  let shown: EditorView | null = null;

  const leaveClosed = (view: EditorView, cameFrom: number | null): void => {
    const closed = closedIn(view);
    if (heldIn(view) || closedAround(view.state.selection, closed) === null) {
      moves = 0;
      return;
    }
    const byArrow = arrowing;
    queueMicrotask(() => {
      if (view.isDestroyed) return;
      const { doc, selection, tr } = view.state;
      const pos = closedAround(selection, closed);
      if (pos === null || heldIn(view)) return;
      const end = pos + doc.nodeAt(pos)!.nodeSize;
      const beside = byArrow || ++moves > MOST_MOVES ? null : besideClosed(doc, pos, wayInto(cameFrom, end), closed);
      if (!beside) moves = 0;
      tr.setSelection(beside ?? NodeSelection.create(doc, pos));
      view.dispatch(view.hasFocus() ? tr.scrollIntoView() : tr);
    });
  };

  /** A label held in a drawing is found again when its source changed; otherwise what to select instead. */
  const holdAgain = (transactions: readonly Transaction[], state: EditorState): Selection | null => {
    for (const block of shown ? codeBlocksIn(shown) : []) {
      const instead = block.press.followChange(state, (place, way) => transactions.reduce((at, tr) => tr.mapping.map(at, way), place));
      if (instead) return instead;
    }
    return null;
  };

  return new Plugin({
    // What is held in a drawing can't be cut out of its closed source, nor written over by an input method.
    filterTransaction: tr => (tr.getMeta('uiEvent') !== 'cut' && tr.getMeta('composition') === undefined) || !shown || !heldIn(shown),
    appendTransaction(transactions, _before, state) {
      const typed = transactions.filter(tr => tr.docChanged);
      if (!typed.length) return null;
      const instead = holdAgain(transactions, state);
      const renamed = typed.some(tr => isSyncedTransaction(tr) || isHistory(tr)) ? null : renameLanguages(transactions, state, suggestingNow());
      if (!instead) return renamed;
      const tr = renamed ?? state.tr;
      return tr.setSelection(TextSelection.between(tr.doc.resolve(tr.mapping.map(instead.from)), tr.doc.resolve(tr.mapping.map(instead.to))));
    },
    props: {
      handlePaste: view => heldIn(view) !== null,
      handleKeyDown(view, event) {
        const arrow = ARROWS[event.key];
        arrowing = !!arrow;
        if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || view.composing) return false;
        if (arrow) return arrowKey(view, arrow);
        if (event.key === 'Enter') return enterInMarkdown(view);
        if ((event.key !== 'Backspace' && event.key !== 'Delete') || !view.editable) return false;
        const tr = deleteOntoClosed(view.state, event.key === 'Backspace' ? -1 : 1, closedIn(view));
        if (tr) view.dispatch(tr);
        return tr !== null;
      },
      handleDOMEvents: {
        keydown: (view, event) => heldIn(view)?.press.key(event) ?? false,
        beforeinput: (view, event) => {
          if (!heldIn(view) || !/^(?:insert|delete)/.test(event.inputType)) return false;
          event.preventDefault();
          return true;
        },
        keyup: () => {
          arrowing = false;
          return false;
        },
        mousedown: () => {
          arrowing = false;
          return false;
        },
      },
      decorations(state) {
        const found: Decoration[] = [];
        for (const each of shown ? codeBlocksIn(shown) : []) {
          const { errorAt } = each;
          const pos = errorAt ? each.pos : undefined;
          const node = pos === undefined ? null : state.doc.nodeAt(pos);
          if (!errorAt || pos === undefined || node?.type.name !== 'codeBlock' || errorAt.to > node.content.size) continue;
          found.push(Decoration.inline(pos + 1 + errorAt.from, pos + 1 + errorAt.to, { class: 'code-error' }));
        }
        return found.length ? DecorationSet.create(state.doc, found) : null;
      },
    },
    view(editorView) {
      shown = editorView;
      const retheme = () => {
        for (const block of codeBlocksIn(editorView)) block.retheme();
      };
      const watcher = new MutationObserver(retheme);
      watcher.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
      const scheme = matchMedia('(prefers-color-scheme: dark)');
      scheme.addEventListener('change', retheme);
      // Words of a drawing go out as words, not as a piece of a code block.
      const onlyWords = (event: ClipboardEvent) => {
        const block = heldIn(editorView);
        if (block?.press.holdsWords(editorView.state.selection) && (editorView.hasFocus() || !editorView.editable)) event.clipboardData?.clearData('text/html');
      };
      window.addEventListener('copy', onlyWords);
      const away = () => void editorView.dom.toggleAttribute('data-away', !document.hasFocus());
      window.addEventListener('blur', away);
      window.addEventListener('focus', away);
      leaveClosed(editorView, null);
      return {
        update(view, before) {
          const comments = commentsKey.getState(view.state);
          const commentsBefore = commentsKey.getState(before);
          const still = before.selection.eq(view.state.selection) && before.doc.eq(view.state.doc);
          if (!still) {
            for (const block of codeBlocksIn(view)) {
              block.settle();
              block.markDrawing();
            }
            leaveClosed(view, before.selection.head);
          } else if (comments !== commentsBefore) for (const block of codeBlocksIn(view)) block.markDrawing();
          const opened = comments?.active;
          if (opened && opened !== commentsBefore?.active && !isDraft(opened)) for (const block of codeBlocksIn(view)) block.revealThread(opened);
        },
        destroy() {
          watcher.disconnect();
          scheme.removeEventListener('change', retheme);
          window.removeEventListener('copy', onlyWords);
          window.removeEventListener('blur', away);
          window.removeEventListener('focus', away);
          shown = null;
        },
      };
    },
  });
}
