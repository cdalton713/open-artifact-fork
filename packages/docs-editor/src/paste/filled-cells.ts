/** Cells filled by a paste, one by one from a table or all with the same: the caret goes after the words of the last. */
import type { Node as PMNode } from 'prosemirror-model';
import { Plugin, Selection } from 'prosemirror-state';
import { CellSelection } from 'prosemirror-tables';

export function afterCells(doc: PMNode, { ranges }: CellSelection): Selection {
  return Selection.near(doc.resolve(Math.max(...ranges.map(({ $to }) => $to.pos))), -1);
}

export function filledCells(): Plugin {
  let pasting = false;
  return new Plugin({
    props: {
      handlePaste() {
        pasting = true;
        queueMicrotask(() => (pasting = false));
        return false;
      },
    },
    appendTransaction(transactions, _before, { doc, selection, tr }) {
      if (!pasting || !(selection instanceof CellSelection) || !transactions.some(each => each.docChanged)) return null;
      pasting = false;
      return tr.setSelection(afterCells(doc, selection)).scrollIntoView();
    },
  });
}
