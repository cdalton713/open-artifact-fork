import assert from 'node:assert/strict';
import { test } from 'node:test';
import { framePlace, playedCut, playedSpans } from '@openartifactsai/editor-kit/video-codecs';
import { selectionWindow, variableCadence } from '../src/clip/part-clock.ts';

test('an isolated short frame does not make a constant rate clip irregular', () => {
  const times = Array.from({ length: 16 }, (_, i) => i / 25);
  const shuffled = times.toReversed();
  shuffled[4] = shuffled[4]! - 0.02;
  assert.equal(variableCadence(shuffled, 25), false);
  assert.equal(variableCadence(times.map((t, i) => t + (i % 2) * 0.01), 25), true);
  assert.equal(variableCadence([], 24), false);
});

test('trim across two movie edits places the kept pictures and samples on one clock', () => {
  const parts = [
    { at: 0, from: 0, length: 1 },
    { at: 1, from: 2, length: 1.5 },
  ];
  const cut = playedCut(new Map([[1, parts], [2, parts]]), 1, 2, 0)!;
  assert.equal(cut.length, 2.5);
  const slice = selectionWindow(cut, 0.5, 1.5, true);
  assert.deepEqual(slice.trim, { start: 0.5, end: 2.5 });
  const kept = Array.from({ length: 48 }, (_, i) => framePlace(slice.picture, i / 24, (i + 1) / 24, 24));
  assert.equal(kept.filter(Boolean).length, 24);
  assert.equal(kept[12], null);
  assert.equal(kept[36]?.at, 0.5);
  assert.deepEqual(playedSpans(slice.sound, 0.25, 1.75), [
    { start: 0.25, end: 0.5, at: 0.25 }, { start: 1.5, end: 1.75, at: 0.5 },
  ]);
  assert.equal(parts[1]!.from, 2);
});

test('a continuous sound track can start earlier than the picture without shifting the edit', () => {
  const cut = playedCut(new Map([[5, [{ at: 0, from: 0, length: 3 }, { at: 3, from: 7, length: 2 }]]]), 5, 6, 5)!;
  const decoded = selectionWindow(cut, 4, 5, true);
  assert.deepEqual(decoded.trim, { start: 4, end: 9 });
  assert.deepEqual(decoded.picture, [{ at: 0, from: 4, length: 1 }]);
  assert.deepEqual(decoded.sound, [{ at: 0, from: 0, length: 1 }]);
  const copied = selectionWindow(cut, 4, 5, false);
  assert.deepEqual(copied.trim, { start: 8, end: 9 });
  assert.deepEqual(copied.sound, [{ at: 0, from: 4, length: 1 }]);
});
