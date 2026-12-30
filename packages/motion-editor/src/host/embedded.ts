import { asksAgain } from '@openartifactsai/editor-kit/frame-height';
import { createPartReport, watchOperating } from '@openartifactsai/editor-kit/part-report';
import { pageLinkTarget, readFilmVersions, readMoment, withinVersion } from '@openartifactsai/motion-core';
import type { ShellConnection } from '@openartifactsai/runtime';
import { pause } from '../engine/actions.ts';
import { goToMoment } from '../review/moment.ts';
import { selectDuration, useFilm } from '../stores/film.ts';
import { showView } from '../versions/lens.ts';
import { useVersions } from '../versions/store.ts';
import { watchPreview, useEmbedAccess } from './embed-controls.ts';
import { embedLayout, placeAvailable, placeFrom } from './embed-place.ts';
import { filmSource, storedFilmDocuments } from './live-film.ts';

/** A host can address a moment before the scene code, or even its variant, arrives. */
export function followEmbed(shell: ShellConnection | null): () => void {
  if (!shell) return () => {};
  let place = placeFrom({ place: location.hash });
  let seek = !!place;
  let previous: number | undefined;
  let askedWidth: number | undefined;
  let shape = 0;
  let footer = 0;
  let frame = 0;
  const hands = watchOperating(window);
  const later = (run: () => void, ms: number) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  };
  const fit = () => {
    if (document.fullscreenElement || document.documentElement.dataset.embedSize === 'full') {
      if (askedWidth !== undefined) shell.embedSize?.(null);
      askedWidth = undefined;
      return;
    }
    const { meta } = useFilm.getState();
    if (!meta || !innerWidth) return;
    const ratio = meta.height / meta.width;
    const offer = useEmbedAccess.getState().offer;
    const height = offer?.height ?? 0;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const crossed = askedWidth !== undefined && (askedWidth < 32 * rem) !== (innerWidth < 32 * rem);
    if (footer === height && shape === ratio && !crossed && !asksAgain(askedWidth, innerWidth)) return;
    footer = height;
    shape = ratio;
    askedWidth = innerWidth;
    const layout = embedLayout(innerWidth, innerHeight, shape, screen.availHeight, rem, footer);
    if (layout.tall) shell.embedEmit?.({ tall: layout.tall });
    shell.embedSize?.(layout.height);
  };
  const present = (hash: string): boolean | null => {
    if (!filmSource.loaded()) return null;
    const film = useFilm.getState();
    if (/^#(page|version)-/.test(hash)) {
      const target = pageLinkTarget(readFilmVersions(storedFilmDocuments()), hash);
      if (target === undefined) return false;
      if (target !== useVersions.getState().view.version) {
        previous = film.revision;
        showView({ version: target, ratio: null });
        if (!readMoment(withinVersion(hash))) return true;
        return null;
      }
    }
    return placeAvailable(hash, film.stage === 'ready' && film.revision !== previous ? selectDuration(film) : null);
  };
  const arrive = () => {
    if (!place || present(place) !== true) return;
    seek = false;
    const moment = readMoment(withinVersion(place));
    if (moment) goToMoment(moment);
  };
  const report = createPartReport({
    asked: place ?? '',
    busy: hands.busy,
    present,
    send: (found) => shell.embedPart?.(found),
    arrive,
    later,
  });
  const refresh = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      fit();
      report.check();
      if (seek) arrive();
    });
  };
  const preview = watchPreview(shell, fit);
  const receive = (input: unknown) => {
    preview.read(input);
    const next = placeFrom(input);
    if (next === place || (next === null && (!input || typeof input !== 'object' || !('place' in input)))) return;
    previous = undefined;
    place = next;
    seek = !!place;
    report.ask(place ?? '');
    refresh();
  };
  const stopInput = shell.onEmbedInput?.(receive);
  const stopFilm = useFilm.subscribe(refresh);
  const stopFiles = filmSource.subscribe(refresh);
  const visibility = () => { if (document.hidden) pause(); };
  const observer = new MutationObserver(fit);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-embed-size'] });
  window.addEventListener('resize', fit);
  document.addEventListener('visibilitychange', visibility);
  document.addEventListener('fullscreenchange', fit);
  refresh();
  return () => {
    cancelAnimationFrame(frame);
    stopInput?.();
    stopFiles();
    stopFilm();
    hands.stop();
    report.stop();
    observer.disconnect();
    preview.stop();
    window.removeEventListener('resize', fit);
    document.removeEventListener('visibilitychange', visibility);
    document.removeEventListener('fullscreenchange', fit);
    if (askedWidth !== undefined) shell.embedSize?.(null);
  };
}
