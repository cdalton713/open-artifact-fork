/**
 * Backspace at the start of a line in a list or just below one, and Delete at a line's end in a list or above one or a
 * table. The words join the line beside them, so no empty item is left behind and no item is made for words that had
 * none. Enter in an item. While suggesting, these keys are suggestions (suggest/in-doc.ts).
 */
import { baseKeymap, chainCommands, joinForward } from 'prosemirror-commands';
import { closeHistory } from 'prosemirror-history';
import { keymap } from 'prosemirror-keymap';
import type { Node as PMNode, ResolvedPos } from 'prosemirror-model';
import { splitListItem } from 'prosemirror-schema-list';
import { type Command, type EditorState, type Plugin, Selection, TextSelection, type Transaction } from 'prosemirror-state';
import { suggestingNow } from '../suggest/mode.ts';
import { outdent } from './commands.ts';
import { isTable, schema } from './schema.ts';

const { nodes } = schema;

/** A line of words: a paragraph or a heading. */
const isLine = (node: PMNode | null | undefined): boolean => node?.type === nodes.paragraph;
const isList = (node: PMNode | null | undefined): boolean => node?.type === nodes.list;
const holdsList = (item: PMNode): boolean => item.children.some(isList);
const inSuggestion = ($pos: ResolvedPos): boolean => Array.from({ length: $pos.depth }, (_, i) => $pos.node(i + 1)).some(node => node.attrs.suggestId);

/** The item whose own blocks the caret's line is among. */
interface InItem {
  item: PMNode;
  list: PMNode;
  /** Which block of the item the line is. */
  block: number;
  /** Which item of the list it is. */
  index: number;
  /** The list stands in an item of another list. */
  nested: boolean;
}

function itemOf($pos: ResolvedPos): InItem | null {
  if ($pos.depth < 3 || $pos.node(-1).type !== nodes.listItem) return null;
  return { item: $pos.node(-1), list: $pos.node(-2), block: $pos.index(-1), index: $pos.index(-2), nested: $pos.node(-3).type === nodes.listItem };
}

/** The caret in a line, where these keys apply. */
function caretInLine({ selection }: EditorState, edge: 'start' | 'end'): ResolvedPos | null {
  if (suggestingNow() || !(selection instanceof TextSelection) || !selection.empty) return null;
  const { $from } = selection;
  return isLine($from.parent) && $from.parentOffset === (edge === 'start' ? 0 : $from.parent.content.size) && !inSuggestion($from) ? $from : null;
}

/** An edit Undo takes back by itself. */
function alone(dispatch: (tr: Transaction) => void, tr: Transaction): void {
  dispatch(closeHistory(tr.scrollIntoView()));
}

const caretBefore = (doc: PMNode, pos: number): Selection | null => Selection.findFrom(doc.resolve(pos), -1, true);

/**
 * Takes out the line at `$line`. Two numbered lists it stood between become one and count on; two lists of any one kind
 * do when the line was empty.
 */
function removeLine(tr: Transaction, $line: ResolvedPos, depth = $line.depth): Transaction {
  const from = $line.before(depth);
  tr.delete(from, $line.after(depth));
  const { nodeBefore: above, nodeAfter: below } = tr.doc.resolve(from);
  if (!above || !below || !isList(above) || !isList(below) || above.attrs.kind !== below.attrs.kind || above.attrs.suggestId || below.attrs.suggestId) return tr;
  return above.attrs.kind === 'ordered' || $line.parent.content.size === 0 ? tr.join(from) : tr;
}

/** Out of its list, or one level up. */
const lift: Command = (state, dispatch) => outdent(state, dispatch && (tr => alone(dispatch, tr)));

/** An empty item between others, under an item with a list of its own: joining would put it in that list, so it goes. */
function dropEmptyItem(state: EditorState, dispatch: ((tr: Transaction) => void) | undefined, $from: ResolvedPos): boolean {
  const [from, to] = [$from.before(-1), $from.after(-1)];
  const caret = caretBefore(state.doc, from);
  if (!caret) return false;
  if (dispatch) {
    const tr = state.tr.delete(from, to);
    alone(dispatch, tr.setSelection(caret.map(tr.doc, tr.mapping)));
  }
  return true;
}

