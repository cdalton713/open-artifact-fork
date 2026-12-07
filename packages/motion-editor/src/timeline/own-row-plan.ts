/**
 * What taking a video scene off the strip into a row of its own writes: `scenes.json` without the scene, and
 * `laid.json` with its video laid, whole, at the start of the scene that followed it. Sound laid on the scene goes
 * along to where it played.
 */

import {
  MAX_LAID_ITEMS,
  MAX_LAID_SECONDS,
  MAX_LAID_VIDEOS,
  LAID_MODULE,
  MIN_LAID_SECONDS,
  cleanLaidName,
  isLaidMuted,
  isVideoSceneId,
  laidSceneKey,
  newLaidId,
  parseLaidRecord,
  placeLaidAt,
  removeVideoScene,
  serializeLaidRecord,
  upsertLaidItem,
  type ClipSceneForm,
  type ClockPart,
  type LaidItem,
  type LaidPart,
  type LaidRecord,
  type VideoSceneFilm,
} from '@openartifactsai/motion-core';

/** A card dragged this far (px) past the strip's bottom edge goes to its own row when let go. */
export const OWN_ROW_DROP_SLACK_PX = 14;
/** Laid sound lands just inside the scene it played over, not on the edge before it. */
const SOUND_NUDGE = 0.0001;
/** Sound laid near the scene's end lands this far (s) before it, so it keeps some of the scene. */
const SOUND_END_ROOM = 0.5;

/** The pointer is far enough past the strip's bottom edge for the card to go to its own row. */
export const pastStripBottom = (y: number, bottom: number): boolean => y > bottom + OWN_ROW_DROP_SLACK_PX;

const round = (value: number): number => Math.round(value * 1000) / 1000;

/** The laid rows' parts once the part at `index` has gone. */
function partsWithout(parts: readonly ClockPart[], index: number): LaidPart[] {
  const gone = parts[index]?.playDur ?? 0;
  return parts.flatMap((part, at): LaidPart[] => {
    if (at === index) return [];
    const place = at < index ? at : at - 1;
    return [{ key: laidSceneKey(part.key, place), start: at < index ? part.playStart : part.playStart - gone, dur: part.playDur, label: part.label }];
  });
}

export interface OwnRowInput {
  parts: readonly ClockPart[];
  index: number;
  /** The scene's video, as its code has it. */
  form: ClipSceneForm | null;
  laid: LaidRecord;
  film: VideoSceneFilm;
  /** The laid item's id; a new one when not given. */
  id?: string;
}

export interface OwnRowPlan {
  scenes: string;
  laid: string;
  item: LaidItem;
}

/** What moving the part at `index` to its own row writes; `null` when it cannot go. */
export function planOwnRow({ parts, index, form, laid, film, id }: OwnRowInput): OwnRowPlan | null {
  const part = parts[index];
  const next = parts[index + 1];
  const sceneId = part?.key ?? null;
  if (part === undefined || sceneId === null || !isVideoSceneId(sceneId) || part.piece !== undefined || next?.key == null || form === null) return null;
  if (laid.items.length >= MAX_LAID_ITEMS || laid.items.filter((item) => item.kind === 'video').length >= MAX_LAID_VIDEOS) return null;
  const dur = round(Math.min(MAX_LAID_SECONDS, part.filmDur * form.speed));
  if (dur < MIN_LAID_SECONDS) return null;
  const after = partsWithout(parts, index);
  const name = cleanLaidName(part.label);
  const item: LaidItem = {
    id: id ?? newLaidId(laid.items.map((each) => each.id)),
    kind: 'video',
    asset: form.asset,
    scene: next.key,
    at: 0,
    dur,
    ...(form.from > 0 ? { from: round(form.from) } : {}),
    ...(isLaidMuted(laid, sceneId, form.asset) ? { level: 0 } : {}),
    fit: 'contain',
    ...(name === undefined ? {} : { name }),
  };
  const moved = laid.items
    .filter((each) => each.kind === 'sound' && each.scene === sceneId)
    .reduce((record, sound) => upsertLaidItem(record, placeLaidAt(sound, after, part.playStart + Math.max(0, Math.min(sound.at, part.playDur - SOUND_END_ROOM)) + SOUND_NUDGE)), laid);
  const text = serializeLaidRecord(upsertLaidItem(moved, item));
  if (text === null || parseLaidRecord(text).items.every((each) => each.id !== item.id)) return null;
  const removed = removeVideoScene({ ...film, modules: new Map([...film.modules, [LAID_MODULE, text]]) }, sceneId);
  if (removed === null || removed.removed.assetGone) return null;
  return { scenes: removed.scenes, laid: text, item };
}
