import { announce } from '@openartifactsai/editor-kit';
import { uiText } from '../i18n/labels.ts';
import { keepViewRatio, sameFilmView, versionFilmDocuments } from '@openartifactsai/motion-core';
import { play, seekTo, setMuted } from '../engine/actions.ts';
import type { FilmEngine } from '../engine/film-engine.ts';
import { filmSource, storedFilmDocuments } from '../host/live-film.ts';
import { usePanels } from '../panels/registry.ts';
import { selectDuration, useFilm } from '../stores/film.ts';
import { usePlayback } from '../stores/playback.ts';
import { useUi } from '../stores/ui.ts';
import { useTimelineView, keepView } from '../timeline/view.ts';
import { showView } from '../versions/lens.ts';
import { useVersions } from '../versions/store.ts';
import { filmLaidOut } from '../versions/use-strip.ts';
import { videoFlags } from '../host/flags.ts';
import { useComments } from '../comments/comments.ts';
import { editingShown, useWorking } from '../stores/working.ts';
import { focusedText, restoreProperties } from '../text/restart-fields.ts';
import { EDIT_LIFETIME } from '../text/restart-model.ts';
import { restorePicture } from '../text/restart-picture.ts';
import { resumePlace, type ResumePlace } from './resume-model.ts';

// A record is consumed by one immediate refresh of this tab and this exact film.
// Only the active Motion text edit may carry a short draft. Other fields do not participate.
const key = () => `motion.resume/${location.pathname}${location.hash}`;
function take(): ResumePlace | null {
  try {
    const raw = sessionStorage.getItem(key());
    sessionStorage.removeItem(key());
    const nav = performance.getEntriesByType('navigation')[0];
    if (!(nav instanceof PerformanceNavigationTiming) || nav.type !== 'reload') return null;
    return resumePlace(raw, Date.now());
  } catch {
    return null;
  }
}
function position(): ResumePlace | undefined {
  if (useFilm.getState().stage !== 'ready') return;
  const { view, grid } = useVersions.getState();
  const { time, playing, muted } = usePlayback.getState();
  const { zoom, offset } = useTimelineView.getState();
  const { panel } = useUi.getState();
  const el = document.activeElement;
  const focus = el instanceof HTMLButtonElement && !el.closest('[role=dialog],[role=menu],[data-toast]') ? el.getAttribute('aria-label') : null;
  const edit = !playing && !grid && focus === null ? focusedText() : undefined;
  return {
    ...view,
    grid,
    time,
    playing,
    muted,
    zoom,
    offset,
    panel,
    focus: focus?.slice(0, 160) ?? null,
    at: Date.now(),
    ...(edit && { edit }),
  };
}
function remember(snapshot: ResumePlace | undefined): void {
  try {
    if (!snapshot) return sessionStorage.removeItem(key());
    sessionStorage.setItem(key(), JSON.stringify(snapshot));
  } catch {
    /* Private windows can have storage disabled. */
  }
}

export function resumeOnReload(engine: FilmEngine): () => void {
  if (!videoFlags().smoothRestart || location.hash.startsWith('#render') || location.hash.startsWith('#inline')) return () => {};
  let saved = take();
  let frame = 0;
  let before: ResumePlace | undefined;
  // A tab can lose focus between beforeunload and pagehide. Only persist when it really leaves.
  const leaving = () => { before = position(); };
  const hide = () => {
    remember(before ?? position());
    before = undefined;
  };
  const drop = () => {
    saved = null;
    before = undefined;
    cancelAnimationFrame(frame);
  };
  const resumeText = (previous: ResumePlace) => {
    const edit = previous.edit;
    if (!edit) return;
    const attempt = () => {
      if (Date.now() - previous.at > EDIT_LIFETIME || !sameFilmView(useVersions.getState().view, previous)) return;
      if (usePlayback.getState().playing || useComments.getState().on || !editingShown(useWorking.getState())) return;
      if (document.activeElement !== document.body) return;
      if (edit.inactive || document.hasFocus()) {
        if (edit.picture ? restorePicture(edit) : restoreProperties(edit)) return;
      }
      frame = requestAnimationFrame(attempt);
    };
    frame = requestAnimationFrame(attempt);
  };
  const apply = () => {
    if (!saved || !filmSource.loaded()) return;
    const { version, ratio } = saved;
    const { versions } = useVersions.getState();
    const flags = videoFlags();
    if ((version !== null && (!flags.versions || !versions.records.some((item) => item.id === version))) || (ratio !== null && !flags.ratios))
      return drop();
    const next = keepViewRatio(versionFilmDocuments(storedFilmDocuments(), version, versions), { version, ratio });
    if (!sameFilmView(saved, next)) return drop();
    showView(next);
  };
  apply();
  const unsubscribe = filmSource.subscribe(apply);
  const stop = engine.onStageMessage((message) => {
    if (message.type !== 'ready' || !saved) return;
    const previous = saved;
    drop();
    const film = useFilm.getState();
    if (!sameFilmView(useVersions.getState().view, previous)) return;
    const total = selectDuration(film);
    setMuted(previous.muted);
    seekTo(Math.min(total, previous.time));
    useTimelineView.getState().set(keepView(previous, total));
    if (previous.grid && (filmLaidOut() || useVersions.getState().versions.records.length > 0)) useVersions.setState({ grid: true });
    if (previous.panel && usePanels.getState().panels.some((p) => p.id === previous.panel && (!p.when || p.when(film))))
      useUi.getState().openPanel(previous.panel);
    if (previous.playing && previous.time < total) play();
    if (document.hasFocus() && (previous.focus || (previous.edit && !previous.edit.inactive)))
      announce(uiText('The video player reloaded.'));
    if (previous.edit) resumeText(previous);
    else if (previous.focus)
      frame = requestAnimationFrame(() => {
        if (document.activeElement !== document.body || !document.hasFocus()) return;
        const candidates = Array.from(document.querySelectorAll<HTMLButtonElement>('button[aria-label]')).filter(
          (b) => b.offsetWidth && b.ariaLabel === previous.focus && !b.disabled,
        );
        if (candidates.length === 1) candidates[0]?.focus({ preventScroll: true });
      });
  });
  window.addEventListener('beforeunload', leaving, true);
  window.addEventListener('pagehide', hide);
  window.addEventListener('keydown', drop, true);
  window.addEventListener('pointerdown', drop, true);
  return () => {
    unsubscribe();
    stop();
    cancelAnimationFrame(frame);
    window.removeEventListener('beforeunload', leaving, true);
    window.removeEventListener('pagehide', hide);
    window.removeEventListener('keydown', drop, true);
    window.removeEventListener('pointerdown', drop, true);
  };
}
