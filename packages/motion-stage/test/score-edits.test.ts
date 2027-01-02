import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filmSeconds, playSeconds, type ScoreData, type LaidRecord } from '@openartifactsai/motion-core';
import { filmParts, sceneClock, playedScore } from '../src/runtime/recut.ts';
import { recordScore } from '../src/runtime/score.ts';
import { mixEffects, scoreCues, scoreFiles, shapeScore } from '../src/runtime/score-edits.ts';
const parts = filmParts(7, [{ t: filmSeconds(4), label: 'Side B' }], ['side-a', 'side-b']);
const cut: ScoreData = {
  master: { gain: 1, fadeOut: 0.1 },
  events: [
    { t: filmSeconds(0.7), dur: 0.25, kind: 'fx', patch: 'Pop', midi: 64, vel: 80 },
    { t: filmSeconds(3.88), dur: 1, kind: 'fx', patch: 'ding', midi: 0, vel: 72, sceneAt: 4 },
    { t: filmSeconds(4.4), dur: 0.2, kind: 'fx', patch: 'tick', midi: 0, vel: 40 },
    { t: filmSeconds(1), dur: 2, kind: 'note', patch: 'piano', midi: 67, vel: 80 },
  ],
};
const tagged = scoreCues(cut, parts);
const natural = sceneClock(parts, null);
const plain = playedScore(tagged, natural);
const blank: LaidRecord = { items: [], mutes: [] };
test('pre-beat effects use the intended scene and carry their original pitch and time after a cut', () => {
  const cues = tagged.events.map((e) => e.cue);
  assert.deepEqual(cues, [
    { scene: 'side-a', sound: 'pop', note: 64, t: 0.7 },
    { scene: 'side-b', sound: 'ding', t: -0.12 },
    { scene: 'side-b', sound: 'tick', t: 0.4 },
    undefined,
  ]);
  const clock = sceneClock(parts, JSON.stringify({ v: 1, scenes: [{ id: 'side-a', dur: { was: 4, v: 6 } }] }));
  const recut = playedScore(tagged, clock);
  assert.equal(recut.events.at(-1)?.t, 6.4);
  const changed = shapeScore(
    tagged,
    {
      ...blank,
      fx: [
        { ...cues[2]!, by: 0.25, as: '@bells', pitch: 12, level: 0.4 },
        { ...cues[0]!, off: true },
      ],
    },
    clock,
  );
  assert.equal(changed.events[0]?.off, true);
  const last = changed.events.at(-1)!;
  assert.equal(last.patch, '@bells');
  assert.equal(last.t, 6.65);
  assert.equal(last.shift, 12);
  assert.equal(last.level, 0.4);
  assert.deepEqual(scoreFiles(changed, new Set(), 9), []);
  const replacement = scoreFiles(changed, new Set(['bells.sound.mp4']), 9);
  assert.equal(replacement[0]?.name, 'bells.sound.mp4');
  assert.equal(replacement[0]?.rate, 2);
});
test('whole track trims shorten sustained notes, discard short impacts and move events only in the chosen band', () => {
  const edited = shapeScore(tagged, { ...blank, music: { at: 0.4, from: 1.25, to: 2.25 }, effects: { from: 0.8, at: -1, to: 4 } }, natural);
  assert.equal(edited.events.length, 2);
  const [note, fx] = edited.events;
  assert.equal(note?.t, 1.65);
  assert.equal(note?.dur, 1);
  assert.equal(fx?.patch, 'ding');
  assert.equal(fx?.t, 2.88);
  assert.equal(fx?.whole, 1);
  assert.ok(Math.abs(fx!.dur - 0.12) < 1e-6);
});
test('trimming a filter ramp carries its interpolated value to the new boundary', () => {
  const score = {
    ...tagged,
    events: [{ ...tagged.events[0]!, t: filmSeconds(0), patch: 'filter', kind: 'note' as const, track: 'keys' as const, dur: 4, vel: 27 }],
  };
  const made = shapeScore(score, { ...blank, music: { from: 2, to: 3, at: -1 } }, natural);
  assert.deepEqual(
    made.events.map((e) => [e.t, e.vel]),
    [
      [1, 77],
      [1, 52],
    ],
  );
});
test('a sound replacing a short effect plays to its own end, within the effects trim', () => {
  const cue = tagged.events[0]!.cue!;
  const changed = { ...blank, fx: [{ ...cue, as: '@bells', pitch: 12, level: 0.55 }] };
  const length = new Map([['bells.sound.mp4', 3]]);
  const imported = shapeScore(tagged, changed, natural, length);
  assert.equal(scoreFiles(imported, new Set(length.keys()), 7)[0]?.dur, 1.5);
  const trimmed = shapeScore(tagged, { ...changed, effects: { to: 1.7 } }, natural, length);
  assert.equal(scoreFiles(trimmed, new Set(length.keys()), 7)[0]?.dur, 1);
});

test('changing a cue to an interface sound selects its band instrument', () => {
  const cue = tagged.events[0]!.cue!;
  const score = shapeScore(tagged, { ...blank, fx: [{ ...cue, as: 'notify' }] }, natural);
  assert.equal(score.events.find((e) => e.patch === 'notify')?.track, 'fx');
});

