import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FilmSeconds, PlaySeconds, ScoreData } from '@openartifactsai/motion-core';
import { hiddenScenes, pickedEntrance, playedScore, sceneClock, type NaturalPart } from '../src/runtime/recut.ts';

const film = (x: number): FilmSeconds => x as FilmSeconds;
const play = (x: number): PlaySeconds => x as PlaySeconds;
const own: NaturalPart[] = [
  { key: 'dawn', label: 'Dawn', a0: film(0), nat: 3 },
  { key: 'noon', label: 'Noon', a0: film(3), nat: 3 },
  { key: 'dusk', label: 'Dusk', a0: film(6), nat: 3 },
];
const text = (scenes: unknown[]): string => JSON.stringify({ v: 1, scenes });

test('a hidden scene is skipped as played, while the film still gives it its seconds', () => {
  const clock = sceneClock(own, text([{ id: 'noon', gone: { was: 3 } }]));
  assert.deepEqual(clock.parts.map((part) => part.key), ['dawn', 'dusk']);
  assert.equal(clock.duration, 6);
  assert.equal(clock.moved, true);
  assert.deepEqual(clock.at(play(4)), { T: 7, rate: 1 });
  assert.equal(clock.back(film(7)), 4);
  assert.equal(clock.hides(film(4)), true);
  assert.equal(clock.hides(film(7)), false);
  assert.equal(sceneClock(own, text([{ id: 'noon', gone: { was: 4 } }])).parts.length, 3, 'its length changed since');
});

test('never every scene is hidden', () => {
  const all = text(own.map((part) => ({ id: part.key, gone: { was: 3 } })));
  assert.equal(hiddenScenes(own.map((part) => ({ id: part.key, dur: part.nat })), all).size, 0);
  assert.equal(sceneClock(own, all).parts.length, 3);
});

test('a hidden scene’s notes are not played', () => {
  const note = (t: number): ScoreData['events'][number] => ({ t: film(t), dur: 0.5, kind: 'note', patch: 'piano', midi: 60, vel: 64 });
  const score: ScoreData = { events: [note(1), note(4), note(7)], master: { gain: -6, fadeOut: 1, loudness: -16 } };
  const played = playedScore(score, sceneClock(own, text([{ id: 'noon', gone: { was: 3 } }])));
  assert.deepEqual(played.events.map((event) => event.t), [1, 4]);
});

test('a picked entrance counts while the film still brings the scene on as it did', () => {
  const record = text([{ id: 'noon', enter: { was: 'fade', v: 'wipe' } }]);
  assert.equal(pickedEntrance('noon', 'fade', record), 'wipe');
  assert.equal(pickedEntrance('noon', 'push', record), null);
  assert.equal(pickedEntrance('dusk', 'fade', record), null);
  assert.equal(pickedEntrance('noon', 'fade', text([{ id: 'noon', enter: { was: 'fade', v: 'spin' } }])), null);
  assert.equal(pickedEntrance('noon', 'cut', text([{ id: 'noon', enter: { was: 'cut', v: 'iris' } }])), 'iris');
});
