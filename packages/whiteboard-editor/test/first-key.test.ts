import assert from 'node:assert/strict';
import { it } from 'node:test';
import { losesFirstKey } from '../src/lib/first-key.ts';

const ipad = { apple: true, touchPoints: 5, streamsFrom: true };

it('puts in the character that opened the editor only where the device loses it', () => {
  assert.equal(losesFirstKey('h', ipad), true);
  assert.equal(losesFirstKey('😀', ipad), true, 'one character of two code units');
  assert.equal(losesFirstKey('Enter', ipad), false);
  assert.equal(losesFirstKey('Dead', ipad), false);
  assert.equal(losesFirstKey('h', { ...ipad, touchPoints: 0 }), false, 'a Mac types it by itself');
  assert.equal(losesFirstKey('h', { ...ipad, apple: false }), false);
  assert.equal(losesFirstKey('h', { ...ipad, streamsFrom: false }), false);
});
