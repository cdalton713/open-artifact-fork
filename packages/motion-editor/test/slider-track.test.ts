import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TrackGesture, touchTrack, trackValue } from '../src/controls/slider-track.ts';

test('only direct touch or a pen on a touch screen can scroll from the track', () => {
  assert.ok(touchTrack('touch', 0, false));
  assert.ok(touchTrack('pen', 1, false));
  assert.ok(!touchTrack('pen', 0, false));
  assert.ok(!touchTrack('mouse', 10, false));
  for (const type of ['touch', 'pen', 'mouse']) assert.ok(!touchTrack(type, 1, true));
});

const down = { pointerId: 5, clientX: 104, clientY: 10 };

test('the first deliberate motion owns a track gesture', () => {
  const gesture = new TrackGesture(down);
  assert.ok(gesture.tap);
  gesture.move({ ...down, pointerId: 8, clientX: 186 });
  assert.ok(gesture.tap);
  gesture.move({ ...down, clientY: 28 });
  assert.ok(!gesture.tap && !gesture.dropped);
  gesture.move({ ...down, clientY: 38 });
  gesture.move({ ...down, clientX: 156 });
  assert.ok(gesture.dropped && !gesture.sliding);
  const across = new TrackGesture(down);
  across.move({ ...down, clientX: 113 });
  assert.ok(!across.sliding);
  across.move({ ...down, clientX: 134, clientY: 11 });
  across.move({ ...down, clientX: 111, clientY: 90 });
  assert.ok(across.sliding && !across.dropped);
  const mixed = new TrackGesture(down, true);
  mixed.move({ ...down, clientX: 119, clientY: 18 });
  assert.ok(!mixed.sliding);
  mixed.move({ ...down, clientX: 120, clientY: 18 });
  assert.ok(mixed.sliding);
});

test('track values account for the thumb, direction, range and fractional steps', () => {
  const range = { min: 0, max: 100, step: 1 };
  assert.equal(trackValue(104, 260, 14, range), 39);
  assert.equal(trackValue(134, 260, 14, range), 52);
  assert.equal(trackValue(104, 260, 14, range, true), 61);
  assert.equal(trackValue(-1, 260, 14, range), 0);
  assert.equal(trackValue(280, 260, 14, range), 100);
  assert.equal(trackValue(130, 260, 14, { min: 0.1, max: 0.5, step: 0.05 }), 0.3);
});
