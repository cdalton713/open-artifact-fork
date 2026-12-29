import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planAtStep, smallerShrinkPlan, type ShrinkProbe, type ShrinkPlan } from '../src/video-shrink/plan.ts';
import { movieWindow } from '../src/video-shrink/playback-window.ts';
import { framePlace, type PlayedCut } from '../src/video-codecs/edit-list.ts';

const cut: PlayedCut = {
  picture: [{ at: 0, from: 0, length: 1 }, { at: 1, from: 3, length: 2 }],
  sound: [{ at: 0, from: 0, length: 2 }, { at: 2, from: 6, length: 1 }],
  length: 3,
  end: 7,
};

test('the decoder reads the union of the picture and sound needed for a cut', () => {
  const take = movieWindow(cut, { start: 1.5, end: 2.5 }, true);
  assert.deepEqual(take.trim, { start: 1.5, end: 6.5 });
  assert.deepEqual(take.picture, [{ at: 0, from: 2, length: 1 }]);
  assert.deepEqual(take.sound, [{ at: 0, from: 0, length: 0.5 }, { at: 0.5, from: 4.5, length: 0.5 }]);
  assert.deepEqual(framePlace(take.picture!, 2.1, 2.5, 4), { at: 0.25, length: 0.25 });
});

test('a sound track copied as packets stays on the file clock until muxed', () => {
  const take = movieWindow(cut, { start: 1.5, end: 2.5 }, false);
  assert.deepEqual(take.trim, { start: 3.5, end: 4.5 });
  assert.deepEqual(take.picture, [{ at: 0, from: 0, length: 1 }]);
  assert.deepEqual(take.sound, [{ at: 0, from: 1.5, length: 0.5 }, { at: 0.5, from: 6, length: 0.5 }]);
});

test('a continuous sound track spans the playback clock of an edited picture', () => {
  const take = movieWindow({ ...cut, sound: null }, { start: 1.5 }, true);
  assert.deepEqual(take.trim, { start: 1.5, end: 5 });
  assert.deepEqual(take.sound, [{ at: 0, from: 0, length: 1.5 }]);
  assert.deepEqual(movieWindow(null, undefined, true), { trim: undefined, picture: null, sound: null });
  assert.deepEqual(movieWindow(null, { end: 1.5 }, false), { trim: { end: 1.5 }, picture: null, sound: null });
});

test('a lower resolution keeps the chosen clip, fit, colour range and frame rate', () => {
  const video: ShrinkProbe = { width: 1920, height: 1080, fps: 24, duration: 42, codec: 'avc', sound: true, decodable: true };
  const options = { trim: { start: 2, end: 24 }, fit: 'contain', standardRange: true, fps: 20 } satisfies Partial<ShrinkPlan>;
  const plan = { ...planAtStep(video, 0, 5_000_000, true), ...options };
  const reduced = smallerShrinkPlan(video, plan, 60_000_000, 30_000_000);
  assert.deepEqual(reduced, { ...planAtStep(video, 1, 2_375_000, true), ...options });
});
