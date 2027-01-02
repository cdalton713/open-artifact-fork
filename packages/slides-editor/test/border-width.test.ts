import assert from 'node:assert/strict';
import { test } from 'node:test';
import { widestBorder } from '../src/lib/border-width.ts';

test('shapes alone and pictures alone take a border up to 32, anything else up to 16', () => {
  assert.equal(widestBorder(['shape', 'rule']), 32);
  assert.equal(widestBorder(['image', 'image']), 32);
  assert.equal(widestBorder(['shape', 'image']), 16);
  assert.equal(widestBorder(['shape', 'text']), 16);
  assert.equal(widestBorder(['box']), 16);
  assert.equal(widestBorder([]), 16);
});
