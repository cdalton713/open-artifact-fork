/**
 * `$…$` becomes a formula: as the next character is typed, at Enter, and in what is pasted (dollars.ts says where, and
 * docs-core's inline-math.ts what). In Suggesting mode the change is a suggestion as well.
 */
import { announce } from '@openartifactsai/editor-kit';
import { uiText } from '@openartifactsai/ui/language';
import { closeHistory } from 'prosemirror-history';
import type { Node as PMNode } from 'prosemirror-model';
import { type EditorState, TextSelection, type Transaction } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { commentsKey } from '../comments/plugin.ts';
import { contextOf, openOf, runPlan, takeBackSuggestion } from '../suggest/in-doc.ts';
import { suggestingNow } from '../suggest/mode.ts';
import { marksAt, planInsert, planRemove, textContent } from '../suggest/typing.ts';
import { type Turn, turn, turnAtCaret, turnsIn } from './dollars.ts';
import type { Span } from './formulas.ts';

const TURNED = uiText('Changed to a formula.');
const TURNED_TYPING = uiText('Changed to a formula. Press Backspace to undo.');
const LATEX = { type: 'code', attrs: { language: 'latex' } };

/** The person's last `$…$` turned by typing on, and how Backspace turns it back while nothing else has changed. */
const lastTurned = new WeakMap<EditorView, { doc: PMNode; head: number; suggesting: boolean; back(): void }>();

export function turnBack(view: EditorView): boolean {
  const last = lastTurned.get(view);
  lastTurned.delete(view);
  const { doc, selection } = view.state;
  if (!last || last.doc !== doc || last.suggesting !== suggestingNow() || !selection.empty || selection.head !== last.head) return false;
  last.back();
  return true;
}

const remember = (view: EditorView, back: () => void): void => void lastTurned.set(view, { doc: view.state.doc, head: view.state.selection.head, suggesting: suggestingNow(), back });

const caretTo = (view: EditorView, pos: number): void => view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)).setMeta('addToHistory', false));

/** Suggests the formula in place of its `$…$`: within the person's own addition, or as a suggestion of its own. */
function suggestTurn(view: EditorView, { from, to, tex, standing, added }: Turn): boolean {
  const open = openOf(view);
  if (!open) return false;
  if (standing === 'own') return runPlan(view, open, planInsert(contextOf(view.state, open), from, to, textContent(tex, [LATEX])));
  if (commentsKey.getState(view.state)?.ranges.some(range => range.from < to && range.to > from)) return false;
  for (const piece of added.toReversed()) if (!runPlan(view, open, planRemove(contextOf(view.state, open), piece.from, piece.to, -1))) return false;
  const end = added.reduce((at, piece) => at - (piece.to - piece.from), to);
  return runPlan(view, open, planInsert({ ...contextOf(view.state, open), mine: () => false }, from, end, textContent(tex, [LATEX])));
}

/** Takes the suggested formula away again, and puts back what the person had added to its `$…$`. */
async function suggestBack(view: EditorView, { to, added }: Turn, text: string): Promise<void> {
  await takeBackSuggestion(view);
  const open = openOf(view);
  if (!open || view.isDestroyed) return;
  for (const piece of added) runPlan(view, open, planInsert(contextOf(view.state, open), piece.from, piece.from, textContent(piece.text)));
  caretTo(view, to + text.length);
}

/** A character typed after `$…$`, in Suggesting mode: suggested as typed, then the formula with it. */
function typeSuggested(view: EditorView, pos: number, text: string): boolean {
  const open = openOf(view);
  if (!open) return false;
  const { mine } = contextOf(view.state, open);
  if (!turnAtCaret(view.state, text, mine)) return false;
  if (!runPlan(view, open, planInsert(contextOf(view.state, open), pos, pos, textContent(text, marksAt(view.state, pos))))) return true;
  const end = view.state.selection.head;
  caretTo(view, end - text.length);
  const found = turnAtCaret(view.state, text, mine);
  if (!found || !suggestTurn(view, found)) {
    caretTo(view, end);
    return true;
  }
  const after = view.state.selection.head;
  caretTo(view, after + text.length);
  announce(TURNED_TYPING);
  remember(view, () => {
    if (found.standing === 'saved') void suggestBack(view, found, text);
    else if (runPlan(view, open, planInsert(contextOf(view.state, open), after - found.tex.length, after, textContent(`$${found.tex}$`)))) caretTo(view, view.state.selection.head + text.length);
  });
  return true;
}

/** Takes a typed character when it ends a `$…$`. */
export function typeAfter(view: EditorView, from: number, to: number, text: string): boolean {
  if (from !== to || [...text].length !== 1 || view.composing || view.state.selection.head !== from) return false;
  if (suggestingNow()) return typeSuggested(view, from, text);
  const found = turnAtCaret(view.state, text, null);
  if (!found) return false;
  const typed = view.state.tr.insertText(text, from);
  const asTyped = typed.doc.slice(found.from, found.to + text.length);
  view.dispatch(closeHistory(turn(typed, found)).scrollIntoView());
  announce(TURNED_TYPING);
  remember(view, () => {
    const { tr } = view.state;
    tr.replace(found.from, found.to - 2 + text.length, asTyped);
    view.dispatch(closeHistory(tr.setSelection(TextSelection.create(tr.doc, found.to + text.length))).scrollIntoView());
  });
  return true;
}

/** Turns a `$…$` right before the caret, for the line break that follows. */
export function turnBeforeBreak(view: EditorView): void {
  const open = suggestingNow() ? openOf(view) : null;
  if (suggestingNow() && !open) return;
  const found = turnAtCaret(view.state, null, open && contextOf(view.state, open).mine);
  if (!found) return;
  if (open) {
    if (!suggestTurn(view, found)) return;
  } else view.dispatch(closeHistory(turn(view.state.tr, found)));
  announce(TURNED);
}

/** What a paste put in the doc. */
function pastedSpan(transactions: readonly Transaction[]): Span | null {
  let span: Span | null = null;
  for (const tr of transactions) {
    const pasted = tr.getMeta('uiEvent') === 'paste' || tr.getMeta('paste') === true;
    for (const map of tr.mapping.maps) {
      if (span) span = { from: map.map(span.from, -1), to: map.map(span.to, 1) };
      if (pasted) map.forEach((_from, _to, from, to) => (span = { from: Math.min(span?.from ?? from, from), to: Math.max(span?.to ?? to, to) }));
    }
  }
  return span;
}

/** Turns the formulas of a paste, as an edit of its own to undo. */
export function turnPasted(transactions: readonly Transaction[], state: EditorState): Transaction | null {
  if (suggestingNow()) return null;
  const span = pastedSpan(transactions);
  // Pasted words whose comments are still on their way with them stay as they are.
  const pending = commentsKey.getState(state)?.pending ?? [];
  const turns = span ? turnsIn(state, span, null).filter(({ from, to }) => !pending.some(place => place.from < to && place.to > from)) : [];
  if (!turns.length) return null;
  return closeHistory(turns.reduce(turn, state.tr));
}

/** Turns the formulas of what was just pasted as a suggestion, which holds the words from `from` to the caret. */
export function turnSuggestedPaste(view: EditorView, from: number): void {
  const open = openOf(view);
  if (!open) return;
  const span = { from, to: view.state.selection.head };
  for (const each of turnsIn(view.state, span, contextOf(view.state, open).mine)) {
    if (each.standing !== 'own') continue;
    const end = view.state.doc.content.size - view.state.selection.head;
    if (suggestTurn(view, each)) caretTo(view, view.state.doc.content.size - end);
  }
}
