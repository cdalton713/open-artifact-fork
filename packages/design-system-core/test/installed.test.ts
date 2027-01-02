import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lineHeightValue } from '../src/installed.ts';

test('lineHeightValue: a multiple of the size is a number, a length is px', () => {
  assert.equal(lineHeightValue('1.5em', 20), '1.5');
  assert.equal(lineHeightValue('1.4567em', 20), '1.457');
  assert.equal(lineHeightValue('150%', 20), '1.5');
  assert.equal(lineHeightValue('1.5', 20), '1.5');
  assert.equal(lineHeightValue('1.5rem', 20), '24px');
  assert.equal(lineHeightValue('24px', 20), '24px');
  assert.equal(lineHeightValue('normal', 20), undefined);
});
