/**
 * Words typed over a link's words are in the link too, up to the first space or punctuation, unless the link shows its
 * own address, or another address is what is being typed. Over only the last of its words, and in Suggesting, the new
 * words are plain.
 */
import type { Mark, Node as PMNode } from 'prosemirror-model';
import { type EditorState, Plugin, PluginKey, type Transaction } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { saysPartOf } from './addresses.ts';
import { isSuggestionMark, schema } from './schema.ts';

/** The link the words before the caret were typed into, and where they begin. */
interface Retyping {
  link: Mark;
  from: number;
}

const retyping = new PluginKey<Retyping | null>('docRetypedLink');

const linkOn = (node: PMNode | null): Mark | undefined => schema.marks.link!.isInSet(node?.marks ?? []);

/** The one link all of these words are in, when it reads as words. */
function linkOver({ doc }: EditorState, from: number, to: number): Mark | null {
  const $from = doc.resolve(from);
  const link = linkOn($from.nodeAfter);
  if (!link || to > $from.end()) return null;
  let within = true;
  doc.nodesBetween(from, to, node => {
    if (node.isInline) within &&= node.isText && link.isInSet(node.marks) && !node.marks.some(isSuggestionMark);
  });
  if (!within) return null;
  const { parent } = $from;
  const linked = parent.children.map(node => link.isInSet(node.marks));
  const first = linked.lastIndexOf(false, $from.index()) + 1;
  const past = linked.indexOf(false, first);
  const [starts, end] = [$from.posAtIndex(first), $from.posAtIndex(past < 0 ? parent.childCount : past)];
  return (from > starts && to === end) || saysPartOf(doc.textBetween(starts, end), link.attrs.href) ? null : link;
}

const ENDS_WORDS = /[\s.,;:!?)@]/;
const STARTS_ADDRESS = /^(?:https?:|www\.|\S*@)$/i;

type Write = (tr: Transaction) => Transaction;

/** An address begun with `text` where a link's words were: what is typed of it so far leaves the link. */
function addressBegun({ doc }: EditorState, { from, link }: Retyping, at: number, text: string): Write | null {
  return STARTS_ADDRESS.test(doc.textBetween(from, at) + text) ? tr => tr.removeMark(from, at, link).insertText(text, at) : null;
}

function typedInLink(state: EditorState, from: number, to: number, text: string): Write | null {
  const begun = from === to && from === state.selection.from ? retyping.getState(state) : null;
  const address = begun ? addressBegun(state, begun, to, text) : null;
  if (address || ENDS_WORDS.test(text)) return address;
  const replaced = from < to ? state.doc.nodeAt(from) : null;
  const link = replaced ? linkOver(state, from, to) : begun?.link;
  const looks = state.storedMarks ?? replaced?.marks ?? state.selection.$from.marks();
  return link ? tr => tr.setStoredMarks(link.addToSet(looks)).insertText(text, from, to).setMeta(retyping, { link, from: begun?.from ?? from } satisfies Retyping) : null;
}

export function retypedLinks(suggesting: () => boolean): Plugin {
  let passing = false;
  return new Plugin<Retyping | null>({
    key: retyping,
    state: {
      init: () => null,
      apply(tr, before, _was, { selection }) {
        const moved = before && (tr.docChanged || !tr.selectionSet) ? { ...before, from: tr.mapping.map(before.from, -1) } : null;
        const now = (tr.getMeta(retyping) as Retyping | undefined) ?? moved;
        return now && selection.empty && now.link.isInSet(selection.$from.nodeBefore?.marks ?? []) ? now : null;
      },
    },
    props: {
      handleTextInput(view: EditorView, from, to, text) {
        if (passing || view.composing || suggesting()) return false;
        const write = typedInLink(view.state, from, to, text);
        if (!write) return false;
        const typed = () => write(view.state.tr).scrollIntoView();
        passing = true;
        try {
          if (!view.someProp('handleTextInput', handle => handle(view, from, to, text, typed))) view.dispatch(typed());
        } finally {
          passing = false;
        }
        return true;
      },
    },
  });
}
