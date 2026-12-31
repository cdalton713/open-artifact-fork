/**
 * Playback as the page asks for it: buttons, keys, the timeline and comments call these, never the engine's parts.
 * Each is a no-op before the engine runs. Calls from a click or key press also wake the sound (browsers allow
 * audio to start only then).
 */

import type { LoopSpan } from '@openartifactsai/motion-core';
import { selectParts, useFilm } from '../stores/film.ts';
import { usePlayback } from '../stores/playback.ts';
import { writePreferences } from '../stores/preferences.ts';
import { filmEngine } from './engine-context.ts';
import type { FilmEngine } from './film-engine.ts';
import { samePlace } from './same-place.ts';

const moveListeners = new Set<() => void>();

/** Calls `listener` whenever the page plays, pauses or moves the playhead through these actions; returns the way to stop. */
export function onPlaybackMoved(listener: () => void): () => void {
  moveListeners.add(listener);
  return () => moveListeners.delete(listener);
}

const moved = (): void => {
  for (const listener of moveListeners) listener();
};

/**
 * What holds the playhead on one frame while marks are drawn on it (comments/annotate.ts): `held` says whether a
 * move must wait (marks not posted yet name this frame), `refused` tells the person why it did not move, `at` keeps a
 * moment on the start of its frame while a mark tool is in hand, and `playing` hears that the film is about to play.
 */
export interface PlaybackHold {
  held(): boolean;
  refused(): void;
  at(t: number): number;
  playing(): void;
}

let hold: PlaybackHold | null = null;

/** Sets what holds the playhead (`null`: nothing); returns the way to let go of it. */
export function holdPlayback(next: PlaybackHold | null): () => void {
  hold = next;
  return () => {
    if (hold === next) hold = null;
  };
}

export function play(): void {
  const engine = filmEngine();
  if (engine === null) return;
  if (hold?.held()) return hold.refused();
  hold?.playing();
  moved();
  engine.sound.prime();
  engine.playback.play();
}

export function pause(): void {
  moved();
  filmEngine()?.playback.pause();
}

export function togglePlay(): void {
  if (usePlayback.getState().playing) pause();
  else play();
}

/** Moves the playhead to `t` seconds as played; playing goes on from there. False when marks not posted hold it. */
export function seekTo(t: number): boolean {
  const engine = filmEngine();
  if (engine === null) return false;
  const at = hold === null ? t : hold.at(t);
  if (hold?.held() && Math.abs(at - hold.at(engine.playback.time)) > 1e-6) {
    hold.refused();
    return false;
  }
  moved();
  engine.playback.seek(at);
  return true;
}

/** Where something of the film starts now (seconds as played); `null`: it is gone, or the playhead is fine where it is. */
export type FindPlace = () => number | null;

/**
 * Goes to something in the film: a scene, a title, a caption, a comment. Its time is one of the film on show. When a
 * change to the film is still on its way (an undo or redo just made, a scene's new length), it may be elsewhere once
 * the changed film is up, so the playhead goes on to it then, unless it was moved or played meanwhile, or marks not
 * posted yet hold it.
 *
 * `where` is a moment, and what is followed is that second of its scene; or it finds the thing, asked now and again
 * for each change that comes on show. `voice`: ask once more when the changed film's narration has been read too.
 */
export function goTo(where: number | FindPlace, { voice = false }: { voice?: boolean } = {}): void {
  const engine = filmEngine();
  if (engine === null) return;
  const find = typeof where === 'number' ? placeOf(where) : where;
  const at = find();
  if (at !== null && !seekTo(at)) return;
  if (!engine.playback.playing && (engine.changing || voice)) void keepAt(engine, find, voice);
}

/** Finds a moment of the film on show again: the same second of the same scene. */
function placeOf(t: number): FindPlace {
  const parts = selectParts(useFilm.getState());
  return () => {
    const now = selectParts(useFilm.getState());
    return now === parts ? t : samePlace(parts, t, now);
  };
}

async function keepAt(engine: FilmEngine, find: FindPlace, voice: boolean): Promise<void> {
  let { moves } = engine.playback;
  const again = (): boolean => {
    if (engine !== filmEngine() || engine.playback.moves !== moves || hold?.held()) return false;
    const at = find();
    if (at !== null && Math.abs((hold?.at(at) ?? at) - engine.playback.time) > 1e-6) seekTo(at);
    ({ moves } = engine.playback);
    return true;
  };
  while (engine.changing) {
    await engine.nextShown();
    if (!again()) return;
  }
  if (!voice) return;
  await engine.whenSettled();
  again();
}

export function seekBy(delta: number): void {
  seekTo(usePlayback.getState().time + delta);
}

export function restart(): void {
  seekTo(0);
  play();
}

/** Steps whole frames (pausing first): a frame forward with 1, back with -1. */
export function stepFrames(frames: number): void {
  pause();
  const fps = useFilm.getState().meta?.fps ?? 30;
  const at = Math.round(usePlayback.getState().time * fps) + frames;
  seekTo(at / fps);
}

/** Loops `span` (seconds as played) until it is set to null; the Loop setting stays as it is. */
export function setLoopSpan(span: LoopSpan | null): void {
  filmEngine()?.playback.setSpan(span);
}

export function setLoop(loop: boolean): void {
  filmEngine()?.playback.setLoop(loop);
  usePlayback.setState({ loop });
  writePreferences({ loop, volume: usePlayback.getState().volume });
}

export function setMuted(muted: boolean): void {
  const engine = filmEngine();
  if (engine === null) return;
  engine.sound.setMuted(muted);
}

export function toggleMuted(): void {
  setMuted(!usePlayback.getState().muted);
}

export function setVolume(volume: number): void {
  const engine = filmEngine();
  if (engine === null) return;
  engine.sound.setVolume(volume);
  if (volume > 0 && usePlayback.getState().muted) engine.sound.setMuted(false);
  writePreferences({ loop: usePlayback.getState().loop, volume: Math.min(1, Math.max(0, volume)) });
}

/** Play seconds per second for the whole film (the sound follows). */
export function setRate(rate: number): void {
  filmEngine()?.sound.setRate(rate);
}
