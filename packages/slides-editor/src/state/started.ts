/** The first slide the start screen made, while "Change layout" may still swap it. */

import { create } from 'zustand';
import type { StartedSlide } from '../lib/start-layouts.ts';

export const useStarted = create<{ started: StartedSlide | null; changedElsewhere: boolean }>(() => ({ started: null, changedElsewhere: false }));

/** Rows or columns of a table picked by their handles. */
export interface PickedLines {
  path: string;
  axis: 'row' | 'col';
  lines: number[];
  /** The line a Shift-click extends from. */
  anchor: number;
  /** The table as it was then (`tableStamp`). */
  of: string;
}

/** The table rows or columns picked on the stage, for their commands and the view context. */
export const usePickedLines = create<{ picked: PickedLines | null }>(() => ({ picked: null }));
