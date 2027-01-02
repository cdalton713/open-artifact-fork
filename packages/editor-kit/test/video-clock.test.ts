import { test } from 'node:test';
import assert from 'node:assert/strict';
import { longestShown } from '../src/video-codecs/packets.ts';
import { AudioClock, packetSeconds, soundSchedule, variableRate } from '../src/video-shrink/track-clock.ts';

test('the packet clock uses the coded frame count of AAC, MP3 and Opus', () => {
  const seconds = (bytes: number[]) => packetSeconds('opus', 48000, Uint8Array.from(bytes));
  assert.deepEqual([seconds([0]), seconds([25]), seconds([15 << 3]), seconds([129]), seconds([130]), seconds([155, 0xc3])],
    [0.01, 0.12, 0.02, 0.005, 0.005, 0.06]);
  assert.equal(packetSeconds('mp4a.40.2', 48000), 1024 / 48000);
  assert.equal(packetSeconds('mp3', 31999), 576 / 31999);
  assert.equal(packetSeconds('mp3', 32000), 1152 / 32000);
  assert.equal(packetSeconds('flac', 48000), null);
});

const schedule = (times: number[], start = 0) => soundSchedule(times.map(timestamp => ({ timestamp, seconds: 0.02 })), start);

test('a later packet correcting a bad timestamp cancels the apparent silence', () => {
  const info = schedule([0, 0.02, 0.21, 0.06, 0.08, 0.25, 0.27, 0.49]);
  assert.deepEqual(info.delay.map(Math.round), [0, 0, 0, 0, 0, 150000, 150000, 350000]);
  assert.deepEqual(schedule([-0.2, 0, 0.02, 0.14], 0).delay.map(Math.round), [0, 0, 0, 100000]);
  assert.deepEqual(schedule([]).delay, []);
});

test('only a decoder that returns consecutive samples needs a timestamp correction', () => {
  const clock = new AudioClock(schedule([0, 0.02, 0.17, 0.19]));
  const queue = () => [1, 19998, 170000, 190002].forEach(timestamp => clock.expect(timestamp, 0.02));
  queue();
  assert.deepEqual([0, 20, 40, 60].map(t => Math.round(clock.timestamp(t * 1000, 0.02))), [0, 20000, 170000, 190000]);
  clock.reset();
  queue();
  assert.deepEqual([0, 20, 170, 190].map(t => clock.timestamp(t * 1000, 0.02)), [0, 20000, 170000, 190000]);
  clock.reset();
  queue();
  assert.deepEqual([0, 20, 40, 250].map(t => Math.round(clock.timestamp(t * 1000, 0.02))), [0, 20000, 170000, 250000]);
});

test('a seek or missing packet locks the last offset until the next configuration', () => {
  const clock = new AudioClock(schedule([0, 0.02, 0.17, 0.19], 0));
  for (const t of [0, 20, 170]) clock.expect(t * 1000, 0.02);
  clock.timestamp(0, 0.02);
  clock.timestamp(20000, 0.02);
  assert.equal(Math.round(clock.timestamp(40000, 0.02)), 170000);
  clock.expect(190003, 0.02);
  assert.equal(Math.round(clock.timestamp(60000, 0.02)), 190000);
  clock.reset();
  clock.expect(0, null);
  clock.expect(170000, 0.02);
  assert.equal(clock.timestamp(0, 0.02), 0);
  assert.equal(clock.timestamp(20000, 0.02), 20000);
});

test('after pre-roll a decoder starting at zero uses the key packet as its origin', () => {
  const clock = new AudioClock(schedule([-0.2, 0.1, 0.12, 0.29], 0.1));
  for (const t of [0, 20, 190]) clock.expect(t * 1000, 0.02);
  assert.equal(clock.timestamp(0, 0.01), 0);
  assert.equal(clock.timestamp(10000, 0.02), 10000);
  assert.equal(Math.round(clock.timestamp(30000, 0.02)), 180000);
});

test('the fast quarter of the frame intervals distinguishes a pause from a slower frame rate', () => {
  assert.equal(variableRate([], 0), false);
  assert.equal(variableRate([1, 1.1, 1.2, 1.3], 10), false);
  assert.equal(variableRate([1.1, 1, 1.2, 1.9], 5), true);
  assert.equal(variableRate([1, 1], 10), true);
  assert.equal(variableRate([0, 1], 1 / 1.1), false);
});

test('a taller opening view is ignored only for a small early change of aspect', () => {
  const duration = 12;
  const size = (height: number, at = 10) => longestShown([{ at: 0, width: 100, height }, { at, width: 100, height: 100 }], duration)?.height;
  assert.equal(size(101), 101);
  assert.equal(size(108), 100);
  assert.equal(size(108, 10.1), 108);
  assert.equal(size(115), 115);
  assert.equal(size(97), 97);
});
