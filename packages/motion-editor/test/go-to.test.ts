import { after, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { FilmSoundPlayer, VoiceoverLine } from '@openartifactsai/motion-audio';
import { buildClock, filmSeconds, playSeconds, type ClockPart, type ClockPartInput } from '@openartifactsai/motion-core';
import { goTo, holdPlayback, pause, play, seekTo } from '../src/engine/actions.ts';
import { setFilmEngine } from '../src/engine/engine-context.ts';
import type { FilmEngine } from '../src/engine/film-engine.ts';
import { PlaybackLoop } from '../src/engine/playback-loop.ts';
import { samePlace } from '../src/engine/same-place.ts';
import type { StageController } from '../src/engine/stage-controller.ts';
import { selectDuration, useFilm } from '../src/stores/film.ts';
import { usePlayback } from '../src/stores/playback.ts';
import { goToVoiceLine } from '../src/voiceover/go-to-line.ts';
import { useVoiceover } from '../src/voiceover/store.ts';

type Scene = [key: string | null, dur: number, more?: { name?: string; plays?: number; trim?: [from: number, was: number]; piece?: [of: string, from: number, was: number] }];

/** The parts of a film with these scenes, one after the other. */
function film(...scenes: Scene[]): ClockPart[] {
  const parts = buildClock(
    scenes.map(([key, dur, { name = key ?? '', trim, piece } = {}]): ClockPartInput => ({
      key,
      name,
      dur: filmSeconds(dur),
      ...(trim ? { trimFrom: filmSeconds(trim[0]), whole: filmSeconds(trim[1]) } : {}),
      ...(piece ? { piece: { of: piece[0], from: filmSeconds(piece[1]), was: filmSeconds(piece[2]) } } : {}),
    })),
  ).parts;
  let at = 0;
  return parts.map((part, index) => {
    const playDur = scenes[index]![2]?.plays ?? part.playDur;
    const placed = { ...part, playStart: playSeconds(at), playDur: playSeconds(playDur) };
    at += playDur;
    return placed;
  });
}

const near = (got: number | null, wanted: number): void => assert.ok(got !== null && Math.abs(got - wanted) < 1e-6, `${got} is not ${wanted}`);

test('a moment keeps its second of its scene when the scenes before it change', () => {
  const before = film(['gate', 2], ['pond', 4], ['hill', 2]);
  near(samePlace(before, 3.2, film(['gate', 3.5], ['pond', 4], ['hill', 2])), 4.7);
  near(samePlace(before, 3.2, film(['pond', 4], ['gate', 2], ['hill', 2])), 1.2);
  near(samePlace(before, 3.2, film(['pond', 4])), 1.2);
  near(samePlace(before, 0.5, film(['gate', 3.5], ['pond', 4])), 0.5);
});

test('it is the same picture in a scene played faster or slower, trimmed or split', () => {
  const before = film(['gate', 2], ['pond', 4]);
  near(samePlace(before, 3, film(['gate', 2], ['pond', 4, { plays: 8 }])), 4);
  near(samePlace(film(['gate', 2], ['pond', 4, { plays: 8 }]), 4, before), 3);
  // The first second of the scene is trimmed away.
  near(samePlace(before, 4, film(['gate', 2], ['pond', 3, { trim: [1, 4] }])), 3);
  near(samePlace(film(['gate', 2], ['pond', 3, { trim: [1, 4] }]), 3, before), 4);
  const split = film(['pond', 1.5, { piece: ['pond', 0, 4] }], ['gate', 2], ['late', 2.5, { piece: ['pond', 1.5, 4] }]);
  near(samePlace(before, 5, split), 5);
  near(samePlace(before, 3, split), 1);
  near(samePlace(split, 5, before), 5);
  near(samePlace(split, 3.5, before), 3.5);
});

test('a scene’s start stays its start, the end of the film its end, and what was cut goes to what is left', () => {
  const before = film(['gate', 2], ['pond', 3, { trim: [1, 4] }], ['hill', 2]);
  near(samePlace(before, 2, film(['gate', 3], ['pond', 4], ['hill', 2])), 3);
  near(samePlace(before, 7, film(['gate', 3], ['pond', 4], ['hill', 2])), 9);
  // The film goes on past its scenes (a laid video).
  near(samePlace(before, 8, film(['gate', 3], ['pond', 4], ['hill', 2])), 10);
  const shorter = film(['gate', 2], ['pond', 1], ['hill', 2]);
  const at = samePlace(film(['gate', 2], ['pond', 4], ['hill', 2]), 5, shorter)!;
  assert.ok(at < 3 && at > 2.99, `${at} is not the end of the scene`);
});

test('a scene that is gone has no place, and chapters go by their place or name', () => {
  const before = film(['gate', 2], ['pond', 4]);
  assert.equal(samePlace(before, 3, film(['gate', 2])), null);
  const chapters = film([null, 2, { name: 'One' }], [null, 2, { name: 'Two' }]);
  near(samePlace(chapters, 3, film([null, 5, { name: 'One' }], [null, 2, { name: 'Two' }])), 6);
  near(samePlace(chapters, 3, film([null, 1, { name: 'New' }], [null, 5, { name: 'One' }], [null, 2, { name: 'Two' }])), 7);
  assert.equal(samePlace([], 3, before), 3);
  assert.equal(samePlace(before, 3, []), 3);
});

/** The engine as `actions.ts` uses it: a real playhead over a stage and a sound that only remember. */
function filmOnShow(...scenes: Scene[]) {
  const show = (parts: ClockPart[]): void => {
    const duration = parts.reduce((sum, part) => sum + part.playDur, 0);
    useFilm.setState({ clock: { ...buildClock([]), parts }, meta: { duration } as never, laidEnd: 0 });
  };
  show(film(...scenes));
  const sound = { state: { rate: 1, available: false, interrupted: false }, play() {}, pause() {}, seek() {}, now: () => playSeconds(0), prime() {} };
  const playback = new PlaybackLoop({
    stage: { live: true, lastSent: 0, render: () => 1 } as unknown as StageController,
    sound: sound as unknown as FilmSoundPlayer,
    duration: () => selectDuration(useFilm.getState()),
    onTick: (tick) => usePlayback.setState(tick),
  });
  let shown = (): void => undefined;
  let heard = (): void => undefined;
  const engine = {
    playback,
    sound,
    changing: false,
    nextShown: () => new Promise<void>((resolve) => (shown = resolve)),
    whenSettled: () => new Promise<void>((resolve) => (heard = resolve)),
  };
  setFilmEngine(engine as unknown as FilmEngine);
  return {
    playback,
    /** The changed film comes up; `more`: another change is on its way already. */
    async change(next: Scene[], more = false): Promise<void> {
      show(film(...next));
      playback.stageReady();
      engine.changing = more;
      shown();
      await new Promise((resolve) => setImmediate(resolve));
    },
    /** A change was made that is not on show yet. */
    changing(): void {
      engine.changing = true;
    },
    async voiceRead(): Promise<void> {
      heard();
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

const SHORT: Scene[] = [['gate', 2], ['pond', 4], ['hill', 2]];
const LONG: Scene[] = [['gate', 3.5], ['pond', 4], ['hill', 2]];
const LONGER: Scene[] = [['gate', 5], ['pond', 4], ['hill', 2]];

// The frames that keep the playhead going while it plays never come.
const { requestAnimationFrame } = globalThis;
globalThis.requestAnimationFrame = () => 1;
after(() => Object.assign(globalThis, { requestAnimationFrame }));

afterEach(() => {
  setFilmEngine(null);
  useFilm.setState({ clock: null, meta: null });
  usePlayback.setState({ time: playSeconds(0), playing: false });
  useVoiceover.setState({ lines: null, fresh: false });
});

test('going to a thing while the film changes goes on to where it is in each film that comes up', async () => {
  const on = filmOnShow(...SHORT);
  on.changing();
  goTo(3);
  near(on.playback.time, 3);
  await on.change(LONG, true);
  near(on.playback.time, 4.5);
  await on.change(LONGER);
  near(on.playback.time, 6);
  // It is there now: a later change leaves the playhead where it is.
  on.changing();
  await on.change(SHORT);
  near(on.playback.time, 6);
});

test('with no change on its way the playhead goes there and stays', async () => {
  const on = filmOnShow(...SHORT);
  goTo(3);
  on.changing();
  await on.change(LONG);
  near(on.playback.time, 3);
});

test('a thing that is gone, or shows already, leaves the playhead alone', async () => {
  const on = filmOnShow(...SHORT);
  on.changing();
  goTo(3);
  await on.change([['gate', 3.5], ['hill', 2]]);
  near(on.playback.time, 3);
  // In view at first (null), out of it once the film changed.
  on.changing();
  const inPond = (): number | null => {
    const pond = useFilm.getState().clock!.parts.find((part) => part.key === 'pond')!;
    const { time } = usePlayback.getState();
    return time >= pond.playStart && time < pond.playStart + pond.playDur ? null : pond.playStart;
  };
  await on.change(SHORT);
  seekTo(2.5);
  on.changing();
  goTo(inPond);
  near(on.playback.time, 2.5);
  await on.change(LONG);
  near(on.playback.time, 3.5);
});

test('moving the playhead or playing meanwhile is not overridden; pausing at the place is no move', async () => {
  for (const meanwhile of [() => seekTo(1), () => (seekTo(1), seekTo(3)), () => (play(), pause())]) {
    const on = filmOnShow(...SHORT);
    on.changing();
    goTo(3);
    meanwhile();
    const left = on.playback.time;
    await on.change(LONG);
    near(on.playback.time, left);
  }
  const on = filmOnShow(...SHORT);
  on.changing();
  goTo(3);
  pause();
  await on.change(LONG);
  near(on.playback.time, 4.5);
});

test('of two things gone to one after the other, the last is followed', async () => {
  const on = filmOnShow(...SHORT);
  on.changing();
  goTo(3);
  goTo(7);
  await on.change(LONG);
  near(on.playback.time, 8.5);
});

test('while the film plays, going to a thing plays on from there and nothing follows', async () => {
  const on = filmOnShow(...SHORT);
  play();
  on.changing();
  goTo(3);
  await on.change(LONG);
  assert.equal(on.playback.playing, true);
  near(on.playback.time, 3);
});

test('marks not posted hold the playhead: it neither goes nor follows, and that is said once', async () => {
  const on = filmOnShow(...SHORT);
  let marks = true;
  let told = 0;
  const letGo = holdPlayback({ held: () => marks, refused: () => (told += 1), at: (t) => Math.floor(t * 30 + 1e-6) / 30, playing: () => undefined });
  try {
    seekTo(0);
    on.changing();
    goTo(3);
    near(on.playback.time, 0);
    assert.equal(told, 1);
    // Cleared before the changed film is up: the press that was refused does not come true later.
    marks = false;
    await on.change(LONG);
    near(on.playback.time, 0);
    // Drawn on the frame gone to, before the changed film is up.
    on.changing();
    goTo(4);
    marks = true;
    await on.change(SHORT);
    near(on.playback.time, 4);
    assert.equal(told, 1);
    // A mark tool in hand with nothing drawn: on to the start of its frame.
    marks = false;
    on.changing();
    goTo(3.01);
    near(on.playback.time, 3);
    await on.change(LONG);
    near(on.playback.time, 4.5);
  } finally {
    letGo();
  }
});

test('a voice line is asked for again once the changed film’s takes are read', async () => {
  const line = (at: number, text: string): VoiceoverLine => ({ at: playSeconds(at), dur: 1, text, audio: text, peaks: null });
  const on = filmOnShow(...SHORT);
  useVoiceover.setState({ lines: [line(0.5, 'one'), line(2.5, 'two')], fresh: true });
  on.changing();
  goToVoiceLine(1);
  near(on.playback.time, 2.5);
  await on.change(LONG);
  near(on.playback.time, 2.5);
  useVoiceover.setState({ lines: [line(0.5, 'one'), line(4, 'two')] });
  await on.voiceRead();
  near(on.playback.time, 4);
  goToVoiceLine(7);
  near(on.playback.time, 4);
});
