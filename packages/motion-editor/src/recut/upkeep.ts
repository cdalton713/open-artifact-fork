/**
 * Keeps `recut.json` in step with the film. When the agent gives a scene another length of its own, the length set
 * by hand stops counting and a toast says so; once `scenes.json` and the film the stage plays agree, entries that no
 * longer apply are dropped from the record (not an undo step).
 */

import { toast } from '@openartifactsai/ui';
import { RECUT_MODULE, goneSceneIds, moduleDocumentPath, parseRecutRecord, pruneRecutText, recordVersion, recutMatchesScenes, splitScenes } from '@openartifactsai/motion-core';
import { writeFilmDocument } from '../host/live-film.ts';
import { maybeSession } from '../host/session.ts';
import { useFilm } from '../stores/film.ts';
import { agentName } from '../stores/working.ts';
import { readRecord, recordText } from '../tweaks/record-documents.ts';
import { handLengths, lapsedHandLengths, recutParts, splitLengths, splitRejoined, type HandLength } from './lapsed.ts';
import { lengthLapsed, SPLIT_REJOINED } from './words.ts';

export function startRecutUpkeep(): () => void {
  let before: Map<string, HandLength> | null = null;
  let splitBefore: Map<string, number> | null = null;
  const look = (): void => {
    const { clock, scenes } = useFilm.getState();
    const text = recordText(RECUT_MODULE);
    if (clock === null || maybeSession()?.canEdit !== true || recordVersion(text, 'scenes') === 'later') return;
    const record = readRecord(RECUT_MODULE, parseRecutRecord);
    const now = handLengths(record, clock.parts);
    if (before !== null) for (const label of lapsedHandLengths(before, now, record, clock.parts)) toast.add({ title: lengthLapsed(agentName(), label) });
    before = now;
    const own = scenes?.scenes ?? null;
    const listed = own === null ? null : splitScenes(own, record);
    // A scene split by hand plays whole again once the agent gives it another length: say so, once.
    if (listed !== null) {
      const now = splitLengths(listed);
      if (splitBefore !== null && own !== null && splitRejoined(splitBefore, now, own)) toast.add({ title: SPLIT_REJOINED(agentName()) });
      splitBefore = now;
    }
    const parts = recutParts(clock.parts, own);
    // Hidden scenes are not among the parts: the list is matched without them, and their entries are kept.
    const hidden = listed === null ? new Set<string>() : goneSceneIds(record, listed);
    const shown = listed === null ? null : listed.filter((scene) => !hidden.has(scene.id));
    if (!recutMatchesScenes(shown, parts)) return;
    const pruned = pruneRecutText(text, parts, hidden);
    if (pruned !== text) writeFilmDocument(moduleDocumentPath(RECUT_MODULE), pruned === null ? null : { kind: 'json', text: pruned });
  };
  const stop = useFilm.subscribe((state, previous) => {
    if (state.clock !== previous.clock || state.scenes !== previous.scenes || state.records.recut !== previous.records.recut) look();
  });
  look();
  return stop;
}
