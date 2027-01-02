/** "Add spaces around Latin text" under More: one press spaces the open tab, and Undo takes it back whole. */
import { ChromeMenuItem } from '@openartifactsai/editor-kit/react';
import { toast } from '@openartifactsai/ui';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { UnfoldHorizontal } from 'lucide-react';
import { closeHistory } from 'prosemirror-history';
import type { EditorView } from 'prosemirror-view';
import { type ReactNode, useState } from 'react';
import { undo } from '../editor/edit-history.ts';
import { currentView, useEditor } from '../editor/format.ts';
import { suggestingNow, useProposedEdits } from '../suggest/mode.ts';
import { editSerialOf } from '../suggest/plugin.ts';
import { hasCjk, missingSpacesIn, writeSpaces } from './rules.ts';

const TOAST = 'spacing';

let stopWatching: (() => void) | undefined;

/** Says how many spaces went in, with Undo until the person edits again or leaves the tab. */
function offerUndo(view: EditorView, count: number): void {
  stopWatching?.();
  const serial = editSerialOf(view.state);
  const latest = () => currentView() === view && editSerialOf(view.state) === serial;
  const stop = useEditor.subscribe(() => {
    if (!latest()) toast.close(TOAST);
  });
  stopWatching = stop;
  toast.add({
    id: TOAST,
    title: count === 1 ? uiText('1 space added') : uiFormat`${count} spaces added`,
    type: 'success',
    actionProps: {
      children: uiText('Undo'),
      onClick: () => {
        if (latest()) undo(view.state, view.dispatch);
      },
    },
    onClose: stop,
  });
}

/** Adds the spaces the open tab is missing, as one step to undo. Answers how many. */
export function addSpaces(view: EditorView): number {
  if (view.isDestroyed || !view.editable || suggestingNow()) return 0;
  const places = missingSpacesIn(view.state.doc);
  if (!places.length) {
    stopWatching?.();
    toast.add({ id: TOAST, title: uiText('No spaces to add'), actionProps: undefined });
    return 0;
  }
  view.dispatch(writeSpaces(closeHistory(view.state.tr), places));
  // What is typed next is a step of its own.
  view.dispatch(closeHistory(view.state.tr));
  offerUndo(view, places.length);
  return places.length;
}

/** Shown when the tab has Chinese or Japanese in it. */
export function SpacingMenuItem(): ReactNode {
  const suggesting = useProposedEdits();
  const [shown] = useState(() => {
    const view = currentView();
    return !!view?.editable && hasCjk(view.state.doc.textContent);
  });
  if (!shown) return null;
  const reason = suggesting ? uiText('Switch to Editing to add spaces') : undefined;
  return (
    <ChromeMenuItem
      disabled={suggesting}
      reason={reason}
      title={reason}
      icon={<UnfoldHorizontal className="size-4" strokeWidth={1.5} />}
      onSelect={() =>
        // Once the menu has closed and given the focus back, so it lands in the text and the undo key works there.
        setTimeout(() => {
          const view = currentView();
          if (!view) return;
          addSpaces(view);
          view.focus();
        }, 0)
      }
    >
      {uiText('Add spaces around Latin text')}
    </ChromeMenuItem>
  );
}
