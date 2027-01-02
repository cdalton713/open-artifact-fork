/** A formula started from the insert menu: an empty one, open for its LaTeX. */
import { announce } from '@openartifactsai/editor-kit';
import { uiText } from '@openartifactsai/ui/language';
import { type EditorState, TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { takesFormula } from './dollars.ts';
import { marksInFormula, setOpen } from './formulas.ts';

/** Whether a formula can go in where `span` is typed over. */
export function canStartFormula(state: EditorState, span: { from: number; to: number } = state.selection): boolean {
  return state.selection instanceof TextSelection && takesFormula(state, span);
}

export function startFormula(view: EditorView): boolean {
  const { state } = view;
  if (!state.selection.empty || !canStartFormula(state)) return false;
  const at = state.selection.head;
  view.dispatch(setOpen(state.tr, { from: at, to: at }).setStoredMarks(marksInFormula(state, null)).scrollIntoView());
  announce(uiText('Formula started. Type its LaTeX, then press Enter.'));
  view.focus();
  return true;
}
