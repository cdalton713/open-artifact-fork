/** The artboard being worked in, read from the stores (see `boardWorkedIn` in `lib/menu-press.ts`). */

import { boardsOnPage } from '@openartifactsai/design-core';
import { boardWorkedIn } from '../lib/menu-press.ts';
import { useDocument } from '../state/document.ts';
import { useView } from '../state/view.ts';

let started = false;

export function workingBoard(): string | null {
  const { canvas } = useDocument.getState();
  const { screen, selection, workedIn, page } = useView.getState();
  if (screen) return screen.file;
  return boardWorkedIn(selection, workedIn, boardsOnPage(canvas, page).filter((path) => !canvas.boards[path]?.frameless));
}

/** Forgets the artboard worked in as soon as it is deleted: undo brings the artboard back, not the place in it. */
export function startWorkingBoard(): void {
  if (started) return;
  started = true;
  useDocument.subscribe((state, previous) => {
    if (state.canvas.boards === previous.canvas.boards) return;
    const { workedIn, workIn } = useView.getState();
    if (workedIn !== null && !state.canvas.boards[workedIn]) workIn(null);
  });
}
