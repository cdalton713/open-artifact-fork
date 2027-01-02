import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { modelRate, patchSize } from '../src/music/features.ts';
import { musicDetector } from '../src/music/recognition.ts';

test('the offline classifier distinguishes an arpeggio from a test tone and silence', () => {
  const bytes = Uint8Array.from(readFileSync(new URL('../models/music.bin', import.meta.url)));
  const detect = musicDetector(bytes.buffer);
  const tone = Float32Array.from({ length: patchSize }, (_, n) => 0.4 * Math.sin((n / modelRate) * 440 * 2 * Math.PI));
  const melody = Float32Array.from({ length: patchSize }, (_, i) => {
    let v = 0;
    for (const [n, key] of [60, 67, 72, 64, 60, 67, 72, 76].entries()) {
      const t = i / modelRate - n / 8;
      if (t < 0) break;
      const root = 440 * 2 ** ((key - 69) / 12);
      for (let h = 1; h <= 5; h++) v += (0.35 / h) * Math.sin(t * root * h * 2 * Math.PI) * Math.exp(-t * (6 + h));
    }
    return v;
  });
  assert.ok(detect(melody, 1)[0]! > 0.75);
  assert.ok(detect(tone, 1)[0]! < 0.001);
  assert.ok(detect(new Float32Array(patchSize), 1)[0]! < 0.001);
  assert.throws(() => musicDetector(new ArrayBuffer(12)), /invalid/i);
});

test('time windows stay on the 480 ms grid and pad the last fragment', () => {
  const weights = readFileSync(new URL('../models/music.bin', import.meta.url));
  const detect = musicDetector(Uint8Array.from(weights).buffer);
  for (const [length, expected] of [[0, 1], [15_760, 1], [15_761, 2], [23_440, 2], [23_441, 3]] as const) {
    assert.equal(detect(new Float32Array(length)).length, expected);
  }
  const samples = Float32Array.from({ length: 15_761 + 4 * 7680 }, (_, n) => Math.sin(n * n * 0.000018) * 0.24);
  const all = detect(samples);
  assert.equal(all.length, 6);
  assert.equal(all.at(-1), detect(samples.slice(5 * 7680))[0]);
  assert.deepEqual(detect(samples, 3), [all[0], all[3], all[5]]);
  assert.ok(all.every(p => p >= 0 && p <= 1));
});

test('nonfinite input cannot leak NaN scores into the music review', () => {
  const weights = readFileSync(new URL('../models/music.bin', import.meta.url));
  const detect = musicDetector(Uint8Array.from(weights).buffer);
  for (const invalid of [Infinity, NaN, -Infinity]) {
    const vote = detect(new Float32Array(20_000).fill(invalid));
    assert.equal(vote.length, 2);
    assert.ok(vote.every(n => Number.isFinite(n) && n >= 0 && n <= 1));
  }
});
