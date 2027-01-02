import assert from 'node:assert/strict';
import { test } from 'node:test';
import { packetBreaks, padSound, payloadSeconds, sampleClock, type SoundClock } from '../src/clip/sound-clock.ts';

test('a transient timestamp jump is not a break, even between two sustained pauses', () => {
  const stamps = [0, 0.1, 0.35, 0.45, 0.6, 0.65, 0.95].map((timestamp) => ({ timestamp, seconds: 0.1 }));
  assert.deepEqual(packetBreaks(stamps).map((b) => [b.index, Math.round(b.seconds * 1000)]), [[2, 150], [6, 200]]);
  assert.deepEqual(packetBreaks([{ timestamp: 5, seconds: 0.1 }, { timestamp: 5.11, seconds: 0.1 }]), []);
  assert.deepEqual(packetBreaks([]), []);
});

test('audio duration comes from the compression format, independent of container gaps', () => {
  const audio = { sampleRate: 24_000, numberOfChannels: 2 };
  assert.equal(payloadSeconds({ ...audio, codec: 'aac' }, new Uint8Array()), 1024 / 24_000);
  assert.equal(payloadSeconds({ ...audio, codec: 'mp3' }, new Uint8Array()), 576 / 24_000);
  assert.equal(payloadSeconds({ ...audio, codec: 'opus' }, new Uint8Array([0x83, 4])), 0.01);
  assert.equal(payloadSeconds({ ...audio, codec: 'pcm-s16' }, new Uint8Array(96)), 0.001);
  assert.equal(payloadSeconds({ ...audio, codec: 'flac' }, new Uint8Array(96)), null);
});

function stereo({ length, sampleRate }: AudioBufferOptions): AudioBuffer {
  const channels = [new Float32Array(length), new Float32Array(length)];
  return {
    length, sampleRate, duration: length / sampleRate, numberOfChannels: 2,
    getChannelData: (i) => channels[i]!,
    copyFromChannel: (target, i, start = 0) => target.set(channels[i]!.subarray(start, start + target.length)),
    copyToChannel: (source, i, start = 0) => { channels[i]!.set(source, start); },
  };
}

const clock: SoundClock = { first: 0, length: 0.11, rests: [{ at: 0.06, seconds: 0.08 }], priming: 0.07 };

test('insert silence after decoder lead-in, without padding again on decoders that keep time', () => {
  const raw = stereo({ length: 800, sampleRate: 8000 });
  raw.getChannelData(0).fill(1);
  raw.getChannelData(1).fill(-1);
  const repaired = padSound(raw, clock, stereo);
  assert.equal(repaired.length, 1440);
  for (const ch of [0, 1]) {
    const samples = repaired.getChannelData(ch);
    const level = ch ? -1 : 1;
    assert.equal(samples[399], level);
    assert.ok(samples.subarray(400, 1040).every((v) => !v));
    assert.equal(samples[1040], level);
  }
  assert.equal(padSound(repaired, clock, stereo), repaired);
  assert.equal(padSound(raw, { ...clock, length: 4 }, stereo), raw);
  assert.equal(padSound(raw, { ...clock, rests: [] }, stereo), raw);
});

test('a worker keeps natural decoder jumps and restores only flattened clocks', () => {
  const compact = sampleClock(clock);
  const timed = sampleClock(clock);
  assert.equal(compact(0, 0.06), 0);
  assert.equal(compact(0.06, 0.05), 0.14);
  assert.equal(timed(0, 0.06), 0);
  assert.equal(timed(0.14, 0.05), 0.14);
});
