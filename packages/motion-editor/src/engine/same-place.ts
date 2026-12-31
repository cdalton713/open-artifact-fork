/** Where a moment of the film on show is once the film has changed: the same second of the same scene. */

import { partSceneId, type ClockPart } from '@openartifactsai/motion-core';

/** A moment past what is left of its scene goes this near the scene's end (seconds). */
const LAST_S = 0.001;
const NEAR = 1e-6;

/** The second of its whole scene a part begins at: a piece of a split scene starts inside it, and so does a trimmed one. */
const beginsAt = (part: ClockPart): number => (part.piece?.from ?? 0) + (part.trimFrom ?? 0);

const shows = (part: ClockPart, second: number): boolean => {
  const from = beginsAt(part);
  return second >= from - NEAR && second < from + part.filmDur - NEAR;
};

/** The part of `after` that shows `second` of what part `index` of `before` shows, or the nearest there is. */
function partAgain(before: readonly ClockPart[], index: number, second: number, after: readonly ClockPart[]): ClockPart | undefined {
  const was = before[index]!;
  const scene = partSceneId(was);
  if (scene === null) {
    // A chapter has no id: the one in its place, else the one with its name.
    const there = after[index];
    if (there?.key === null && (there.own === was.own || after.length === before.length)) return there;
    return after.find((part) => part.key === null && part.own === was.own);
  }
  const same = after.find((part) => part.key === was.key);
  if (same !== undefined && shows(same, second)) return same;
  const pieces = after.filter((part) => partSceneId(part) === scene);
  return pieces.find((part) => shows(part, second)) ?? same ?? pieces[0];
}

/**
 * Where second `t` of the film with the parts `before` is in the one with the parts `after` (both as played): the
 * same picture of the same scene, as near as what is left of it allows. A scene's start stays its start and the
 * film's end its end. `null` when the scene is gone.
 */
export function samePlace(before: readonly ClockPart[], t: number, after: readonly ClockPart[]): number | null {
  const last = before.at(-1);
  const end = after.at(-1);
  if (last === undefined || end === undefined) return t;
  const past = t - (last.playStart + last.playDur);
  if (past >= -NEAR) return end.playStart + end.playDur + Math.max(0, past);
  const index = Math.max(0, before.findLastIndex((part) => part.playStart <= t + NEAR));
  const from = before[index]!;
  const into = Math.min(Math.max(0, t - from.playStart), from.playDur);
  if (into <= NEAR) {
    const same = from.key === null ? undefined : after.find((part) => part.key === from.key);
    if (same !== undefined) return same.playStart;
  }
  const second = beginsAt(from) + (from.playDur > 0 ? (into * from.filmDur) / from.playDur : 0);
  const to = partAgain(before, index, second, after);
  if (to === undefined) return null;
  const share = to.filmDur > 0 ? Math.max(0, second - beginsAt(to)) / to.filmDur : 0;
  return to.playStart + Math.min(share * to.playDur, Math.max(0, to.playDur - LAST_S));
}
