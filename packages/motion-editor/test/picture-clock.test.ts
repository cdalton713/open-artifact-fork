import assert from 'node:assert/strict';
import { it } from 'node:test';
import { PictureClock } from '../src/engine/picture-clock.ts';

it('keeps the picture still until sound advances, then fills in the steps between audio ticks', () => {
  const clock = new PictureClock();
  const sample = (ms: number, audio: number) => clock.read(ms, audio, 1, ms);
  assert.equal(sample(0, 2), 2);
  assert.equal(sample(8, 2), 2);
  assert.equal(sample(16, 2.02), 2.02);
  assert.ok(Math.abs(sample(36, 2.02) - 2.0392) < 1e-9);
  assert.equal(sample(37, 1.89), 2.0392);
  assert.equal(sample(42, 2.6), 2.6);
  assert.equal(sample(642, 3.09), 3.09);
});

it('uses fresh timing after a seek and bounds the lead by speed and the last audio reading', () => {
  const clock = new PictureClock();
  clock.read(0, 1, 1, 10);
  clock.read(10, 1.1, 1, 20);
  assert.equal(clock.read(15, 1.11, 1, 18), 1.11);
  clock.reset();
  assert.equal(clock.read(50, 0.5, 2, 50), 0.5);
  assert.equal(clock.read(55, 0.6, 2, 55), 0.6);
  for (let ms = 60; ms <= 550; ms += 5) assert.ok(clock.read(ms, 0.6, 2, ms) <= 0.8);
});
