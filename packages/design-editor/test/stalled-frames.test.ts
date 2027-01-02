import { test } from 'node:test';
import assert from 'node:assert/strict';
import { framesMayStall } from '../src/lib/stalled-frames.ts';

test('only an untouched desktop WebKit page skips the animation', () => {
  assert.equal(framesMayStall({ webkit: true, desktop: true, used: false }), true);
  assert.equal(framesMayStall({ webkit: true, desktop: true, used: true }), false);
  assert.equal(framesMayStall({ webkit: true, desktop: true, used: undefined }), false);
  assert.equal(framesMayStall({ webkit: false, desktop: true, used: false }), false);
  assert.equal(framesMayStall({ webkit: true, desktop: false, used: false }), false);
});
