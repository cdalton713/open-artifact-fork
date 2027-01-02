import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isBackdrop, landsBeforeEditor, typesCharacter } from '../src/lib/typed-key.ts';

const press = (key: string, more: Partial<{ code: string; keyCode: number; metaKey: boolean; ctrlKey: boolean; altKey: boolean }> = {}) => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  ...more,
});

describe('a key that types into what is selected', () => {
  it('counts characters, dead keys and the keys of an input method', () => {
    assert.equal(typesCharacter(press('a'), true), true);
    assert.equal(typesCharacter(press('Dead'), true), true);
    assert.equal(typesCharacter(press('Process', { keyCode: 229 }), false), true);
    assert.equal(typesCharacter(press('Unidentified', { keyCode: 229 }), false), true);
  });

  it('leaves unknown keys, commands and Space', () => {
    assert.equal(typesCharacter(press('Unidentified', { keyCode: 0 }), false), false);
    assert.equal(typesCharacter(press('a', { metaKey: true }), true), false);
    assert.equal(typesCharacter(press('a', { ctrlKey: true }), false), false);
    assert.equal(typesCharacter(press(' '), true), false);
    assert.equal(typesCharacter(press('ArrowLeft'), true), false);
  });

  it('is put in by the editor on an iPad only', () => {
    const ipad = { platform: 'iPad', maxTouchPoints: 5 };
    assert.equal(landsBeforeEditor({ key: 'a' }, ipad), true);
    assert.equal(landsBeforeEditor({ key: 'Dead' }, ipad), false);
    assert.equal(landsBeforeEditor({ key: 'a' }, { platform: 'MacIntel', maxTouchPoints: 0 }), false);
  });

  it('starts no label on a shape that covers the slide', () => {
    assert.equal(isBackdrop({ x: 0, y: 0, w: 1920, h: 1080 }), true);
    assert.equal(isBackdrop({ x: -10, y: -10, w: 1940, h: 1100 }), true);
    assert.equal(isBackdrop({ x: 0, y: 0, w: 1920, h: 1079 }), false);
    assert.equal(isBackdrop({ x: 1, y: 0, w: 1920, h: 1080 }), false);
    assert.equal(isBackdrop({ x: 200, y: 200, w: 400, h: 300 }), false);
    assert.equal(isBackdrop(null), false);
  });
});
