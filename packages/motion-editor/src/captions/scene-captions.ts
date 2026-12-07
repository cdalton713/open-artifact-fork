/**
 * A video scene's captions (its SAID line) as the page reads and writes them: read from the documents as stored now,
 * and changed in one undo step together with every split part of the same video that shows the same captions.
 */

import { useMemo } from 'react';
import { announce } from '@openartifactsai/editor-kit';
import { toast } from '@openartifactsai/ui';
import {
  MODULES_COLLECTION,
  SAID_LINES_HARD_MAX,
  SCENE_MODULE_PREFIX,
  clipCaptionLang,
  clipSceneCaptions,
  isModuleDocument,
  sceneModuleName,
  sharedCaptionChanges,
  type CaptionPart,
  type ClockPart,
  type SaidLine,
} from '@openartifactsai/motion-core';
import { filmSource, type FilmDocuments } from '../host/live-film.ts';
import { useFilm } from '../stores/film.ts';
import { useWorking } from '../stores/working.ts';
import { moduleDocuments, writeStep } from '../clips/edits.ts';
import { sceneClip, useFilmDocuments } from '../clips/scene-clip.ts';
import { captionClock, placedCaptions, type CaptionClock, type TimelineCaption } from './timing.ts';
import * as words from './words.ts';

export interface SceneCaptions {
  sceneId: string;
  /** All the video's captions, in its own seconds (a split part shares them). */
  lines: SaidLine[];
  clock: CaptionClock;
  asset: string;
  /** The language they are in, when the scene says. */
  lang?: string;
}

/** The scene's captions, or `null` when it is not a video scene that can show them. */
export function sceneCaptions(sceneId: string | null, part: ClockPart | undefined, documents: FilmDocuments = filmSource.documents()): SceneCaptions | null {
  if (sceneId === null || part === undefined) return null;
  const clip = sceneClip(sceneId, documents);
  if (clip === null) return null;
  const spot = clipSceneCaptions(clip.texts.module);
  const clock = captionClock(clip.form, part);
  if (spot === null || clock === null) return null;
  const lang = clipCaptionLang(clip.texts.module);
  return { sceneId, lines: spot.lines, clock, asset: clip.form.asset, ...(lang === undefined ? {} : { lang }) };
}

/** {@link sceneCaptions} for the scene with this id as the clock plays it, kept current. */
export function useSceneCaptions(sceneId: string | null): SceneCaptions | null {
  const documents = useFilmDocuments();
  const part = useFilm((s) => s.clock?.parts.find((candidate) => candidate.key === sceneId));
  return useMemo(() => sceneCaptions(sceneId, part, documents), [sceneId, part, documents]);
}

/** Every video scene's captions on the timeline, in order. */
export function filmCaptions(parts: readonly ClockPart[], documents: FilmDocuments): TimelineCaption[] {
  return parts
    .flatMap((part) => {
      const scene = sceneCaptions(part.key, part, documents);
      return scene === null ? [] : placedCaptions(scene.lines, scene.clock, scene.lang);
    })
    .sort((a, b) => a.at - b.at);
}

export type CaptionChange = 'done' | 'busy' | 'gone' | 'full';

const PROBLEM: Record<Exclude<CaptionChange, 'done'>, string> = {
  busy: words.CHANGE_BUSY,
  gone: words.CHANGE_GONE,
  full: words.CHANGE_FULL,
};

/** The other clip scenes' modules, for captions their parts share. */
function clipParts(documents: FilmDocuments): CaptionPart[] {
  const prefix = `${MODULES_COLLECTION}/${SCENE_MODULE_PREFIX}`;
  const parts: CaptionPart[] = [];
  for (const [path, value] of documents) {
    if (!path.startsWith(prefix) || !path.endsWith('.js') || !isModuleDocument(value)) continue;
    const sceneId = path.slice(prefix.length, -'.js'.length);
    const clip = sceneClip(sceneId, documents);
    if (clip !== null) parts.push({ name: sceneModuleName(sceneId), text: value.text, asset: clip.form.asset });
  }
  return parts;
}

/**
 * Gives the scene the captions `edit` makes of its own (with the stretch it plays), in one undo step; `said` is
 * announced once written. Says why not when it cannot: the agent at work, the captions changed, or too many.
 */
export function changeCaptions(sceneId: string, edit: (lines: readonly SaidLine[], scene: SceneCaptions) => SaidLine[] | null, said?: string): CaptionChange {
  const result = writeCaptions(sceneId, edit);
  if (result === 'done') {
    if (said !== undefined) announce(said);
  } else toast.add({ title: PROBLEM[result] });
  return result;
}

function writeCaptions(sceneId: string, edit: (lines: readonly SaidLine[], scene: SceneCaptions) => SaidLine[] | null): CaptionChange {
  if (useWorking.getState().activity === 'working') return 'busy';
  const documents = filmSource.documents();
  const part = useFilm.getState().clock?.parts.find((candidate) => candidate.key === sceneId);
  const scene = sceneCaptions(sceneId, part, documents);
  if (scene === null) return 'gone';
  const next = edit(scene.lines, scene);
  if (next === null) return 'gone';
  if (next.length > SAID_LINES_HARD_MAX) return 'full';
  const module = sceneClip(sceneId, documents)?.texts.module;
  if (module === undefined) return 'gone';
  const changes = sharedCaptionChanges({ name: sceneModuleName(sceneId), text: module, asset: scene.asset }, clipParts(documents), next);
  if (changes === null) return 'gone';
  return writeStep(moduleDocuments(changes, documents), words.CAPTIONS, words.CAPTIONS_STALE, words.CAPTION_STEP_SAYS) ? 'done' : 'gone';
}

/** Whether captions can be changed now; says why not when they cannot. */
export function captionsOpen(): boolean {
  if (useWorking.getState().activity !== 'working') return true;
  toast.add({ title: words.BUSY });
  return false;
}
