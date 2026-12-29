/** Tests of ⇧⌘. and ⇧⌘, : which key steps which way, and the size each step lands on. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { steppedTextPx, textAlignmentShortcut, textSizeKeyStep, type SizeKeyPress } from '../src/lib/text-size-step.ts';

const key = (over: Partial<SizeKeyPress>): SizeKeyPress => ({ key: '.', code: 'Period', metaKey: true, ctrlKey: false, altKey: false, shiftKey: true, ...over });

describe('steppedTextPx', () => {
  it('goes to the next size in the list either way', () => {
    assert.equal(steppedTextPx(16, 1), 18);
    assert.equal(steppedTextPx(16, -1), 14);
    assert.equal(steppedTextPx(15, 1), 16);
    assert.equal(steppedTextPx(15, -1), 14);
    assert.equal(steppedTextPx(48, 1), 64);
  });

  it('grows and shrinks by a quarter past the last size, never below it', () => {
    assert.equal(steppedTextPx(200, 1), 250);
    assert.equal(steppedTextPx(250, -1), 200);
    assert.equal(steppedTextPx(210, -1), 200);
  });

  it('grows in whole pixels below the first preset and respects the allowed range', () => {
    assert.equal(steppedTextPx(8, 1), 9);
    assert.equal(steppedTextPx(8.4, 1), 9);
    assert.equal(steppedTextPx(9.8, 1), 10);
    assert.equal(steppedTextPx(10, 1), 12);
    assert.equal(steppedTextPx(4, 1, { min: 7, max: 9 }), 7);
    assert.equal(steppedTextPx(8, 1, { min: 3, max: 8 }), undefined);
  });

  it('goes one pixel down below the first size and stops at the range ends', () => {
    assert.equal(steppedTextPx(10, -1), 9);
    assert.equal(steppedTextPx(8, -1), undefined);
    assert.equal(steppedTextPx(400, 1), undefined);
    assert.equal(steppedTextPx(380, 1), 400);
  });
});

describe('textSizeKeyStep', () => {
  it('reads ⇧⌘. as bigger and ⇧⌘, as smaller on a Mac', () => {
    assert.equal(textSizeKeyStep(key({ key: '>', keyCode: 190 }), true), 1);
    assert.equal(textSizeKeyStep(key({ key: '<', code: 'Comma', keyCode: 188 }), true), -1);
    assert.equal(textSizeKeyStep(key({ key: '.' }), true), 1);
    assert.equal(textSizeKeyStep(key({ key: '>' }), true), 1);
  });

  it('wants Ctrl elsewhere, and ⇧ without ⌥', () => {
    assert.equal(textSizeKeyStep(key({ metaKey: false, ctrlKey: true, key: '>', keyCode: 190 }), false), 1);
    assert.equal(textSizeKeyStep(key({ key: '>', keyCode: 190 }), false), undefined);
    assert.equal(textSizeKeyStep(key({ shiftKey: false, keyCode: 190 }), true), undefined);
    assert.equal(textSizeKeyStep(key({ altKey: true, keyCode: 190 }), true), undefined);
  });

  it('leaves keys that only make . or , on some layouts alone', () => {
    assert.equal(textSizeKeyStep(key({ key: ':', code: 'Period', keyCode: 190 }), true), undefined);
    assert.equal(textSizeKeyStep(key({ key: '.', code: 'Slash' }), true), undefined);
    assert.equal(textSizeKeyStep(key({ key: '>', code: 'IntlBackslash', keyCode: 226 }), true), undefined);
    assert.equal(textSizeKeyStep(key({ key: '>', code: 'Backquote', keyCode: 192 }), true), undefined);
  });
});

describe('alignment chords', () => {
  it('requires Shift and only the command modifier for this keyboard', () => {
    for (const [letter, align] of [['L', 'left'], ['E', 'center'], ['R', 'right'], ['J', 'justify']] as const) {
      const press = key({ key: letter, code: 'Key' + letter });
      assert.equal(textAlignmentShortcut(press, true), align);
      assert.equal(textAlignmentShortcut({ ...press, ctrlKey: true, metaKey: false }, false), align);
      assert.equal(textAlignmentShortcut({ ...press, altKey: true }, true), undefined);
      assert.equal(textAlignmentShortcut({ ...press, ctrlKey: true }, true), undefined);
      assert.equal(textAlignmentShortcut({ ...press, shiftKey: false }, true), undefined);
    }
  });

  it('respects Latin remappings and falls back to the physical letter on other layouts', () => {
    assert.equal(textAlignmentShortcut(key({ key: 'r', code: 'KeyD' }), true), 'right');
    assert.equal(textAlignmentShortcut(key({ key: '\u00e4', code: 'KeyR' }), true), undefined);
    assert.equal(textAlignmentShortcut(key({ key: '\u043a', code: 'KeyR' }), true), 'right');
    assert.equal(textAlignmentShortcut(key({ key: '\u043a', code: 'KeyR', keyCode: 69 }), true), 'center');
    assert.equal(textAlignmentShortcut(key({ key: '?', code: 'KeyR' }), true), undefined);
  });
});
