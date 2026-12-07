import { useMemo, useSyncExternalStore } from 'react';
import { create } from 'zustand';
import {
  HAND_TITLES_MODULE,
  TEXT_SETTINGS,
  handTitlesVersion,
  parseHandTitles,
  sceneKeyOrIndex,
  titleParts,
  type HandTitle,
  type TitlePart,
} from '@openartifactsai/motion-core';
import type { TitleBox } from '@openartifactsai/motion-stage';
import { filmSource } from '../host/live-film.ts';
import { useFilm } from '../stores/film.ts';
import { usePlayback } from '../stores/playback.ts';
import { useWorking } from '../stores/working.ts';
import { recordText } from '../tweaks/record-documents.ts';
import { partAt } from '../tweaks/scene-place.ts';

export interface TitlesState {
  /** The size of each title the stage shows now, in film pixels, by id. */
  boxes: ReadonlyMap<string, TitleBox>;
  /** The title being changed: its row is open, its handle and chip marked. */
  picked: string | null;
  /** The picked title's words were asked for (a click on it, or a new title): its field takes focus once per ask. */
  asked: number | null;
  /** A change shown on the stage before it is written. */
  live: { id: string; title: HandTitle } | null;
}

export const useTitles = create<TitlesState>()(() => ({ boxes: new Map(), picked: null, asked: null, live: null }));

const NO_TITLES: readonly HandTitle[] = [];
const NO_PARTS: readonly TitlePart[] = [];

const subscribeRecord = (listener: () => void): (() => void) => filmSource.subscribe(listener);
const readTitlesText = (): string | null => recordText(HAND_TITLES_MODULE);

/** `hand-titles.json` as the store holds it now (ahead of the decoded film). */
export function useTitlesText(): string | null {
  return useSyncExternalStore(subscribeRecord, readTitlesText, readTitlesText);
}

/** Whether a person may add and change titles: the setting is on, the page can write, and the record is one it reads whole. */
export function titlesOffered(text: string | null = readTitlesText()): boolean {
  return (
    TEXT_SETTINGS.titles &&
    useWorking.getState().readOnlyReason === null &&
    useFilm.getState().hasScript &&
    handTitlesVersion(text) !== 'later'
  );
}

export function useTitlesOffered(): boolean {
  const text = useTitlesText();
  const writable = useWorking((s) => s.readOnlyReason === null);
  const hasScript = useFilm((s) => s.hasScript);
  return TEXT_SETTINGS.titles && writable && hasScript && handTitlesVersion(text) !== 'later';
}

/** The scene titles go on now: the one at the playhead (its id, or `_<n>`), once the stage plays it and the agent is not at work. */
export function titleSceneAt(time: number): string | null {
  const { stage, meta, clock } = useFilm.getState();
  if (stage !== 'ready' || meta === null || useWorking.getState().activity === 'working') return null;
  const index = partAt(clock?.parts ?? meta.parts.map((part) => ({ playStart: part.p0, playDur: part.dur })), time);
  const part = meta.parts[index];
  if (part === undefined) return null;
  const state = part.key === null ? undefined : meta.scenes?.find((scene) => scene.id === part.key)?.state;
  if (state === 'todo' || state === 'failed') return null;
  return sceneKeyOrIndex(part.key, index);
}

export function useTitleScene(): string | null {
  useFilm((s) => s.stage);
  useFilm((s) => s.meta);
  useFilm((s) => s.clock);
  useWorking((s) => s.activity);
  return usePlayback((s) => titleSceneAt(s.time));
}

/** The film's parts as the title times read them. */
export function useTitleParts(): readonly TitlePart[] {
  const parts = useFilm((s) => s.meta?.parts ?? null);
  return useMemo(() => (parts === null ? NO_PARTS : titleParts(parts)), [parts]);
}

/** Every title as shown: the record's, with a change on its way in place. */
export function useAllTitles(): readonly HandTitle[] {
  const text = useTitlesText();
  const live = useTitles((s) => s.live);
  return useMemo(() => {
    const titles = text === null ? NO_TITLES : parseHandTitles(text);
    return live === null ? titles : titles.map((title) => (title.id === live.id ? live.title : title));
  }, [text, live]);
}

/** The titles on the scene at the playhead, when titles are offered there. */
export function useSceneTitles(): { on: boolean; scene: string | null; mine: readonly HandTitle[] } {
  const offered = useTitlesOffered();
  const scene = useTitleScene();
  const all = useAllTitles();
  const on = offered && scene !== null;
  const mine = useMemo(() => (on ? all.filter((title) => title.scene === scene) : NO_TITLES), [on, all, scene]);
  return { on, scene, mine };
}
