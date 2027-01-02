import assert from 'node:assert/strict';
import { it } from 'node:test';
import { filmSeconds, type ScoreEvent, type ScoreMix } from '@openartifactsai/motion-core';
import { GainCache, gainKey } from '../src/gain-cache.ts';
import { playScore } from '../src/played-score.ts';
import { identityTimeline } from '../src/timeline.ts';

const timeline = identityTimeline(filmSeconds(3));
const note: ScoreEvent = { kind: 'note', patch: 'vibes', track: 'lead', t: filmSeconds(0), dur: 1, vel: 88, midi: 62 };
const score = (events = [note], bpm = 120, mix?: ScoreMix) =>
  playScore({ events, mix, master: { gain: -6, fadeOut: 0, loudness: -16 }, tempo: { bpm, t0: filmSeconds(0) } }, timeline);

it('shares a measurement across mix changes but isolates audio that sounds different before mixing', () => {
  const full = score();
  const key = gainKey(full, 48000);
  assert.ok(key);
  assert.equal(gainKey(score([{ ...note, level: 0.25 }], 120, { music: 0.5, effects: 0 }), 48000), key);
  assert.notEqual(gainKey(full, 16000), key);
  assert.notEqual(gainKey(score([note], 97), 48000), key);
  assert.notEqual(gainKey(score([{ ...note, midi: 63 }]), 48000), key);
  const filtered = score([note, { ...note, patch: 'filter', vel: 18 }]);
  assert.deepEqual(filtered.sounds, full.sounds);
  assert.notEqual(gainKey(filtered, 48000), key);
});

it('keeps gains per sample rate on a live score and remembers a content hit on a rebuilt score', () => {
  const cache = new GainCache();
  const original = score();
  cache.remember(original, 16000, gainKey(original, 16000), 0.7);
  assert.equal(cache.known(original, 48000), undefined);
  cache.remember(original, 48000, gainKey(original, 48000), 0.8);
  assert.equal(cache.known(original, 16000), 0.7);
  const copy = score();
  assert.equal(cache.reuse(copy, 48000, gainKey(copy, 48000)), 0.8);
  assert.equal(cache.known(copy, 48000), 0.8);
  assert.equal(cache.known(copy, 16000), undefined);
});

it('bounds the content history and retains object hits for evicted or oversized scores', () => {
  const cache = new GainCache();
  const notes = [60, 61, 62, 63, 64].map((midi) => score([{ ...note, midi }]));
  const keys = notes.map((item) => gainKey(item, 48000));
  for (let i = 0; i < 4; i++) cache.remember(notes[i], 48000, keys[i], i + 1);
  assert.equal(cache.reuse(score(), 48000, keys[0]), 1);
  cache.remember(notes[4], 48000, keys[4], 5);
  assert.equal(cache.reuse(score(), 48000, keys[1]), undefined);
  assert.equal(cache.known(notes[1], 48000), 2);
  assert.equal(cache.reuse(score(), 48000, keys[0]), 1);
  cache.remember(notes[2], 16000, undefined, 0.5);
  assert.equal(cache.known(notes[2], 16000), 0.5);
  assert.equal(cache.reuse(score(), 16000, undefined), undefined);
});

it('only reuses moved and retuned sound effects as an estimate in the player', () => {
  const cache = new GainCache();
  const fx: ScoreEvent = {
    ...note, kind: 'fx', patch: 'pop', track: undefined, cue: { scene: 'a', sound: 'pop', t: 0 },
  };
  const original = score([fx, note]);
  const changed = score([note, { ...fx, t: filmSeconds(1), shift: 4 }]);
  const first = gainKey(original, 48000);
  const next = gainKey(changed, 48000);
  assert.notEqual(next, first);
  cache.remember(original, 48000, first, 1.4);
  assert.equal(cache.preview(changed, 48000), 1.4);
  assert.equal(cache.preview(changed, 12000), undefined);
  assert.equal(cache.known(changed, 48000), undefined);
  assert.equal(cache.reuse(changed, 48000, next), undefined);
  assert.equal(cache.preview(score([{ ...fx, vel: 50 }, note]), 48000), undefined);
  assert.equal(cache.preview(score([{ ...fx, cue: { scene: 'b', sound: 'pop', t: 0 } }, note]), 48000), undefined);
  cache.remember(changed, 48000, next, 1.2);
  assert.equal(cache.known(changed, 48000), 1.2);
  assert.equal(cache.preview(score([fx, note]), 48000), 1.4);
});
