import { announce } from '@openartifactsai/editor-kit';
import { toast } from '@openartifactsai/ui';
import { uiText } from '../i18n/labels.ts';
import { sameFilmView, type FilmView } from '@openartifactsai/motion-core';
import { openExport } from '../export/run.ts';
import { useFilm } from '../stores/film.ts';
import { arrived, SAME_FILM_MS } from './grid.ts';
import { showView } from './lens.ts';
import { useVersions } from './store.ts';

let pending: (() => void) | null = null;

/**
 * Exports `view` from the grid: the open one at once; another is shown first (a version takes a moment to arrive) and
 * the export opens once the stage has it. Leaving the grid or showing another view first drops it.
 */
export function exportOf(view: FilmView): void {
  pending?.();
  const before = useFilm.getState();
  const active = sameFilmView(view, useVersions.getState().view);
  if (active && before.stage === 'ready') return openExport();
  if (!active) showView(view);
  let settled = active;
  const check = (): void => {
    const { view: shown, grid } = useVersions.getState();
    if (!grid || !sameFilmView(shown, view)) return stop();
    if (!arrived(before, useFilm.getState(), settled)) return;
    stop();
    openExport();
  };
  const stopFilm = useFilm.subscribe(check);
  const stopViews = useVersions.subscribe(check);
  const prompt = setTimeout(() => announce(uiText('Opening Export\u2026')), 400);
  const giveUp = setTimeout(() => {
    stop();
    toast.add({ title: uiText('The video is still loading, so Export didn\u2019t open. Press Export (the download icon) again.') });
  }, 30_000);
  const timer = setTimeout(() => {
    settled = true;
    check();
  }, SAME_FILM_MS);
  const stop = (): void => {
    stopFilm();
    stopViews();
    clearTimeout(timer);
    clearTimeout(prompt);
    clearTimeout(giveUp);
    pending = null;
  };
  pending = stop;
  check();
}
