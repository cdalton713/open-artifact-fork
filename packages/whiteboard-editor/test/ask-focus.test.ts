import assert from 'node:assert/strict';
import { it } from 'node:test';
import { returningRange } from '../src/collab/ask-focus.ts';

it('keeps a draft selection on dismissal and moves to its end on send', () => {
  assert.deepEqual(returningRange(2, 5, 9, false, false, false), [2, 5]);
  assert.deepEqual(returningRange(2, 5, 9, false, true, false), [5, 5]);
  assert.deepEqual(returningRange(2, 5, 9, false, true, true), [2, 5]);
  assert.deepEqual(returningRange(0, 9, 9, true, true, false), [0, 9]);
  assert.deepEqual(returningRange(0, 9, 9, false, true, false), [9, 9]);
});
