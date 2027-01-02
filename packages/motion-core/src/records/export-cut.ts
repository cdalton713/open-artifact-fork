/**
 * The scenes a person hid from the film, as an export leaves them out. A scene added from a video, photo or
 * recording that is hidden all through plays nothing and keeps no name; the speech, titles and laid items of what
 * is hidden go, and the files only they used are no longer kept on the chance some code builds their names.
 * Pure: the film's modules and the parts it plays come in.
 */

import type { FilmModule } from '../documents.ts';
import { isMediaSceneId } from '../media-names.ts';
import { sceneOrigin } from '../scene-transfer/packet.ts';
import { HAND_TITLES_MODULE, LAID_MODULE, RECUT_MODULE, SCENES_MODULE, SCENE_MODULE_PREFIX } from '../names.ts';
import { blankSceneModule } from '../video-clips/blank.ts';
import { readRawScenes, writeRawScenes } from '../video-clips/film.ts';
import { clipSceneForm } from '../video-clips/form.ts';
import { parsePhotoSceneModule } from '../video-clips/photo.ts';
import { readRecordingModule, recordingFaceAsset, recordingSceneModule, takeFilesId, unusedRecordingCamera } from '../video-clips/recording.ts';
import { readSaidLine, saidLineCode } from '../video-clips/said.ts';
import { readVersionOneRecord } from './common.ts';
import { fitTitleTimes, titlesOnScene } from './hand-title-times.ts';
import { parseHandTitles, serializeHandTitles, type HandTitle } from './hand-titles.ts';
import { isLaidTake, laidSceneKey, parseLaidRecord, serializeLaidRecord, type LaidItem } from './laid.ts';
import type { LaidPart } from './laid-place.ts';
import { takeSpan } from './laid-takes.ts';
import { goneSceneIds, parseRecutRecord, serializeRecutRecord, type GoneListedScene } from './recut.ts';
import { splitScenes } from './recut-trims.ts';
import { laidStandIn } from './laid-stand-in.ts';

/** A part the film plays, as the cut reads it: its scene's key, and the scene it is a piece of when it was split. */
export interface PlayedPart {
  key: string | null;
  piece?: { of: string; from?: number; was?: number };
  filmDur?: number;
  trimFrom?: number;
  whole?: number;
  playDur?: number;
  playStart?: number;
}

export interface CutFilm {
  modules: FilmModule[];
  /** Files of what the cut left out: kept only when something still names them. */
  leftFiles: Set<string>;
}

type Span = readonly [number, number];
const ROUNDING = 0.0005;

function intersects(spans: readonly Span[], from: number, to: number): boolean {
  return spans.some(([start, end]) => start + ROUNDING < to && end - ROUNDING > from);
}

/** Keep a crossing word intact, even if only the end of it plays. */
export function retainedLines<T extends { at: number; dur: number }>(lines: readonly T[], spans: readonly Span[]): T[] {
  return lines.filter((line) => intersects(spans, line.at, line.at + line.dur));
}

export function trimItemSpeech(item: LaidItem, duration = item.dur): LaidItem {
  if (!item.said && !item.words) return item;
  const from = item.from ?? 0;
  const span: Span = [from, from + duration];
  const said = item.said && retainedLines(item.said, [span]);
  const words = item.words && retainedLines(item.words, [span]);
  if (said?.length === item.said?.length && words?.length === item.words?.length) return item;
  const trimmed = { ...item };
  if (words) trimmed.words = words;
  if (said?.length) trimmed.said = said;
  else {
    delete trimmed.lang;
    delete trimmed.said;
  }
  return trimmed;
}

/** For a copy, the outer name anchors the edit and the inner name still identifies the source clip. */
interface MediaScene {
  id: string;
  local: boolean;
  files: string[];
  blank: string;
  write(spans: Span[]): string;
}

function mediaScene(module: FilmModule, mimeOf: (name: string) => string | undefined): MediaScene | null {
  if (!module.name.startsWith(SCENE_MODULE_PREFIX) || !module.name.endsWith('.js')) return null;
  const id = module.name.slice(SCENE_MODULE_PREFIX.length, -3);
  const origin = sceneOrigin(module.text);
  const key = origin?.id ?? id;
  const body = origin?.source ?? module.text;
  const prefix = module.text.slice(0, module.text.length - body.length);
  const local = origin?.group === '' || (!origin && isMediaSceneId(id, true));
  const base = { id, local, blank: prefix + blankSceneModule(key) };
  const take = readRecordingModule(body);
  if (take && take.id === key) {
    const face = recordingFaceAsset(takeFilesId(take) ?? key);
    return {
      ...base,
      files: [face, ...take.parts.map(([file]) => file)],
      write(spans) {
        const changed = { ...take };
        if (take.said && spans.length) {
          const kept = retainedLines(take.said, shifted(spans, take.from));
          if (kept.length === 0) delete changed.said;
          else if (kept.length !== take.said.length) changed.said = kept;
        }
        return changed.said === take.said ? module.text : prefix + recordingSceneModule(changed);
      },
    };
  }
  const photo = parsePhotoSceneModule(body);
  if (photo) return { ...base, files: [photo.asset], write: () => module.text };
  const clip = clipSceneForm(body, key, mimeOf);
  if (!clip) return null;
  return {
    ...base,
    files: [clip.asset],
    write(spans) {
      if (!clip.said || !spans.length) return module.text;
      const kept = retainedLines(clip.said, shifted(spans, clip.from));
      const line = readSaidLine(body);
      if (!line || kept.length === clip.said.length) return module.text;
      return prefix + body.slice(0, line.start) + saidLineCode(kept) + body.slice(line.end);
    },
  };
}

