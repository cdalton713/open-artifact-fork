/**
 * The Export notes dialog: every note of the last export, opened from its
 * toast's Details.
 */

import { create } from 'zustand';

type Notice = (dismiss: () => void) => void | (() => void);

export interface ExportNotesState {
  /** The notes shown, or null while the dialog is shut. */
  notes: readonly string[] | null;
  show(notes: readonly string[]): void;
  close(): void;
  /** Keep the newest result while a modal export or another tab hides the canvas. */
  hold(hidden: boolean): void;
  result(notes: readonly string[], display: Notice): void;
}

export const useExportNotes = create<ExportNotesState>((set) => {
  let hidden = false;
  let notice: Notice | undefined;
  let active: { hide?: () => void } | undefined;
  const suspend = () => {
    const previous = active;
    active = undefined;
    previous?.hide?.();
    set({ notes: null });
  };
  const close = () => {
    notice = undefined;
    suspend();
  };
  const resume = () => {
    if (!notice || hidden) return;
    const current: { hide?: () => void } = {};
    active = current;
    const hide = notice(() => {
      // Ignore a close event from a previously suspended toast.
      if (active !== current) return;
      active = undefined;
      close();
    });
    if (hide) current.hide = hide;
  };
  const result = (notes: readonly string[], display: Notice) => {
    close();
    if (!notes.length) return;
    notice = display;
    resume();
  };
  return {
    notes: null, close, result,
    show: notes => result(notes, () => set({ notes: [...notes] })),
    hold(next) {
      if (hidden === next) return;
      hidden = next;
      if (hidden) suspend();
      else resume();
    },
  };
});
