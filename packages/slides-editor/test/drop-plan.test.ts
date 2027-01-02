import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planDrop, type DroppedKind } from '../src/lib/drop-plan.ts';

const KINDS: Record<string, DroppedKind> = { p: 'picture', c: 'clip', r: 'refused', o: 'other' };
const drop = (files: string, room: number): { place: string; words?: string } => {
  const plan = planDrop([...files].map((kind, n) => `${kind}${n}`), (file) => KINDS[file[0]!]!, room);
  return { place: plan.place.join(' '), words: plan.words };
};
const REST = 'This slide will then be full. Remove an element, or drop the rest on another slide.';

test('as many files go in as the slide has room for', () => {
  assert.deepEqual(drop('p'.repeat(14), 200).place.split(' ').length, 14);
  assert.deepEqual(drop('ppppp', 2), { place: 'p0 p1', words: `Placing the first 2 images. ${REST}` });
  assert.deepEqual(drop('ppp', 1), { place: 'p0', words: `Placing only the first image. ${REST}` });
  assert.deepEqual(drop('p', 1), { place: 'p0', words: undefined });
});

test('pictures come first, then clips', () => {
  assert.deepEqual(drop('cpcp', 4), { place: 'p1 p3 c0 c2', words: undefined });
  assert.deepEqual(drop('cpcp', 3), { place: 'p1 p3 c0', words: `Placing 3 of the files. ${REST}` });
  assert.deepEqual(drop('cc', 1), { place: 'c0', words: `Placing only one of the files. ${REST}` });
  assert.deepEqual(drop('cpp', 2), { place: 'p1 p2', words: `Placing the first 2 images. ${REST}` });
});

test('a clip that cannot play takes no place and is still tried', () => {
  assert.deepEqual(drop('rpp', 2), { place: 'p1 p2 r0', words: undefined });
});

test('a full slide takes nothing', () => {
  assert.deepEqual(drop('ppo', 0), { place: '', words: 'This slide is full \u2014 remove an element first.' });
});

test('files that are neither are counted', () => {
  assert.deepEqual(drop('o', 0), { place: '', words: 'Only image and video files (.mp4, .mov, .webm) can be dropped on a slide, so 1 file was left out.' });
  assert.deepEqual(drop('opoo', 1), { place: 'p1', words: 'Only image and video files (.mp4, .mov, .webm) can be dropped on a slide, so 3 files were left out.' });
  assert.equal(drop('ppo', 1).words, `Placing only the first image. ${REST} Only image and video files (.mp4, .mov, .webm) can be dropped on a slide, so 1 file was left out.`);
});
