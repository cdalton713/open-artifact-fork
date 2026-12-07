import { useMemo } from 'react';
import { parseHandTitles } from '@openartifactsai/motion-core';
import { filmCaptions } from '../captions/scene-captions.ts';
import { useFilmDocuments } from '../clips/scene-clip.ts';
import { selectDuration, selectParts, selectSceneReports, useFilm } from '../stores/film.ts';
import { useTitlesText } from '../titles/store.ts';
import { useVoiceover } from '../voiceover/store.ts';
import { sceneTexts, spokenLines, textParts, type SceneText, type SpokenLine } from './film-text.ts';
import { useFilmText } from './reader.ts';

const NO_READING: ReadonlyMap<string, null> = new Map();

/** What is said in the film on show: the voiceover's lines and the videos' captions, in order. */
export function useSpokenLines(): SpokenLine[] {
  const lines = useVoiceover((s) => s.lines);
  const parts = useFilm((s) => s.clock?.parts ?? null);
  const documents = useFilmDocuments();
  return useMemo(() => spokenLines(lines ?? [], parts === null ? [] : filmCaptions(parts, documents)), [lines, parts, documents]);
}

/** The film on show as text, scene by scene, with what has been read of its words so far. */
export function useSceneTexts(): SceneText[] {
  const parts = useFilm(selectParts);
  const duration = useFilm(selectDuration);
  const reports = useFilm(selectSceneReports);
  const scenes = useFilm((s) => s.scenes?.scenes ?? null);
  const meta = useFilm((s) => s.meta);
  const load = useFilmText((s) => s.load);
  const read = useFilmText((s) => s.read);
  const spoken = useSpokenLines();
  const titlesText = useTitlesText();
  const titles = useMemo(() => (titlesText === null ? [] : parseHandTitles(titlesText)), [titlesText]);
  return useMemo(
    () =>
      sceneTexts({
        parts: textParts(parts, duration),
        scenes,
        reports,
        read: load === meta ? read : NO_READING,
        spoken,
        titles,
      }),
    [parts, duration, scenes, reports, read, load, meta, spoken, titles],
  );
}
