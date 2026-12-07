import { create } from 'zustand';
import { MAIN_FILM_VIEW, VERSION_SETTINGS, mostVersions, readFilmVersions, type FilmVersions, type FilmView, type FilmShapeId } from '@openartifactsai/motion-core';

export interface VersionsState {
  /** The version and aspect ratio on show. */
  view: FilmView;
  /** The versions and ratios are shown side by side instead of the player. */
  grid: boolean;
  versions: FilmVersions;
  /** How many versions the film may have, the first counted. */
  most: number;
  /** Shapes asked of the agent and not yet listed by the film. */
  waiting: readonly FilmShapeId[];
}

export const EMPTY_VERSIONS: FilmVersions = readFilmVersions(new Map());

export const useVersions = create<VersionsState>()(() => ({
  view: MAIN_FILM_VIEW,
  grid: false,
  versions: EMPTY_VERSIONS,
  most: mostVersions(VERSION_SETTINGS.most),
  waiting: [],
}));

/** The name a version goes by: its own, else `Version <n>` by its place in the strip (the first is `Original`). */
export function versionLabel(versions: FilmVersions, id: string | null, original: string, numbered: (n: number) => string): string {
  if (id === null) return original;
  const at = versions.records.findIndex((known) => known.id === id);
  if (at < 0) return numbered(1);
  const name = versions.records[at]!.name;
  return name !== '' ? name : numbered(at + 2);
}