function atItemStart(state: EditorState, dispatch: ((tr: Transaction) => void) | undefined, $from: ResolvedPos, at: InItem): boolean {
  const { item, list, index, nested } = at;
  const above = index > 0 ? list.child(index - 1) : null;
  const last = index === list.childCount - 1;
  const empty = $from.parent.content.size === 0;
  if (item.childCount === 1 && last && !empty && !nested && above?.firstChild?.content.size !== 0) {
    const next = $from.node(-3).maybeChild($from.index(-3) + 1);
    if (!(isList(next) && next?.attrs.kind === list.attrs.kind)) return lift(state, dispatch);
  }
  if (above && !holdsList(above)) {
    if (!isLine(above.lastChild)) return false;
    if (dispatch) alone(dispatch, state.tr.join($from.before(-1), 2));
    return true;
  }
  if (above && empty && item.childCount === 1 && !last) return dropEmptyItem(state, dispatch, $from);
  if (lift(state, dispatch)) return true;
  // Another list right after this one in the same item holds it there. A list of one gives way to its words; in a longer
  // one the caret goes up.
  if (list.childCount === 1) {
    if (dispatch) {
      const tr = state.tr.replaceWith($from.before(-2), $from.after(-2), item.content);
      alone(dispatch, tr.setSelection(TextSelection.create(tr.doc, $from.pos - 2)));
    }
    return true;
  }
  const caret = caretBefore(state.doc, $from.before(-2));
  if (caret) dispatch?.(state.tr.setSelection(caret).scrollIntoView());
  return caret !== null;
}

function atLaterBlock(state: EditorState, dispatch: ((tr: Transaction) => void) | undefined, $from: ResolvedPos, { item, block }: InItem): boolean {
  if (isLine(item.child(block - 1))) return false;
  if ($from.parent.content.size) return lift(state, dispatch);
  const caret = caretBefore(state.doc, $from.before());
  if (!caret) return false;
  if (dispatch) {
    const tr = state.tr;
    // The line after a table that ends the item stays, to write on.
    if (!isTable(item.child(block - 1)) || isLine(item.maybeChild(block + 1))) tr.delete($from.before(), $from.after());
    alone(dispatch, tr.setSelection(caret.map(tr.doc, tr.mapping)));
  }
  return true;
}

/** A line right under a list: its words go on the list's last line. */
function underList(state: EditorState, dispatch: ((tr: Transaction) => void) | undefined, $from: ResolvedPos): boolean {
  const index = $from.index(-1);
  let node = index > 0 ? $from.node(-1).child(index - 1) : null;
  if (!isList(node)) return false;
  let end = $from.before();
  while (node && !isLine(node)) {
    if (!isList(node) && node.type !== nodes.listItem) return false;
    end -= 1;
    node = node.lastChild;
  }
  end -= 1;
  if (inSuggestion(state.doc.resolve(end))) return false;
  if (dispatch) {
    const tr = removeLine(state.tr, $from).insert(end, $from.parent.content);
    alone(dispatch, tr.setSelection(TextSelection.create(tr.doc, end)));
  }
  return true;
}

export const backspaceByList: Command = (state, dispatch) => {
  const $from = caretInLine(state, 'start');
  if (!$from) return false;
  const at = itemOf($from);
  if (!at) return $from.depth > 0 && underList(state, dispatch, $from);
  return at.block === 0 ? atItemStart(state, dispatch, $from, at) : atLaterBlock(state, dispatch, $from, at);
};

/** What comes after the block the caret is in: the position before it, or a cell's edge the caret stays within. */
function after($from: ResolvedPos): { pos: number; node: PMNode; depth: number } | 'edge' | null {
  for (let depth = $from.depth - 1; depth >= 0; depth--) {
    const parent = $from.node(depth);
    const node = parent.maybeChild($from.index(depth) + 1);
    if (node) return { pos: $from.after(depth + 1), node, depth };
    if (parent.type.spec.isolating) return 'edge';
  }
  return null;
}

/**
 * The words of the next line outside the list, moved up to the caret. What held only that line goes with it; a line that
 * can't leave its place, as an item's own line over a list, stays, and so does the caret.
 */
function wordsUp(state: EditorState, dispatch: ((tr: Transaction) => void) | undefined, $from: ResolvedPos, next: { pos: number; node: PMNode }): boolean {
  let { pos, node } = next;
  if (node.isAtom) return false;
  while (!node.isTextblock) {
    if (node.type.spec.isolating || !node.firstChild) return true;
    node = node.firstChild;
    pos += 1;
  }
  const $line = state.doc.resolve(pos + 1);
  if (!isLine(node) || inSuggestion($line)) return true;
  let depth = $line.depth;
  while (pos > next.pos && $line.node(depth - 1).childCount === 1) {
    depth -= 1;
    pos -= 1;
  }
  const holder = $line.node(depth - 1);
  const index = $line.index(depth - 1);
  if (!holder.canReplace(index, index + 1)) return true;
  if (dispatch) {
    const code = $from.parent.type.spec.code;
    const tr = removeLine(state.tr, $line, depth);
    if (code) tr.insertText(node.textBetween(0, node.content.size, undefined, '\n'), $from.pos);
    else tr.insert($from.pos, node.content);
    alone(dispatch, tr.setSelection(TextSelection.create(tr.doc, $from.pos)));
  }
  return true;
}

