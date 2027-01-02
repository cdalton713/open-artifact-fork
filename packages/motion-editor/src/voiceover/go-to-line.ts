/** Going to a line of the voiceover, wherever a change still on its way puts it. */

import { goTo } from '../engine/actions.ts';
import { sameLine } from './lines.ts';
import { useVoiceover } from './store.ts';

/** Moves the playhead to the start of line `index` (from 0). */
export function goToVoiceLine(index: number): void {
  const { lines } = useVoiceover.getState();
  if (lines?.[index] === undefined) return;
  goTo(() => sameLine(lines, index, useVoiceover.getState().lines ?? [])?.at ?? null, { voice: true });
}
