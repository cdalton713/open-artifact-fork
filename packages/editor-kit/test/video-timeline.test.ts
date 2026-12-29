import assert from 'node:assert/strict';
import { it } from 'node:test';
import { movieForDecoding } from '../src/video-shrink/fragment-stream.ts';
import { AudioClock, RATE_SAMPLE, soundSchedule, variableRate } from '../src/video-shrink/track-clock.ts';

const words = (...values: number[]): number[] => values.flatMap(value => [24, 16, 8, 0].map(shift => (value >>> shift) & 255));
const box = (tag: string, ...parts: number[][]): number[] => {
  const payload = parts.flat();
  return [...words(payload.length + 8), ...Buffer.from(tag), ...payload];
};

it('keeps sample payloads and decode times together after separating interleaved movie runs', async () => {
  const movie = box('moov', box('mvex', box('trex', words(0, 9, 1, 20, 3, 0))));
  const initial = [...box('ftyp', words(0, 0)), ...movie];
  const header = box('tfhd', words(0x20000, 9));
  const time = box('tfdt', words(0, 600));
  const end = box('trun', words(0, 2));
  const fragment = (offset: number) => box('moof', box('traf', header, time, box('trun', words(769, 2, offset, 20, 3, 30, 2)), end));
  const gap = fragment(0).length + 8;
  const media = box('mdat', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  const original = new Blob([Uint8Array.from([...initial, ...fragment(gap), ...media, ...box('mfra')])], { type: 'video/mp4' });
  const file = await movieForDecoding(original);
  assert.equal(file.type, original.type);
  const bytes = Buffer.from(await file.arrayBuffer());
  const first = initial.length;
  const firstMedia = first + bytes.readUInt32BE(first);
  const second = firstMedia + bytes.readUInt32BE(firstMedia);
  const secondMedia = second + bytes.readUInt32BE(second);
  assert.equal(bytes.readBigUInt64BE(first + 76), 600n);
  assert.equal(bytes.readBigUInt64BE(second + 76), 650n);
  assert.equal(first + bytes.readInt32BE(first + 100), firstMedia + 8);
  assert.equal(second + bytes.readInt32BE(second + 100), secondMedia + 8);
  assert.deepEqual([...bytes.subarray(firstMedia + 8, second)], [1, 2, 3, 4, 5]);
  assert.deepEqual([...bytes.subarray(secondMedia + 8)], [6, 7, 8, 9, 10, 11]);
  for (const body of [box('moof', box('traf', header, time, end)), [...media, ...fragment(gap)], fragment(gap).slice(0, -1)]) {
    const pass = new Blob([Uint8Array.from([...initial, ...body])]);
    assert.equal(await movieForDecoding(pass), pass);
  }
});

it('keeps lasting gaps, ignores jitter and stops adding time if the decoder already skipped ahead', () => {
  const spans = [1, 1.25, 1.25, 1.5, 1.625].map(timestamp => ({ timestamp, seconds: 0.125 }));
  const timing = soundSchedule(spans, 1);
  assert.deepEqual(timing.delay, [0, 0, 0, 125000, 125000]);
  for (const jump of [false, true]) {
    const clock = new AudioClock(timing);
    for (const { timestamp, seconds } of spans) clock.expect((timestamp - 1) * 1e6, seconds);
    assert.equal(clock.timestamp(0, 0.125), 0);
    assert.equal(clock.timestamp(125000, 0.125), 125000);
    assert.equal(clock.timestamp(250000, 0.125), 250000);
    assert.equal(clock.timestamp(jump ? 500000 : 375000, 0.125), 500000);
    assert.equal(clock.timestamp(jump ? 625000 : 500000, 0.125), 625000);
  }
  const mismatch = new AudioClock(timing);
  mismatch.expect(1_000_001, 0.125);
  mismatch.expect(1_500_000, 0.125);
  mismatch.timestamp(0, 0.125);
  assert.equal(mismatch.timestamp(125000, 0.2), 125000);
});

it('detects fast runs in presentation order using at most 120 samples', () => {
  const times = Array.from({ length: 120 }, (_, i) => i / 24);
  assert.equal(RATE_SAMPLE, 120);
  assert.equal(variableRate(times, 24), false);
  assert.equal(variableRate([], 0), false);
  for (let i = 60; i < times.length; i++) times[i] = 2.5 + (i - 60) / 36;
  assert.equal(variableRate(times.reverse(), 30), true);
});
