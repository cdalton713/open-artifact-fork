/**
 * Writing over selected words with an input method. The browser composes inside what it writes over: a chip or a drawn
 * formula stays beside the new word, and Chrome leaves the word's first letter behind in a link. The selection goes
 * before the word begins.
 */
import type { Fragment, Node as PMNode } from 'prosemirror-model';
import { type EditorState, NodeSelection, Plugin, type Selection, TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { closedFormulas } from '../formula/formulas.ts';
import { clearAcross, crossesCells } from './across-cells.ts';
import { holdsSuggestion } from './addresses.ts';
import { schema } from './schema.ts';

/** How long after a word ends the editor has read it, ms. */
const READ_MS = 50;

const isChip = (node: PMNode): boolean => node.isInline && node.isAtom && !node.isText && node.type !== schema.nodes.hardBreak;

const suggested = ({ $from, $to }: Selection): boolean =>
  holdsSuggestion($from.doc, $from.pos, $to.pos) || Array.from({ length: $from.depth }, (_, above) => $from.node(above + 1)).some(block => block.attrs.suggestId);

function hasChip({ $from, $to }: Selection): boolean {
  let found = false;
  $from.parent.nodesBetween($from.parentOffset, $to.parentOffset, node => {
    found ||= isChip(node);
  });
  return found;
}

/** Words whose style ends with them, as a link does, or that open their line in a style the rest of it does not have. */
export function styleEndsInside(selection: Selection): boolean {
  const { $from, $to } = selection;
  const first = $from.nodeAfter;
  if (!first?.isText || suggested(selection)) return false;
  const end = $from.pos + first.nodeSize;
  const closed = first.marks.find(mark => mark.type.spec.inclusive === false);
  if (closed?.isInSet($to.nodeAfter?.marks ?? [])) return false;
  if (end >= $to.pos) return end === $to.pos && !!closed;
  return $from.parentOffset === 0 && $to.pos < $to.end() && first.marks.some(mark => mark.type.spec.inclusive !== false);
}

/** Whether the selection has to go before a word is composed in its place. */
export function clearsFirst(state: EditorState, chrome: boolean): boolean {
  const { selection } = state;
  if (selection instanceof NodeSelection) return isChip(selection.node);
  if (!(selection instanceof TextSelection) || selection.empty) return false;
  if (crossesCells(selection)) return true;
  if (closedFormulas(state).some(formula => formula.from < selection.to && selection.from < formula.to)) return true;
  if (!selection.$from.sameParent(selection.$to) || !selection.$from.parent.inlineContent) return false;
  return hasChip(selection) || (chrome && styleEndsInside(selection));
}

export function composeOver(suggesting: () => boolean, userAgent: string): Plugin {
  const chrome = /Chrome\//.test(userAgent);
  const android = /Android/.test(userAgent);
  /** The words that went, with their styles. */
  let gone: { from: number; words: Fragment } | null = null;
  let waits = false;

  const clear = (view: EditorView, styles: boolean) => {
    gone = null;
    if (!view.editable || suggesting() || !clearsFirst(view.state, styles)) return;
    const { selection, tr } = view.state;
    const { $from, $to, from } = selection;
    if (styles && selection instanceof TextSelection && styleEndsInside(selection)) gone = { from, words: $from.parent.content.cut($from.parentOffset, $to.parentOffset) };
    view.dispatch(clearAcross(view.state) ?? tr.deleteSelection());
  };

  return new Plugin({
    props: {
      handleDOMEvents: {
        compositionstart(view, { data }) {
          if (view.composing) return;
          // An Android keyboard composes each word anew as it is touched. Only an East Asian one writes over it.
          waits = chrome && android && data !== '';
          clear(view, chrome && !android && data !== '');
        },
        compositionupdate(view, { data }) {
          if (waits && data.charCodeAt(0) >= 0x3000) clear(view, true);
          waits = false;
        },
        compositionend(view, { data }) {
          const before = gone;
          gone = null;
          if (!before || data !== before.words.textBetween(0, before.words.size)) return;
          // The same words written again keep the styles they had.
          setTimeout(() => {
            if (view.isDestroyed || view.composing) return;
            const { doc, tr } = view.state;
            const to = before.from + data.length;
            if (to <= doc.content.size && doc.textBetween(before.from, to) === data) view.dispatch(tr.replaceWith(before.from, to, before.words));
          }, READ_MS);
        },
      },
    },
  });
}
