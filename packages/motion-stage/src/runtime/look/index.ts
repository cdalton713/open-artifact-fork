import type { FilmSeconds, PlaySeconds } from '@openartifactsai/motion-core';
import { assetNameOfUrl } from '../assets.ts';
import { sampleForCheck } from '../console.ts';
import { chaptersOf } from '../cut.ts';
import { film, filmAt, type Cut } from '../film.ts';
import { say } from '../port.ts';
import { builtStage } from '../stage.ts';
import { motifJoins } from '../kit/motif-host.ts';
import { LookMemo, lookAtFrame } from './frame-checks.ts';
import { SpaceScan } from './space.ts';
import { readSpace } from './space-read.ts';
import { captionWarnings, roomOnStage } from './caption-room.ts';
import { ReadingScan } from './reading.ts';
import { sampleWords } from './read-words.ts';
import { drawOwn, renderState } from '../render.ts';
import { filmTime, realNow, setFilmTime } from '../determinism.ts';

/** One memo a load: a new cut starts the faults afresh. */
const memos = new WeakMap<Cut, LookMemo>();

/** The scene on show at a moment of the film's own time, where the film's chapters are its scenes. */
function sceneAt(cut: Cut, t: FilmSeconds): string {
  const scenes = film.meta?.scenes ?? null;
  const chapters = chaptersOf(cut);
  if (scenes === null || chapters.length !== scenes.length) return '';
  let index = -1;
  chapters.forEach((chapter, i) => {
    if (chapter.t <= t + 1e-6) index = i;
  });
  return index >= 0 ? (scenes[index]?.id ?? '') : '';
}

/** One scan a load, of a film that draws with the motifs. */
const scans = new WeakMap<Cut, SpaceScan>();
const readings = new WeakMap<Cut, ReadingScan>();

/** Check ordinary cuts in short passes before drawing the requested still. */
export function checkReadingTime(): void {
  const cut = film.cut;
  if (!cut || motifJoins() !== null || (film.meta?.speed ?? 1) !== 1 || renderState.gavePromise || renderState.warnedAsync) return;
  const reading = readings.get(cut) ?? new ReadingScan();
  if (reading.done) return;
  readings.set(cut, reading);
  const stage = builtStage().stage;
  const until = film.clock?.duration ?? cut.duration;
  const saved = { played: film.played, rate: film.rate, time: filmTime() };
  const start = realNow();
  try {
    while (reading.time < until && realNow() - start < 250) {
      film.played = reading.time as PlaySeconds;
      const { T, rate } = filmAt(film.played);
      film.rate = rate;
      const ok = sampleForCheck(() => drawOwn(T));
      if (ok === null) {
        reading.done = true;
        return;
      }
      const sample = ok && !stage.querySelector('[data-film-card]') ? sampleWords(stage) : null;
      reading.add(sceneAt(cut, T), sample);
    }
    reading.elapsed += realNow() - start;
    reading.done = reading.time >= until || reading.elapsed >= 2_000;
    const text = reading.done && reading.message();
    if (text) say({ type: 'console', level: 'error', text });
  } catch {
    // A diagnostic must never prevent a still.
    reading.done = true;
  } finally {
    film.played = saved.played;
    film.rate = saved.rate;
    setFilmTime(saved.time);
  }
}

const captionWork = new WeakMap<Cut, number>();

