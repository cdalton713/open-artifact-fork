/**
 * Closing the find bar puts the person back in what they were in when it
 * opened: the words picked in the notes, the text being typed into, or the
 * control that had the focus. After a match on another slide or element they
 * stay with that.
 */

import { activeEditor, editorCaretOffset, focusEditorAt } from '../components/TextEditor.tsx';
import { backWhereFindOpened, type FindPlace } from '../lib/find-return.ts';
import { noteSpan, selectNotes } from '../lib/notes-dom.ts';
import { useView } from '../state/view.ts';

type GoBack = () => void;

function wayBack(): GoBack | null {
  const { textEdit } = useView.getState();
  const span = textEdit && editorCaretOffset();
  if (textEdit && span) {
    return () => {
      if (activeEditor()) return focusEditorAt(span);
      useView.getState().startTextEdit({ slideId: textEdit.slideId, path: textEdit.path, cell: textEdit.cell });
      requestAnimationFrame(() => focusEditorAt(span));
    };
  }
  const field = document.activeElement;
  if (!(field instanceof HTMLElement) || field === document.body) return null;
  const notes = field.matches('[data-speaker-notes]') ? noteSpan(field) : null;
  return () => {
    if (!field.isConnected) return;
    field.focus({ preventScroll: true });
    if (notes) selectNotes(field, notes);
  };
}

/** Starts watching the find bar open and close. Returns the stopper. */
export function installFindReturn(): () => void {
  let opened: { place: FindPlace; goBack: GoBack } | null = null;
  return useView.subscribe((state, before) => {
    if (state.findOpen === before.findOpen) return;
    if (state.findOpen) {
      const goBack = wayBack();
      opened = goBack && { place: { mode: state.mode, current: state.current, selection: state.selection }, goBack };
      return;
    }
    if (opened && backWhereFindOpened(opened.place, state)) opened.goBack();
    opened = null;
  });
}
