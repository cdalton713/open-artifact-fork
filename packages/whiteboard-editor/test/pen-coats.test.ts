import assert from 'node:assert/strict';
import { it } from 'node:test';
import { DRAIN_LEVELS, distinctInks, drainKeyframes, inkChannels } from '../src/lib/pen-coats.ts';

it('tells a new pen color from one that only looks the same', () => {
  assert.deepEqual(inkChannels('#f80'), [255, 136, 0]);
  assert.deepEqual(inkChannels('rgb(10, 20, 30)'), [10, 20, 30]);
  assert.equal(distinctInks('#1e1e1e', '#202020'), false);
  assert.equal(distinctInks('#1e1e1e', '#e03131'), true);
  assert.equal(distinctInks('currentColor', 'currentColor'), false);
});

it('drains the old color from below its tip end to nothing, one keyframe per step', () => {
  const frames = drainKeyframes('drain');
  assert.equal(frames.match(/%\{/g)?.length, DRAIN_LEVELS.length);
  assert.ok(frames.startsWith('@keyframes drain{0.0%{'));
  assert.ok(frames.includes('100.0%{'));
});
