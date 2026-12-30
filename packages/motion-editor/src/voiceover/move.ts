/**
 * Moving a voiceover line on the lane writes its new start into the narration code (the line's `at`), as the agent
 * would: a plain number, or a scene's start plus or minus seconds, moved by the film seconds the drag covered.
 */

import type { VoiceoverLine } from '@openartifactsai/motion-audio';
import { decodeFilm, playSeconds } from '@openartifactsai/motion-core';
import { toast } from '@openartifactsai/ui';
import { pushUndo } from '../engine/undo.ts';
import { filmSource, writeFilmDocument } from '../host/live-film.ts';
import { useFilm } from '../stores/film.ts';
import { lineMoveDeclined, movedFrom, voiceLanding, type LastMove, type LineMoveWrite } from './lines.ts';
import { narrationAtFor, narrationAtWrite, shiftNarrationAt } from './narration-code.ts';
import { filmTimeOf } from './record.ts';
import { useVoiceover } from './store.ts';
import { agentName, useWorking } from '../stores/working.ts';
import { MOVE_NOT_WRITTEN, MOVE_REDONE, MOVE_UNDONE, MOVE_UNDO_LABEL } from './words.ts';

/** Puts the line with this take from `was` to `now` in the film as stored now: 'stale' when its code no longer reads `was`. */
function writeLineAt(audio: string, was: string, now: string): LineMoveWrite {
  const documents = filmSource.documents();
  const write = narrationAtWrite(decodeFilm(documents), audio, was, now);
  if (write === null) return 'stale';
  return writeFilmDocument(write.path, { ...documents.get(write.path), ...write.data }) ? 'done' : 'unwritten';
}

/** Who is working on the film now, or `null` when no one is. */
const workingNow = (): string | null => (useWorking.getState().activity === 'working' ? agentName() : null);

/** Each take's last move, so a move made before the film comes back starts where that one put the line. */
const lastMoves = new Map<string, LastMove>();

/** Moves `line` to start at `to` (seconds as played); false when the page could not write it. */
export function moveVoiceLine(line: VoiceoverLine, to: number): boolean {
  const film = decodeFilm(filmSource.documents());
  const from = narrationAtFor(film, line.audio);
  if (from === null) return false;
  const clock = useFilm.getState().clock;
  const toFilm = filmTimeOf(clock);
  const target = playSeconds(voiceLanding(clock?.parts ?? [], to));
  let destination: number = toFilm(target);
  if (clock && clock.parts.some((part, i, all) => i > 0 && part.filmStart < all[i - 1]!.filmStart)) {
    const scene = clock.parts[clock.partAtPlay(target)]!;
    destination = Math.min(scene.filmStart + scene.filmDur - 0.01, Math.max(scene.filmStart + 0.01, destination));
  }
  const shown = useVoiceover.getState().lines;
  const at = movedFrom(lastMoves.get(line.audio), from, shown) ?? line.at;
  const next = shiftNarrationAt(from, destination - toFilm(playSeconds(at)));
  if (next === null || next === from) return false;
  if (writeLineAt(line.audio, from, next) !== 'done') {
    toast.add({ title: MOVE_NOT_WRITTEN });
    return false;
  }
  lastMoves.set(line.audio, { code: next, at: target, on: shown });
  pushUndo({
    label: MOVE_UNDO_LABEL,
    undid: MOVE_UNDONE,
    redid: MOVE_REDONE,
    undo: () => lineMoveDeclined(workingNow(), true, () => writeLineAt(line.audio, next, from)),
    redo: () => lineMoveDeclined(workingNow(), false, () => writeLineAt(line.audio, from, next)),
  });
  return true;
}
