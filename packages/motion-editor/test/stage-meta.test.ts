import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_SCENE_BUILDS, filmSeconds, playSeconds } from '@openartifactsai/motion-core';
import type { StageMeta } from '@openartifactsai/motion-stage';
import { readStageMeta } from '../src/engine/stage-meta.ts';

const meta = (scenes: StageMeta['scenes']): StageMeta => ({
  width: 640,
  height: 360,
  fps: 24,
  duration: playSeconds(10),
  filmDuration: filmSeconds(10),
  chapters: [],
  scenes,
  background: ['#000000', '#000000'],
  parts: [],
});
const reports = (n: number): NonNullable<StageMeta['scenes']> => Array.from({ length: n }, (_, i) => ({ id: 'part-' + (i + 1), state: 'final' }));

test('the editor keeps a scene report of up to the most parts, and drops a longer one', () => {
  assert.equal(readStageMeta(meta(reports(MAX_SCENE_BUILDS))).scenes?.length, MAX_SCENE_BUILDS);
  assert.equal(readStageMeta(meta(reports(MAX_SCENE_BUILDS + 1))).scenes, null);
  assert.equal(readStageMeta(meta(null)).scenes, null);
  // The rest of the meta is kept as it came.
  assert.equal(readStageMeta(meta(reports(MAX_SCENE_BUILDS + 1))).width, 640);
});
