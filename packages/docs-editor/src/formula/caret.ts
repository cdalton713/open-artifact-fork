/**
 * The caret around formulas. A drawn formula is one thing to it: a key that would go into one selects it, Enter opens it
 * at its end, and in an open one Enter, Escape or an arrow past its end leaves. Pure: each answers the edit a key makes.
 */
import { type EditorState, Selection, TextSelection, type Transaction } from 'prosemirror-state';
import { type Formula, type Span, closedFormulas, isStruck, openFormula, setOpen, startedFormula, withoutFormula } from './formulas.ts';

export type Way = -1 | 1;

/** A key as the formulas read it. */
export type FormulaKey = { kind: 'delete'; way: Way; word?: boolean } | { kind: 'move'; way: Way; extend: boolean } | { kind: 'enter' } | { kind: 'escape' };

interface KeyLike {
  key: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}

/** What a key deletes: a letter, a word or a line, one way, also with the letters a Mac gives Control for it. */
function deletes(event: KeyLike, apple: boolean): FormulaKey | null {
  if (event.key === 'Backspace' || event.key === 'Delete') {
    const other = apple ? event.ctrlKey : event.altKey || event.metaKey;
    const word = (apple ? event.altKey : event.ctrlKey) && !event.metaKey;
    return other ? null : { kind: 'delete', way: event.key === 'Backspace' ? -1 : 1, ...(word ? { word } : {}) };
  }
  if (!apple || !event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return null;
  return event.key === 'h' ? { kind: 'delete', way: -1 } : event.key === 'd' ? { kind: 'delete', way: 1 } : null;
}

/** Which end of its line a key goes to: Home and End, and a Mac's Command with an arrow. */
export function lineEndKey(event: KeyLike, { apple, rightToLeft }: { apple: boolean; rightToLeft: () => boolean }): Way | null {
  if (event.altKey || event.ctrlKey || event.metaKey !== apple) return null;
  if (!apple) return event.key === 'Home' ? -1 : event.key === 'End' ? 1 : null;
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return null;
  return (event.key === 'ArrowRight') === rightToLeft() ? -1 : 1;
}

export function readKey(event: KeyLike, { apple, rightToLeft }: { apple: boolean; rightToLeft: () => boolean }): FormulaKey | null {
  const deletion = deletes(event, apple);
  if (deletion) return deletion;
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    const on = event.key === 'ArrowRight' ? 1 : -1;
    return { kind: 'move', way: rightToLeft() ? (on > 0 ? -1 : 1) : on, extend: event.shiftKey };
  }
  if (event.shiftKey) return null;
  return event.key === 'Enter' ? { kind: 'enter' } : event.key === 'Escape' ? { kind: 'escape' } : null;
}

/** Selects a formula, from the end the caret comes to. */
const select = (state: EditorState, { from, to }: Span, way: Way = 1): Transaction => state.tr.setSelection(way > 0 ? TextSelection.create(state.doc, from, to) : TextSelection.create(state.doc, to, from));
const caretAt = (state: EditorState, pos: number): Transaction => state.tr.setSelection(TextSelection.create(state.doc, pos));

/** The drawn formula that is all of the selection. */
export function selectedFormula(state: EditorState): Formula | null {
  const { from, to, empty } = state.selection;
  if (empty || !(state.selection instanceof TextSelection)) return null;
  return closedFormulas(state).find(each => each.from === from && each.to === to) ?? null;
}

/** The drawn formula right beside a place. */
const beside = (state: EditorState, pos: number, way: Way): Formula | null => closedFormulas(state).find(each => (way > 0 ? each.from : each.to) === pos) ?? null;

export const openAtEnd = (state: EditorState, formula: Formula): Transaction => setOpen(caretAt(state, formula.to), { from: formula.from, to: formula.to });

/** Out of the open formula with the caret at `pos`; what is typed next is text. */
function leave(state: EditorState, pos: number): Transaction {
  const tr = setOpen(caretAt(state, pos), null);
  return tr.setStoredMarks(withoutFormula(state.storedMarks ?? state.selection.$head.marks()));
}

/** Where the word at one end of `text` begins, by the browser's word rules: 0, the word is all there is before the end. */
function lastWord(text: string): number {
  let start = 0;
  for (const { index, isWordLike } of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)) if (isWordLike) start = index;
  return start;
}

