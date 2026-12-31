/**
 * A web address pasted over selected words, or over cells with words in them, is their link. Over words that are an
 * address themselves it takes their place too, so what is read and what opens stay the same.
 */
import { closeHistory } from 'prosemirror-history';
import type { Mark, Slice } from 'prosemirror-model';
import { type EditorState, Plugin, TextSelection, type Transaction } from 'prosemirror-state';
import { CellSelection } from 'prosemirror-tables';
import { ADDRESS_MAX, holdsSuggestion, saysAddress, selectedAddress, webAddress, wordsOf } from '../editor/addresses.ts';
import { schema } from '../editor/schema.ts';
import { checkHref } from '../selbar/link-url.ts';

const linkType = schema.marks.link!;

const caretAt = (tr: Transaction, pos: number): Transaction => closeHistory(tr.setSelection(TextSelection.create(tr.doc, pos)).scrollIntoView());

/** Whether the paste brings a link that leads elsewhere than its words say. */
function leadsElsewhere(slice: Slice, href: string): boolean {
  let elsewhere = false;
  slice.content.descendants(node => {
    const link = linkType.isInSet(node.marks);
    elsewhere ||= !!link && link.attrs.href !== href;
  });
  return elsewhere;
}

/** Writes `next` over the address `old`, touching only what differs when one continues the other. */
function swap(state: EditorState, old: { from: number; to: number; words: string }, next: string): Transaction {
  const { tr, doc } = state;
  const { from, to, words } = old;
  const marksAfter = (pos: number): readonly Mark[] => doc.resolve(pos).nodeAfter!.marks;
  if (next.startsWith(words)) return tr.insert(to, schema.text(next.slice(words.length), marksAfter(to - 1)));
  if (words.startsWith(next)) return tr.delete(from + next.length, to);
  if (next.endsWith(words)) return tr.insert(from, schema.text(next.slice(0, -words.length), marksAfter(from)));
  if (words.endsWith(next)) return tr.delete(from, to - next.length);
  return tr.replaceWith(from, to, schema.text(next, marksAfter(from)));
}

/** What pasting `slice` over the selection does when it is one web address, or null for an ordinary paste. */
export function pasteAddress(state: EditorState, slice: Slice, suggesting: boolean): Transaction | null {
  const { selection, doc } = state;
  const overCells = selection instanceof CellSelection && !suggesting;
  if ((!(selection instanceof TextSelection) && !overCells) || selection.empty) return null;
  const pasted = wordsOf(slice.content).trim();
  if (!pasted || pasted.length > ADDRESS_MAX || /[\s\ufffc]/.test(pasted)) return null;
  const address = webAddress(pasted);
  if (address?.text !== pasted) return null;
  const checked = checkHref(address.href, suggesting);
  if (!('href' in checked)) return null;
  const link = linkType.create({ href: checked.href });
  const withScheme = /^https?:/i.test(pasted);

  const old = selectedAddress(state);
  if (old && old.words !== pasted && (/^https?:/i.test(old.words) || !saysAddress(old.words, pasted)) && (withScheme || !leadsElsewhere(slice, address.href))) {
    if (holdsSuggestion(doc, old.from, old.to)) return null;
    const end = old.from + pasted.length;
    // A suggestion strikes the old address and adds the other, whole.
    if (suggesting) return caretAt(state.tr.replaceWith(old.from, old.to, schema.text(pasted, link.addToSet(doc.nodeAt(old.from)!.marks))), end);
    return caretAt(swap(state, old, pasted).addMark(old.from, end, link), end);
  }

  if (!withScheme) return null;
  const { tr } = state;
  let end: number | null = null;
  for (const { $from, $to } of selection.ranges) {
    doc.nodesBetween($from.pos, $to.pos, (node, pos, parent) => {
      if (node.isText && parent!.type.allowsMarkType(linkType)) end = Math.min(pos + node.nodeSize, $to.pos);
    });
    tr.addMark($from.pos, $to.pos, link);
  }
  if (end === null) return null;
  return overCells ? closeHistory(tr) : caretAt(tr, end);
}

export function addressPastePlugin(suggesting: () => boolean): Plugin {
  return new Plugin({
    props: {
      handlePaste(view, _event, slice) {
        const tr = view.editable && pasteAddress(view.state, slice, suggesting());
        if (tr) view.dispatch(tr.setMeta('paste', true).setMeta('uiEvent', 'paste'));
        return !!tr;
      },
    },
  });
}