/** A second sample in this scene keeps moving words out of the overlap warning. */
export function nearbyCaptionFrame(t: PlaySeconds): ReturnType<typeof roomOnStage> {
  const cut = film.cut;
  if (!cut || !film.captions || renderState.gavePromise || renderState.warnedAsync) return null;
  const spent = captionWork.get(cut) ?? 0;
  if (spent >= 3000) return null;
  const scene = sceneAt(cut, filmAt(t).T);
  if (!scene) return null;
  const end = film.clock?.duration ?? cut.duration;
  const sample = [t + 0.7, t - 0.7].find((at) => at >= 0 && at <= end && sceneAt(cut, filmAt(at as PlaySeconds).T) === scene);
  if (sample === undefined) return null;
  const start = realNow();
  const saved = { played: film.played, rate: film.rate, time: filmTime() };
  try {
    const { T, rate } = filmAt(sample as PlaySeconds);
    film.played = sample as PlaySeconds;
    film.rate = rate;
    return sampleForCheck(() => drawOwn(T)) ? roomOnStage(builtStage().stage) : null;
  } catch {
    return null;
  } finally {
    film.played = saved.played;
    film.rate = saved.rate;
    setFilmTime(saved.time);
    captionWork.set(cut, spent + realNow() - start);
  }
}

/** The film's beat, when its code gives one (`W.beat`). */
function filmBeat(): number | null {
  const shared: unknown = Reflect.get(window, 'W');
  const beat: unknown = typeof shared === 'object' && shared !== null ? Reflect.get(shared, 'beat') : undefined;
  return typeof beat === 'number' && Number.isFinite(beat) ? beat : null;
}

/**
 * Reads the frame just drawn into the scan of how the reel uses its frame, and says what the scan finds as console
 * errors; `end`: the scan's last frame. Only a film that draws with the motifs is scanned.
 */
export function lookAtSpace(t: FilmSeconds, end: boolean): void {
  const cut = film.cut;
  const joins = motifJoins();
  if (!cut || joins === null) return;
  let scan = scans.get(cut);
  if (!scan) scans.set(cut, (scan = new SpaceScan(film.meta?.duration ?? cut.duration, filmBeat())));
  const parts = builtStage();
  let frame = null;
  try {
    frame = readSpace(parts.stage, !parts.fxWatch.blank());
  } catch {
    frame = null;
  }
  scan.read(t, sceneAt(cut, t), frame);
  if (end) scan.finish();
  // A chapter needs a join where it and the one before are both final and no scene entrance brings it on.
  const scenes = film.meta?.scenes ?? [];
  const entered = new Set((film.meta?.entrances ?? []).map((entrance) => entrance.to));
  const chapters = chaptersOf(cut).flatMap((chapter, i): [number, string][] => {
    const scene = scenes[i];
    const before = scenes[i - 1];
    if (i === 0 || !scene || !before || scene.state !== 'final' || before.state !== 'final' || entered.has(scene.id)) return [];
    return [[chapter.t, scene.id]];
  });
  for (const text of scan.say(chapters, joins, t)) say({ type: 'console', level: 'error', text });
}

/** Checks the frame just drawn for a look, and sends what it finds as console errors. */
export function lookAtDrawnFrame(t: FilmSeconds, toDraw: readonly PlaySeconds[], nearby: ReturnType<typeof roomOnStage> = null): void {
  const cut = film.cut;
  if (!cut) return;
  let memo = memos.get(cut);
  if (!memo) memos.set(cut, (memo = new LookMemo()));
  const parts = builtStage();
  const lines = lookAtFrame(parts.stage, { t, scene: sceneAt(cut, t) }, memo, {
    assetName: assetNameOfUrl,
    fxDrawn: !parts.fxWatch.blank(),
    toDraw: toDraw.map((later) => filmAt(later).T),
  });
  if (nearby) {
    const scene = sceneAt(cut, t);
    const at = t.toFixed(2) + ' s' + (scene ? ', scene ' + scene : '') + ': ';
    try {
      const captions = captionWarnings(parts.stage, nearby, parts.fxWatch.blank(), sceneAt(cut, cut.duration as FilmSeconds) === scene);
      if (captions?.layout && memo.take('layout', ['layout:' + scene])) lines.push('uneven layout at ' + at + captions.layout);
      if (captions?.overlap && memo.take('captions', ['captions:' + scene])) lines.push('words under the captions at ' + at + captions.overlap);
    } catch {
      // Skip a diagnostic if a frame changed while it was being measured.
    }
  }
  for (const text of lines) say({ type: 'console', level: 'error', text });
}
