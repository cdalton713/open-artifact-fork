import { test } from 'node:test';
import assert from 'node:assert/strict';
import { givesFocusBack, returnTargets } from '../src/lib/expand-return.ts';

const keyboard = { path: 'A', keyboard: true };
const mouse = { path: 'A', keyboard: false };

test('focus goes back after the keyboard opened it, and on touch screens always', () => {
  assert.equal(givesFocusBack({ opener: keyboard, touch: false, toScreen: false }), true);
  assert.equal(givesFocusBack({ opener: mouse, touch: false, toScreen: false }), false);
  assert.equal(givesFocusBack({ opener: null, touch: false, toScreen: false }), false);
  assert.equal(givesFocusBack({ opener: mouse, touch: true, toScreen: false }), true);
  assert.equal(givesFocusBack({ opener: null, touch: true, toScreen: false }), true);
});

test('nothing is given back when Prototype view returns', () => {
  assert.equal(givesFocusBack({ opener: keyboard, touch: true, toScreen: true }), false);
});

test('the opener comes first, and the artboard being looked at stands in for it', () => {
  assert.deepEqual(returnTargets(keyboard, 'B'), ['A', 'B']);
  assert.deepEqual(returnTargets(keyboard, 'A'), ['A']);
  assert.deepEqual(returnTargets(null, 'B'), ['B']);
});
