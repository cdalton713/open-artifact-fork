import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FilmSeconds, PlaySeconds, ScoreData } from '@openartifactsai/motion-core';
import { playedPieces, playedScore, sceneClock, splitParts, type NaturalPart } from '../src/runtime/recut.ts';

const film = (x: number): FilmSeconds => x as FilmSeconds;
const play = (x: number): PlaySeconds => x as PlaySeconds;
const own: NaturalPart[] = [
  { key: 'dawn', label: 'Dawn', a0: film(0), nat: 4 },
  { key: 'noon', label: 'Noon', a0: film(4), nat: 6 },
];
const text = (scenes: unknown[]): string => JSON.stringify({ v: 1, scenes });

test('a trimmed scene shows only the stretch kept, and its cut seconds are not played', () => {
  const clock = sceneClock(own, text([{ id: 'noon', trim: { was: 6, from: 1, to: 4 } }]));
  const noon = clock.parts[1];
  assert.deepEqual(noon && [noon.a0, noon.nat, noon.p0, noon.dur, noon.trim], [5, 3, 4, 3, { from: 1, was: 6 }]);
  assert.equal(clock.duration, 7);
  assert.equal(clock.moved, true);
  assert.deepEqual(clock.at(play(5)), { T: 6, rate: 1 });
  assert.equal(clock.back(film(6)), 5);
  assert.equal(clock.hides(film(4.5)), true);
  assert.equal(clock.hides(film(9)), true);
  assert.equal(clock.hides(film(6)), false);
  const note = (t: number): ScoreData['events'][number] => ({ t: film(t), dur: 0.5, kind: 'note', patch: 'piano', midi: 60, vel: 64 });
  const score: ScoreData = { events: [note(1), note(4.5), note(6), note(9.5)], master: { gain: -6, fadeOut: 1, loudness: -16 } };
  assert.deepEqual(playedScore(score, clock).events.map((event) => event.t), [1, 5]);
});

test('a trim made on another length, or keeping under a second, does nothing', () => {
  assert.equal(sceneClock(own, text([{ id: 'noon', trim: { was: 5, from: 1, to: 4 } }])).moved, false);
  assert.equal(sceneClock(own, text([{ id: 'noon', trim: { was: 6, from: 2, to: 2.5 } }])).moved, false);
});

test('a length set on a trimmed scene counts against the stretch kept', () => {
  const clock = sceneClock(own, text([{ id: 'noon', trim: { was: 6, from: 1, to: 4 }, dur: { was: 3, v: 6 } }]));
  assert.equal(clock.parts[1]?.dur, 6);
  assert.deepEqual(clock.at(play(6)), { T: 6, rate: 0.5 });
  assert.equal(sceneClock(own, text([{ id: 'noon', trim: { was: 6, from: 1, to: 4 }, dur: { was: 6, v: 12 } }])).parts[1]?.dur, 3);
});

test('a split scene plays as its pieces, on the same seconds of the film', () => {
  const recut = text([{ id: 'noon-part2', split: { of: 'noon', was: 6, at: 2.5 } }]);
  const clock = sceneClock(own, recut);
  assert.deepEqual(
    clock.parts.map((part) => [part.key, part.label, part.a0, part.nat, part.split?.from ?? null]),
    [
      ['dawn', 'Dawn', 0, 4, null],
      ['noon', 'Noon', 4, 2.5, 0],
      ['noon-part2', 'Noon', 6.5, 3.5, 2.5],
    ],
  );
  assert.equal(clock.moved, false);
  assert.equal(clock.duration, 10);
  // Pieces under a second, or of a scene of another length, are not made.
  assert.equal(splitParts(own, text([{ id: 'noon-part2', split: { of: 'noon', was: 6, at: 5.5 } }])).length, 2);
  assert.equal(splitParts(own, text([{ id: 'noon-part2', split: { of: 'noon', was: 7, at: 3 } }])).length, 2);
});

test('a piece can be trimmed, named and hidden on its own', () => {
  const recut = text([
    { id: 'noon-part2', split: { of: 'noon', was: 6, at: 2.5 }, trim: { was: 3.5, from: 0, to: 2 }, name: { was: 'Noon', v: 'Later' } },
    { id: 'noon', gone: { was: 2.5 } },
  ]);
  const clock = sceneClock(own, recut);
  assert.deepEqual(
    clock.parts.map((part) => [part.key, part.label, part.a0, part.nat, part.p0]),
    [
      ['dawn', 'Dawn', 0, 4, 0],
      ['noon-part2', 'Later', 6.5, 2, 4],
    ],
  );
  assert.equal(clock.hides(film(5)), true);
  assert.equal(clock.hides(film(9)), true);
});

test('an entrance plays only where the end before it and its own start are played', () => {
  const scenes = [
    { id: 'dawn', dur: 4 },
    { id: 'noon', dur: 6 },
  ];
  const edges = (text: string | null) => playedPieces(scenes, text).map((piece) => [piece.id, piece.of, piece.a0, piece.nat, piece.start, piece.end]);
  assert.deepEqual(edges(null), [
    ['dawn', 'dawn', 0, 4, true, true],
    ['noon', 'noon', 4, 6, true, true],
  ]);
  const trimmed = edges(text([{ id: 'dawn', trim: { was: 4, from: 0, to: 3 } }, { id: 'noon', trim: { was: 6, from: 1, to: 6 } }]));
  assert.deepEqual(trimmed.map(([id, , , , start, end]) => [id, start, end]), [
    ['dawn', true, false],
    ['noon', false, true],
  ]);
  // A later piece is a scene of its own for entrances: it starts where the piece before it ends, both played.
  assert.deepEqual(edges(text([{ id: 'dawn-part2', split: { of: 'dawn', was: 4, at: 2 } }])), [
    ['dawn', 'dawn', 0, 2, true, true],
    ['dawn-part2', 'dawn', 2, 2, true, true],
    ['noon', 'noon', 4, 6, true, true],
  ]);
  const hiddenPiece = edges(text([{ id: 'dawn-part2', split: { of: 'dawn', was: 4, at: 2 }, gone: { was: 2 } }]));
  assert.deepEqual(hiddenPiece.map(([id, , , , start, end]) => [id, start, end]), [
    ['dawn', true, true],
    ['dawn-part2', false, false],
    ['noon', true, true],
  ]);
});