/** A word taken out that ends at a formula: only up to it, since the browser goes on into its source; back over spaces, all of it. */
function deleteWord(state: EditorState, way: Way): Transaction | null {
  const { $head, head } = state.selection;
  const next = closedFormulas(state).filter(each => (way < 0 ? each.to < head && each.from >= $head.start() : each.from > head && each.to <= $head.end())).at(way < 0 ? -1 : 0);
  if (!next) return null;
  const between = way < 0 ? state.doc.textBetween(next.to, head, undefined, '\ufffc') : state.doc.textBetween(head, next.from, undefined, '\ufffc');
  if (!between.trim()) return state.tr.delete(way < 0 ? next.from : head, way < 0 ? head : next.from);
  const reaches = way < 0 ? lastWord(between) === 0 : lastWord([...between].reverse().join('')) === 0;
  if (!reaches || /\s/.test(way < 0 ? between.trimEnd() : between.trimStart())) return null;
  return way < 0 ? state.tr.delete(next.to, head) : state.tr.delete(head, next.from);
}

function deleteKey(state: EditorState, { way, word }: { way: Way; word?: boolean }, suggesting: boolean): Transaction | null {
  if (!state.selection.empty) return null;
  let at = state.selection.head;
  let next = beside(state, at, way);
  if (!next) return word && !suggesting ? deleteWord(state, way) : null;
  // Suggested to go already: on to what is past it.
  while (next && suggesting && isStruck(state.doc, next)) {
    at = way > 0 ? next.to : next.from;
    next = beside(state, at, way);
  }
  return at === state.selection.head && next ? select(state, next, way) : caretAt(state, at);
}

function moveKey(state: EditorState, way: Way, extend: boolean): Transaction | null {
  const { selection } = state;
  if (!(selection instanceof TextSelection)) return null;
  const { head, anchor, empty } = selection;
  const open = openFormula(state);
  if (extend) {
    const next = beside(state, head, way);
    return next && state.tr.setSelection(TextSelection.create(state.doc, anchor, way > 0 ? next.to : next.from));
  }
  if (!empty) {
    const selected = selectedFormula(state);
    return selected && caretAt(state, way > 0 ? selected.to : selected.from);
  }
  if (startedFormula(state) !== null || (open && head === (way > 0 ? open.to : open.from))) return leave(state, head);
  if (open && open.from <= head && head <= open.to) return null;
  const next = beside(state, head, way);
  if (next) return select(state, next, way);
  // At the edge of its block, past a formula: the browser finds no way on from there.
  const { $head } = selection;
  const atEdge = way > 0 ? $head.parentOffset === $head.parent.content.size : $head.parentOffset === 0;
  if (!atEdge || !beside(state, head, way > 0 ? -1 : 1) || !$head.depth) return null;
  const onward = Selection.findFrom(state.doc.resolve(way > 0 ? $head.after() : $head.before()), way);
  return onward && state.tr.setSelection(onward);
}

/** The edit a key makes on or beside a formula; null when the key does what it always does. */
export function formulaKeyEdit(state: EditorState, key: FormulaKey, { editable, suggesting }: { editable: boolean; suggesting: boolean }): Transaction | null {
  if (key.kind === 'move') return moveKey(state, key.way, key.extend);
  if (!editable) return null;
  if (key.kind === 'delete') return deleteKey(state, key, suggesting);
  const open = openFormula(state);
  const started = startedFormula(state);
  if (key.kind === 'enter') {
    const selected = selectedFormula(state);
    if (selected) return openAtEnd(state, selected);
    return open ? leave(state, open.to) : started === null ? null : leave(state, started);
  }
  if (open) return setOpen(select(state, open), null);
  return started === null ? null : leave(state, started);
}

/**
 * Where a selection goes that stands inside drawn formulas: a caret to the side `sideOf` says, else on in the way it
 * came; the ends of a longer one out to the formulas' own.
 */
export function outOfFormulas(state: EditorState, cameFrom: number, sideOf: (formula: Formula) => Way | null = () => null): TextSelection | null {
  const { selection, doc } = state;
  if (!(selection instanceof TextSelection)) return null;
  const holding = (pos: number) => closedFormulas(state).find(each => each.from < pos && pos < each.to);
  const { anchor, head, empty, from } = selection;
  if (empty) {
    const formula = holding(head);
    if (!formula) return null;
    const side = sideOf(formula) ?? (cameFrom <= formula.from ? 1 : cameFrom >= formula.to ? -1 : head - formula.from > formula.to - head ? 1 : -1);
    return TextSelection.create(doc, side > 0 ? formula.to : formula.from);
  }
  const out = (pos: number) => {
    const formula = holding(pos);
    return formula ? (pos === from ? formula.from : formula.to) : pos;
  };
  return holding(anchor) || holding(head) ? TextSelection.create(doc, out(anchor), out(head)) : null;
}