test('a recorded score cue keeps its own length, velocity and offset after a trim', () => {
  const lengths = new Map([['train.sound.mp4', 4]]);
  const files = new Set(lengths.keys());
  const raw = recordScore((S) => {
    S.fx('@TRAIN', 1);
    S.fx('@train', 3, { vel: 38, dur: 1 });
  });
  const heard = scoreCues(raw, parts);
  const score = shapeScore(heard, null, natural, lengths);
  const uses = scoreFiles(score, files, 7);
  assert.deepEqual(uses.map((s) => [s.at, s.second, s.dur, s.level]), [[1, 0, 4, 1], [3, 0, 1, 38 / 127]]);
  const shorter = shapeScore(heard, { ...blank, effects: { from: 1.5, to: 3.75, at: -1 } }, natural, lengths);
  assert.deepEqual(scoreFiles(shorter, files, 7).map((s) => [s.at, s.second, s.dur]), [[0.5, 0.5, 2.25], [2, 0, 0.75]]);
});

test('a score reports unknown recordings and tracks, caps repeats and ignores tiny tails', () => {
  const raw = recordScore((S) => {
    S.fx('@nowhere', 0.5);
    S.fx('@nowhere', 1);
    S.fx('@train', 1.25, { dur: 0.012 });
    for (let n = 0; n < 410; n++) S.fx('@train', 2 + n / 100);
  });
  const played = playedScore(raw, sceneClock(parts, null));
  const fromTrack = { ...played.events[0]!, patch: '@train', track: 'fx' as const };
  const log: string[] = [];
  const uses = scoreFiles({ ...played, events: [fromTrack, ...played.events] }, new Set(['train.sound.mp4']), 7, (s) => log.push(s));
  assert.equal(uses.length, 400);
  assert.equal(uses[0]?.at, 2);
  assert.match(log.join(' '), /@train, @nowhere/);
  assert.match(log.join(' '), /400/);
});

test('sound design follows the written order, the drums and the strength of the cue', () => {
  const cue = { ...plain.events[0]!, track: 'fx' as const, cue: undefined };
  const score = { ...plain, events: [
    { ...cue, patch: 'thump', vel: 41 },
    { ...cue, patch: 'thump', vel: 42 },
    { ...cue, patch: 'impact' },
    { ...cue, patch: 'bird', t: playSeconds(2) },
    { ...cue, patch: 'bird', t: playSeconds(3), by: 1.5 },
  ] };
  const mixes = mixEffects(score).events.map((e) => e.effectMix);
  assert.deepEqual(mixes.slice(0, 3), ['accent', 'studio', 'studio']);
  assert.notEqual(mixes[3], mixes[4]);
  const drums = { ...cue, track: 'drums' as const, patch: 'smack' };
  assert.equal(mixEffects({ ...score, events: [...score.events, drums] }).events[2]?.effectMix, 'accent');
});

test('a cue crossing a cut resumes at the retained sample, even if a short effect was swapped for a recording', () => {
  const raw = recordScore((S) => {
    S.fx('@bell', 0);
    S.fx('tick', 0);
    S.fx('@bell', 0, { dur: 1.8 });
  });
  const identified = scoreCues(raw, parts);
  const lengths = new Map([['bell.sound.mp4', 4]]);
  const clock = sceneClock(parts, JSON.stringify({ v: 1, scenes: [{ id: 'side-a', trim: { was: 4, from: 1, to: 4 } }] }));
  const edit = { ...identified.events.find((e) => e.patch === 'tick')!.cue!, as: '@bell', pitch: 12 };
  const played = shapeScore(identified, { ...blank, fx: [edit] }, clock, lengths);
  const sounds = scoreFiles(played, new Set(lengths.keys()), clock.duration);
  assert.deepEqual(sounds.map((s) => [s.at, s.second, s.dur, s.rate, s.fromScore]), [[0, 1, 3, 1, true], [0, 2, 1, 2, true]]);
  assert.equal(played.events[1]?.cue?.sound, 'tick');
});

test('replacing a recording with a generated effect brings its velocity back to the instrument range', () => {
  const score = scoreCues(recordScore((S) => { S.fx('@bell', 0); }), parts);
  const change = { ...score.events[0]!.cue!, as: 'tick' };
  const played = shapeScore(score, { ...blank, fx: [change] }, natural, new Map([['bell.sound.mp4', 4]]));
  assert.equal(played.events[0]?.vel, 64);
  assert.equal(played.events[0]?.dur, 0.25);
});

test('only a sound shorter than the available recording follows a stretched edit', () => {
  const raw = recordScore((S) => {
    S.fx('@bell', 0, { dur: 1 });
    S.fx('@bell', 1, { dur: 3 });
    S.fx('@bell', 2);
  });
  const score = scoreCues(raw, parts);
  const clock = sceneClock(parts, JSON.stringify({ v: 1, scenes: [{ id: 'side-a', dur: { was: 4, v: 6 } }] }));
  const played = shapeScore(score, blank, clock, new Map([['bell.sound.mp4', 2]]));
  assert.deepEqual(played.events.map((e) => e.dur), [1.5, 2, 2]);
});
