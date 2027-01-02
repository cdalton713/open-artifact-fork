import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isListKey } from '../src/comments/list-keys.ts';

const press = (key: string, more: Partial<Parameters<typeof isListKey>[0]> = {}): Parameters<typeof isListKey>[0] => ({
  key,
  code: 'KeyC',
  keyCode: 67,
  altKey: true,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  isComposing: false,
  target: null,
  ...more,
});

describe('the key of the comments list', () => {
  it('is Alt+C alone, in either case', () => {
    assert.equal(isListKey(press('c'), false), true);
    assert.equal(isListKey(press('C'), false), true);
    assert.equal(isListKey(press('c', { altKey: false }), false), false);
    for (const held of ['ctrlKey', 'metaKey', 'shiftKey'] as const) assert.equal(isListKey(press('c', { [held]: true }), false), false, held);
  });

  it('is left to the letter it types on Apple platforms', () => {
    assert.equal(isListKey(press('ç'), true), false);
  });

  it('is read by where the key is on a keyboard that types no Latin letters', () => {
    assert.equal(isListKey(press('с'), false), true);
    assert.equal(isListKey(press('ㅊ'), false), true);
    // Another Latin layout: the letter counts, not the place.
    assert.equal(isListKey(press('j'), false), false);
    assert.equal(isListKey(press('c', { code: 'KeyI' }), false), true);
  });

  it('is an input method’s own while it composes', () => {
    assert.equal(isListKey(press('c', { isComposing: true }), false), false);
    assert.equal(isListKey(press('Process', { keyCode: 229 }), false), false);
  });
});
