/**
 * The export's view of the film engine: the film's facts, frames pulled from the stage on show, the sound as played,
 * and the stage lent for the length of an export (playback paused, no new film loaded until it is given back).
 */

import { DEFAULT_VIDEO_TITLE, EXPORT_SETTINGS, playSeconds } from '@openartifactsai/motion-core';
import type { FilmFacts, FrameSource, StageFrame } from '@openartifactsai/motion-export';
import { titleForView } from '../versions/page-names.ts';
import { useVersions } from '../versions/store.ts';
import { pause } from '../engine/actions.ts';
import type { FilmEngine } from '../engine/film-engine.ts';
import { STAGE_LOAD_TIMEOUT_MS, type StageController } from '../engine/stage-controller.ts';
import { StageFrameError, StageGoneError } from '../engine/frame-errors.ts';
import { selectDuration, useFilm } from '../stores/film.ts';
import { usePlayback } from '../stores/playback.ts';
import { videoFlags } from '../host/flags.ts';
import { recordingIdle } from '../recording/state.ts';

/** A failed pull as the export reads it; anything the controller did not say why of is held, and the film's. */
export function frameFailure(error: unknown): StageFrame {
  if (error instanceof StageGoneError) return { kind: 'unloaded' };
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof StageFrameError) return { kind: 'failed', message, hold: error.hold, env: error.env };
  return { kind: 'failed', message, hold: true, env: false };
}

/** The facts an export plans with, from what the stage reported; null until a film is on show. */
export function filmFacts(): FilmFacts | null {
  const state = useFilm.getState();
  const { meta, film, stage } = state;
  if (stage !== 'ready' || meta === null) return null;
  const title = film?.meta?.title.trim() || DEFAULT_VIDEO_TITLE;
  const { versions, view } = useVersions.getState();
  return {
    title: titleForView(title, versions, view),
    width: meta.width,
    height: meta.height,
    fps: meta.fps,
    duration: playSeconds(selectDuration(state)),
    ...(meta.speed !== undefined && meta.speed !== 1 ? { speed: meta.speed } : {}),
  };
}

/**
 * Lends the stage: playback pauses and films the engine builds meanwhile wait; giving it back loads the newest of
 * them, or shows the playhead's moment again.
 */
function lendStage(engine: FilmEngine): () => Promise<void> {
  pause();
  const release = engine.holdLoads();
  let given = false;
  return async () => {
    if (given) return;
    given = true;
    if (!release() && !engine.holdsLoads) engine.playback.seek(engine.playback.time);
  };
}

export interface FrameSelection {
  excerpt?: { from: number; to: number; number?: number };
  captions?: boolean;
  fps?: number;
}

/** Name a single scene without losing its number when a long title reaches the file name limit. */
export function selectionTitle(title: string, number?: number): string {
  if (number === undefined) return title;
  const base = Array.from(title).slice(0, 100);
  const encoder = new TextEncoder();
  while (encoder.encode(base.join('')).length > 210) base.pop();
  return base.join('').trim() + ' ' + String(number).padStart(2, '0');
}

export function editorFrameSource(engine: FilmEngine, selection: FrameSelection = {}, copy?: StageController): FrameSource {
  const stage = copy ?? engine.stage;
  const fixed = copy ? { facts: filmFacts(), sound: engine.sound.sound } : null;
  const { excerpt, captions, fps } = selection;
  return {
    canReadAhead: () => videoFlags().readAhead && !usePlayback.getState().playing && recordingIdle(),
    ...(excerpt ? { excerpt } : {}),
    facts: () => {
      const film = fixed ? fixed.facts : filmFacts();
      if (!film) return null;
      return {
        ...film,
        fps: Math.max(film.fps, fps ?? 0),
        ...(excerpt ? { duration: playSeconds(excerpt.to - excerpt.from), title: selectionTitle(film.title, excerpt.number) } : {}),
      };
    },
    async frame(t, request) {
      if (!stage.live) return { kind: 'unloaded' };
      try {
        const answer = await stage.pullFrame({
          t: excerpt ? playSeconds(Math.min(excerpt.to, excerpt.from + t)) : t,
          ...request,
          ...(captions === undefined ? {} : { captions }),
          forFile: true,
          moreMs: EXPORT_SETTINGS.slowFrameS * 1000,
        });
        return {
          kind: 'picture',
          svg: answer.svg,
          pw: answer.pw,
          ph: answer.ph,
          ...(answer.under === undefined ? {} : { under: answer.under }),
        };
      } catch (error) {
        return frameFailure(error);
      }
    },
    sound: () => fixed ? fixed.sound : (useFilm.getState().meta === null ? null : engine.sound.sound),
    borrow: () => fixed ? async () => {} : lendStage(engine),
    clippedTextWaitMs: () => EXPORT_SETTINGS.clippedTextWaitMs,
  };
}

export interface Snapshot {
  source: FrameSource;
  release(): void;
}

/** Prepare the second stage before hiding the dialog. If it cannot load, keep the regular export available. */
export async function snapshotSource(engine: FilmEngine, pick: FrameSelection, signal: AbortSignal): Promise<Snapshot | null> {
  const original = filmFacts();
  if (!original || signal.aborted) return null;
  const container = document.createElement('div');
  container.inert = true;
  container.dataset.exportStage = '';
  container.style.cssText = `position:fixed;pointer-events:none;visibility:hidden;right:100%;top:0;width:${original.width}px;height:${original.height}px`;
  document.body.appendChild(container);
  let stage: StageController | null = null;
  const release = (): void => {
    stage?.dispose();
    stage = null;
    container.remove();
  };
  let settle: (ok: boolean) => void;
  const ready = new Promise<boolean>((resolve) => { settle = resolve; });
  const failed = (): void => settle(false);
  const timer = setTimeout(failed, STAGE_LOAD_TIMEOUT_MS);
  signal.addEventListener('abort', failed, { once: true });
  let borrowed = false;
  try {
    stage = engine.stage.fork(container, {
      ready: ({ meta }) => settle(meta.width === original.width && meta.height === original.height && meta.fps === original.fps),
      error: failed,
    });
    if (!stage) return null;
    const source = editorFrameSource(engine, pick, stage);
    if (!(await ready) || signal.aborted) return null;
    borrowed = true;
    return { source, release };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', failed);
    if (!borrowed) release();
  }
}