function shifted(spans: Span[], offset: number): Span[] {
  return spans.map(([from, to]) => [from + offset, to + offset]);
}

function listedScenes(text: string | undefined): GoneListedScene[] {
  const raw = text === undefined ? null : readRawScenes(text);
  if (raw === null) return [];
  return raw.scenes.flatMap((scene) => (typeof scene.id === 'string' && typeof scene.dur === 'number' ? [{ id: scene.id, dur: scene.dur }] : []));
}

/** Title timing depends on its neighbours, including titles just outside a trimmed piece. */
function cutTitles(text: string, hidden: ReadonlySet<string>, lengths: ReadonlyMap<string, number>, retained: ReadonlyMap<string, Span[]>): string | null {
  const titles = parseHandTitles(text);
  const fitted = titles.flatMap((title): HandTitle[] => {
    if (hidden.has(title.scene)) return [];
    const length = lengths.get(title.scene);
    const fit = length === undefined ? title : fitTitleTimes(title, length, titlesOnScene(titles, title));
    const spans = retained.get(title.scene);
    const until = fit.to ?? (fit !== title ? length : undefined);
    if (spans && !intersects(spans, fit.from ?? 0, until ?? Infinity)) return [];
    return [until !== undefined && fit.to === undefined ? { ...fit, to: until } : fit];
  });
  return fitted.length === titles.length ? text : serializeHandTitles(fitted);
}

/** A row is anchored in the original scene. The last piece owns items extending past its end. */
function pieceOwns(part: PlayedPart, at: number): boolean {
  const piece = part.piece;
  if (!piece) return true;
  const from = piece.from ?? 0;
  const end = from + (part.whole ?? part.filmDur ?? Infinity);
  return at >= from - ROUNDING && (at < end - ROUNDING || end >= (piece.was ?? Infinity) - ROUNDING);
}

function cutLaid(text: string, played: readonly PlayedPart[], goneFiles: ReadonlySet<string>, unusedFaces: ReadonlySet<string>, dropped: Set<string>): string | null {
  const record = parseLaidRecord(text);
  let cursor = 0;
  const parts = played.map((part, index): LaidPart => {
    const key = laidSceneKey(part.piece?.of ?? part.key, index);
    const start = part.playStart ?? cursor;
    const dur = part.playDur ?? part.filmDur ?? 0;
    cursor = start + dur;
    return { key, start, dur };
  });
  const items = record.items.flatMap((item) => {
    const silent = item.kind === 'sound' && item.asset && (goneFiles.has(item.asset) || (!item.face && unusedFaces.has(item.asset)));
    if (!silent && parts.some((part, i) => part.key === item.scene && pieceOwns(played[i]!, item.at))) {
      const span = isLaidTake(item) ? takeSpan(record, parts, item) : null;
      return [trimItemSpeech(item, span ? span.to - span.from : item.dur)];
    }
    if (item.asset !== undefined) dropped.add(item.asset);
    return laidStandIn(item);
  });
  const mutes = record.mutes.filter((mute) => parts.some((part) => part.key === mute.scene));
  const same = items.length === record.items.length && items.every((item, index) => item === record.items[index]) && mutes.length === record.mutes.length;
  return same ? text : serializeLaidRecord({ ...record, items, mutes });
}

/** A hidden scene added by hand is listed under its id, with no description. */
function unnamedScenes(text: string, ids: ReadonlySet<string>): string {
  const raw = readRawScenes(text);
  if (raw === null || !raw.scenes.some((scene) => typeof scene.id === 'string' && ids.has(scene.id))) return text;
  const scenes = raw.scenes.map((scene) => {
    if (typeof scene.id !== 'string' || !ids.has(scene.id)) return scene;
    const { desc: _desc, ...rest } = scene;
    return { ...rest, name: scene.id };
  });
  return writeRawScenes(raw, scenes);
}