/** The caret at the end of a code block that ends an item: the next item's words go on in the code. */
const codeEndsItem = ({ selection }: EditorState): ResolvedPos | null => {
  const { $from, empty } = selection;
  const at = itemOf($from);
  if (suggestingNow() || !at || !empty || $from.parent.type !== nodes.codeBlock || $from.parentOffset < $from.parent.content.size) return null;
  return at.block === at.item.childCount - 1 && !inSuggestion($from) ? $from : null;
};

export const deleteByList: Command = (state, dispatch, view) => {
  const $code = codeEndsItem(state);
  const under = $code && after($code);
  if ($code && under && under !== 'edge') return wordsUp(state, dispatch, $code, under);
  const $from = caretInLine(state, 'end');
  if (!$from) return false;
  const at = itemOf($from);
  const next = after($from);
  if (!next) return false;
  if (next === 'edge') return at !== null;
  if (!at) {
    if (isList(next.node) && $from.parent.content.size === 0) {
      if (dispatch) {
        const caret = Selection.near(state.doc.resolve(next.pos), 1);
        const tr = removeLine(state.tr, $from);
        alone(dispatch, tr.setSelection(caret.map(tr.doc, tr.mapping)));
      }
      return true;
    }
    if (isList(next.node)) return joinForward(state, dispatch, view) || true;
    return isTable(next.node) && $from.parent.content.size > 0;
  }
  // A list of its own under it, which stays when its first item can't come out, or a line.
  if (next.depth === $from.depth - 1) return isList(next.node) && (joinForward(state, dispatch, view) || true);
  if (next.depth === $from.depth - 2) {
    if (!isLine(next.node.firstChild)) return false;
    if (dispatch) alone(dispatch, state.tr.join(next.pos, 2));
    return true;
  }
  return wordsUp(state, dispatch, $from, next);
};

/** The caret is in an item's empty last line, which Enter takes out of the item. */
const inSpareLine = ($from: ResolvedPos, at: InItem): boolean => $from.parent.content.size === 0 && at.block === at.item.childCount - 1;

/** Enter at the start of an item's later line: that line and what follows it make the next item. */
const itemFromLine: Command = (state, dispatch) => {
  const $from = caretInLine(state, 'start');
  const at = $from && itemOf($from);
  if (!$from || !at || at.block === 0 || inSpareLine($from, at)) return false;
  if (dispatch) dispatch(state.tr.split($from.before(), 1, [{ type: nodes.listItem!, attrs: { ...at.item.attrs, bid: null } }]).scrollIntoView());
  return true;
};

const splitAnywhere = chainCommands(itemFromLine, splitListItem(nodes.listItem!));

/** Enter in a later line of an item breaks the line there, but for one that starts at the caret and the end of the last. */
function staysInItem(state: EditorState, $from: ResolvedPos, at: InItem): boolean {
  if (at.block === 0 || itemFromLine(state)) return false;
  const line = caretInLine(state, 'end');
  return !line || $from.parentOffset === 0 || !!$from.parent.attrs.heading || at.block < at.item.childCount - 1;
}

/** Enter in an item. The words of a ticked task stay done, and the task made beside them is still to do. */
export const splitItem: Command = (state, dispatch, view) => {
  const { $from, $to } = state.selection;
  const at = itemOf($from);
  if (at && staysInItem(state, $from, at)) return false;
  if (!dispatch || !at?.item.attrs.checked || inSpareLine($from, at)) return splitAnywhere(state, dispatch, view);
  const above = $from.before(-1);
  const overWords = at.block === 0 && $from.parentOffset === 0 && $to.parentOffset < $to.parent.content.size;
  return splitAnywhere(state, tr => dispatch(tr.setNodeAttribute(overWords ? above : above + tr.doc.nodeAt(above)!.nodeSize, 'checked', false)), view);
};

const keys = Object.keys(baseKeymap);
/** The keys that delete backwards, as many as there are on this keyboard. */
export const BACK_KEYS = keys.filter(key => /Backspace$|^Ctrl-h$/.test(key) && key !== 'Ctrl-Alt-Backspace');

/** The keys that delete, in and around lists. */
export function listKeys(): Plugin {
  const forward = keys.filter(key => /Delete$|^Ctrl-d$|^Alt-d$|^Ctrl-Alt-Backspace$/.test(key));
  return keymap(Object.fromEntries([...BACK_KEYS.map(key => [key, backspaceByList]), ...forward.map(key => [key, deleteByList])]));
}
