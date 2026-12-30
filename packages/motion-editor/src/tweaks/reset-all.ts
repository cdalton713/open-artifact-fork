/**
 * Takes back every change made by hand at once: retyped text, colors, typefaces, layer retouches, scene recuts and titles,
 * in that order, as one step to undo. Undo puts back each record that is still gone; a record written again since is
 * left as it is now.
 */

import { announce } from '@openartifactsai/editor-kit';
import { toast } from '@openartifactsai/ui';
import { moduleDocumentPath, HAND_TITLES_MODULE, RECOLORED_MODULE, RECUT_MODULE, REFACED_MODULE, RETOUCHED_MODULE, RETYPED_MODULE, TUNED_MODULE } from '@openartifactsai/motion-core';
import { pushUndo, topUndo, undo } from '../engine/undo.ts';
import { whenReady } from '../edit-tools/when-ready.ts';
import { filmBehind } from '../edit-tools/film-behind.ts';
import * as toolWords from '../edit-tools/words.ts';
import { exportDialogVisible } from '../export/store.ts';
import { useFilm } from '../stores/film.ts';
import { writeFilmDocuments } from '../host/live-film.ts';
import type { UndoDeclined } from '../engine/undo.ts';
import { recordText } from './record-documents.ts';
import * as words from './words.ts';

export const RESET_RECORDS = [RETYPED_MODULE, RECOLORED_MODULE, REFACED_MODULE, RETOUCHED_MODULE, RECUT_MODULE, HAND_TITLES_MODULE, TUNED_MODULE] as const;

interface SavedRecord {
  name: string;
  text: string;
}

function resetRecords(saved: readonly SavedRecord[], restoring: boolean): boolean {
  const updates = new Map<string, { kind: string; text: string } | null>();
  for (const { name, text } of saved) {
    if (recordText(name) !== (restoring ? null : text)) continue;
    updates.set(moduleDocumentPath(name), restoring ? { kind: 'json', text } : null);
  }
  return updates.size === 0 || writeFilmDocuments(updates);
}

function putBack(saved: readonly SavedRecord[]): UndoDeclined | void {
  const { stage } = useFilm.getState();
  if (stage === 'error' && saved.some(({ name }) => name === RETYPED_MODULE))
    return { said: words.UNDO_AFTER_ERROR, keep: true };
  if (stage === 'loading' && saved.some(({ name }) => name === RECUT_MODULE))
    return { said: words.UNDO_WHEN_READY, keep: true };
  if (!resetRecords(saved, true)) return { said: words.UNDO_CANT_RUN, keep: true };
  announce(words.ALL_BROUGHT_BACK);
}

/** Resets every record that holds changes; `false` when there was nothing to reset or nothing could be. */
export function resetAllChanges(): boolean {
  const saved = RESET_RECORDS.flatMap((name): SavedRecord[] => {
    const text = recordText(name);
    return text === null ? [] : [{ name, text }];
  });
  if (saved.length === 0) return false;
  if (!resetRecords(saved, false)) {
    toast.add({ title: words.SAVE_REFUSED });
    return false;
  }
  const step = {
    label: words.RESET_ALL,
    undo: () => putBack(saved),
    redo: () => (resetRecords(saved, false) ? undefined : { said: words.SAVE_REFUSED, keep: true }),
  };
  pushUndo(step);
  // Its Undo waits while Export is open or the film is still updating, then takes the reset back if nothing came after.
  const ready = (): boolean => !exportDialogVisible() && (!filmBehind() || useFilm.getState().stage === 'error');
  let cancelWait: (() => void) | undefined;
  const id: string = toast.add({
    onClose: () => cancelWait?.(),
    title: words.ALL_RESET,
    actionProps: {
      children: toolWords.UNDO,
      onClick: () => {
        const busy = (): string => (exportDialogVisible() ? toolWords.WAITING_FOR_EXPORT : toolWords.UPDATING_ANIMATION);
        if (!ready()) toast.update(id, { timeout: 0, actionProps: { children: busy(), 'aria-busy': true } });
        cancelWait?.();
        cancelWait = whenReady(ready, () => {
          toast.close(id);
          if (topUndo() === step) undo();
        });
      },
    },
  });
  return true;
}
