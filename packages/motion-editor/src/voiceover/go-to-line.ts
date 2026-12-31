/**
 * Going to a line of the voiceover. The lines' times are those of the film on show: when a change is still on its way
 * (an undo or redo just made, say), the line may start elsewhere once the changed film is up, so the playhead goes on
 * to where the line starts then, unless it was moved or played meanwhile.
 */

import { onPlaybackMoved, seekTo } from '../engine/actions.ts';
import { filmEngine } from '../engine/engine-context.ts';
import { clampTime } from '../engine/playback-loop.ts';
import { selectDuration, useFilm } from '../stores/film.ts';
import { sameLine } from './lines.ts';
import { useVoiceover } from './store.ts';

/** Farther than this from where it was sent (a mark tool in hand puts it on the start of its frame), the playhead was held. */
const HELD_S = 0.1;

/** Moves the playhead to the start of line `index` (from 0). */
export function goToVoiceLine(index: number): void {
  const { lines, fresh } = useVoiceover.getState();
  const line = lines?.[index];
  if (lines === null || line === undefined) return;
  seekTo(line.at);
  const engine = filmEngine();
  if (engine === null || (!engine.changing && fresh) || engine.playback.playing) return;
  const put = engine.playback.time;
  // Marks not posted yet hold the playhead where it is.
  if (Math.abs(put - line.at) > HELD_S) return;
  let left = false;
  const stop = onPlaybackMoved(() => (left = true));
  void engine.whenSettled().then(() => {
    stop();
    // A film that became shorter took the playhead to its end.
    const still = engine.playback.time === clampTime(put, selectDuration(useFilm.getState()));
    if (left || !still || engine.playback.playing || engine !== filmEngine()) return;
    const now = sameLine(lines, index, useVoiceover.getState().lines ?? []);
    if (now !== undefined && now.at !== line.at) seekTo(now.at);
  });
}
