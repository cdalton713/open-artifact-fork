import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wordsTooSmall } from '../src/lib/find-outline.ts';

test('words under 9px on screen are framed', () => {
  assert.equal(wordsTooSmall(16, 0.5), true);
  assert.equal(wordsTooSmall(16, 0.6), false);
  assert.equal(wordsTooSmall(9, 1), false);
});