/** Names given by hand to hidden scenes go. */
function unnamedRecut(text: string, hidden: ReadonlySet<string>): string | null {
  const raw = readVersionOneRecord(text, 'scenes');
  if (raw === null) return text;
  const record = parseRecutRecord(raw);
  const named = (id: string | undefined): boolean => id !== undefined && hidden.has(id);
  if (!record.scenes.some((entry) => entry.name !== undefined && named(entry.target.by === 'id' ? entry.target.id : undefined))) return text;
  const scenes = record.scenes.map((entry) => {
    if (entry.name === undefined || !named(entry.target.by === 'id' ? entry.target.id : undefined)) return entry;
    const { name: _name, ...rest } = entry;
    return rest;
  });
  return serializeRecutRecord({ ...record, scenes });
}

const withText = (module: FilmModule, text: string | null): FilmModule[] => (text === null ? [] : [text === module.text ? module : { ...module, text }]);

/**
 * The film's modules with what it does not play cut out. `played` are the parts the film plays; with a part that
 * has no scene (chapters), nothing is cut.
 */
export function cutForExport(modules: readonly FilmModule[], played: readonly PlayedPart[], mimeOf: (name: string) => string | undefined): CutFilm {
  const unchanged: CutFilm = { modules: [...modules], leftFiles: new Set() };
  if (played.length === 0 || played.some((part) => part.key === null)) return unchanged;
  const textOf = (name: string): string | undefined => modules.find((module) => module.name === name)?.text;
  const scenes = listedScenes(textOf(SCENES_MODULE));
  const recutText = textOf(RECUT_MODULE);
  const recutRaw = recutText === undefined ? null : readVersionOneRecord(recutText, 'scenes');
  const recut = recutRaw === null ? { scenes: [] } : parseRecutRecord(recutRaw);
  const pieces = splitScenes(scenes, recut);
  const playingKeys = new Set(played.map((part) => part.key));
  const hidden = new Set([...goneSceneIds(recut, pieces)].filter((id) => !playingKeys.has(id)));
  const sourceOf = (piece: { id: string; piece?: { of: string } }): string => piece.piece?.of ?? piece.id;
  const playingSources = new Set(played.map((part) => part.piece?.of ?? part.key));
  const wholly = new Set(
    pieces.filter((piece) => hidden.has(piece.id) && !playingSources.has(sourceOf(piece)) && pieces.every((other) => sourceOf(other) !== sourceOf(piece) || hidden.has(other.id))).map(sourceOf),
  );
  const lengths = new Map(scenes.map(({id, dur}) => [id, dur]));
  const retained = new Map<string, Span[]>();
  for (const part of played) {
    const id = part.piece?.of ?? part.key;
    if (id === null) continue;
    const dur = part.filmDur ?? pieces.find((piece) => piece.id === part.key)?.dur ?? lengths.get(id);
    if (dur === undefined) continue;
    const start = (part.piece?.from ?? 0) + (part.trimFrom ?? 0);
    const spans = retained.get(id) ?? [];
    spans.push([start, start + dur]);
    retained.set(id, spans);
  }
  const media = new Map<string, MediaScene>();
  const unusedFaces = new Set<string>();
  const prepared = modules.map((module) => {
    const camera = unusedRecordingCamera(module.text);
    if (!camera) return module;
    unusedFaces.add(camera.file);
    return camera.text === module.text ? module : { ...module, text: camera.text };
  });
  for (const module of prepared) {
    const scene = mediaScene(module, mimeOf);
    if (!scene) continue;
    media.set(module.name, scene);
  }
  const goneAdded = [...media.values()].filter((scene) => scene.local && wholly.has(scene.id));
  const goneFiles = new Set(goneAdded.flatMap((scene) => scene.files));
  const dropped = new Set<string>();

  const cut = prepared.flatMap((module): FilmModule[] => {
    const scene = media.get(module.name);
    if (scene) {
      if (scene.local && lengths.size > 0 && !lengths.has(scene.id)) return [];
      if (scene.local && wholly.has(scene.id)) return withText(module, scene.blank);
      return withText(module, scene.write(retained.get(scene.id) ?? []));
    }
    if (module.name === HAND_TITLES_MODULE && readVersionOneRecord(module.text, 'titles') !== null) return withText(module, cutTitles(module.text, wholly, lengths, retained));
    if (module.name === LAID_MODULE && readVersionOneRecord(module.text, 'items') !== null) return withText(module, cutLaid(module.text, played, goneFiles, unusedFaces, dropped));
    if (hidden.size > 0 && module.name === SCENES_MODULE) return withText(module, unnamedScenes(module.text, new Set(goneAdded.map((each) => each.id))));
    if (hidden.size > 0 && module.name === RECUT_MODULE) return withText(module, unnamedRecut(module.text, hidden));
    return [module];
  });
  return { modules: cut, leftFiles: new Set([...goneFiles, ...dropped]) };
}
