import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { breaksLine, isBoldKey, isStrikeKey, listKey, sizeChoices, stepFontSize, textAlignKey, textSizeKey, typedSize } from '../src/lib/text-keys.ts';

const key = (k: string, extra: Partial<{ code: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) => ({
  key: k,
  code: extra.code ?? '',
  metaKey: extra.metaKey ?? true,
  ctrlKey: extra.ctrlKey ?? false,
  shiftKey: extra.shiftKey ?? true,
  altKey: extra.altKey ?? false,
});

describe('text keys', () => {
  it('reads strikethrough, lists, sizes and alignment with Shift and ⌘', () => {
    assert.equal(isStrikeKey(key('X', { code: 'KeyX' }), true), true);
    assert.equal(isStrikeKey(key('x', { shiftKey: false }), true), false);
    assert.equal(listKey(key('&', { code: 'Digit7' }), true), 'ol');
    assert.equal(listKey(key('*', { code: 'Digit8' }), true), 'ul');
    assert.equal(textSizeKey(key('>', { code: 'Period' }), true), 1);
    assert.equal(textSizeKey(key('<', { code: 'Comma' }), true), -1);
    assert.equal(textAlignKey(key('E', { code: 'KeyE' }), true), 'center');
    assert.equal(textAlignKey(key('E', { code: 'KeyE', metaKey: false, ctrlKey: true }), false), 'center');
    assert.equal(textAlignKey(key('E', { code: 'KeyE', altKey: true }), true), null);
    assert.equal(textAlignKey(key('j', { code: 'KeyJ' }), true), 'justify');
    assert.equal(textAlignKey(key('R', { code: 'KeyR' }), true), 'right');
    assert.equal(textAlignKey(key('k', { code: 'KeyK' }), true), null);
  });

  it('breaks the line in a table cell on Enter with Shift or Alt, and leaves the cell on the others', () => {
    const enter = (extra: Parameters<typeof key>[1]) => key('Enter', { metaKey: false, shiftKey: false, ...extra });
    assert.equal(breaksLine(enter({}), false), false);
    assert.equal(breaksLine(enter({ shiftKey: true }), true), true);
    assert.equal(breaksLine(enter({ shiftKey: true }), false), false, 'a capital the on-screen keyboard holds Shift for');
    assert.equal(breaksLine(enter({ altKey: true }), false), true);
    assert.equal(breaksLine(enter({ metaKey: true, shiftKey: true }), true), false);
    assert.equal(breaksLine(enter({ ctrlKey: true, altKey: true }), false), false);
    assert.equal(breaksLine(key('Tab', { metaKey: false }), true), false);
  });

  it('reads Alt+Shift+5 as strikethrough off Apple platforms, by the physical key', () => {
    const five = key('%', { code: 'Digit5', metaKey: false, altKey: true });
    assert.equal(isStrikeKey(five, false), true);
    assert.equal(isStrikeKey(five, true), false);
    assert.equal(isStrikeKey({ ...five, shiftKey: false }, false), false);
    const control = key('X', { code: 'KeyX', metaKey: false, ctrlKey: true });
    assert.equal(isStrikeKey(control, false), true);
    assert.equal(isStrikeKey({ ...control, altKey: true }, false), false);
  });

  it('reads bold with the command key alone', () => {
    assert.equal(isBoldKey(key('b', { code: 'KeyB', shiftKey: false }), true), true);
    assert.equal(isBoldKey(key('b', { code: 'KeyB', shiftKey: false, metaKey: false, ctrlKey: true }), true), false);
    assert.equal(isBoldKey(key('b', { code: 'KeyB', shiftKey: false, metaKey: false, ctrlKey: true }), false), true);
    assert.equal(isBoldKey(key('B', { code: 'KeyB' }), true), false);
    assert.equal(isBoldKey(key('b', { code: 'KeyB', shiftKey: false, altKey: true }), true), false);
  });

  it('steps through the common sizes, a quarter at a time past them', () => {
    assert.equal(stepFontSize(24, 1), 28);
    assert.equal(stepFontSize(25, 1), 28);
    assert.equal(stepFontSize(24, -1), 20);
    assert.equal(stepFontSize(200, 1), 250);
    assert.equal(stepFontSize(250, -1), 200);
    assert.equal(stepFontSize(9, -1), 8);
    assert.equal(stepFontSize(3, -1), 2);
    assert.equal(stepFontSize(2, -1), 2);
    assert.equal(stepFontSize(400, 1), 500);
    assert.equal(stepFontSize(1000, 1), 1000);
  });

  it('grows by a pixel below the common sizes', () => {
    assert.equal(stepFontSize(3, 1), 4);
    assert.equal(stepFontSize(8, 1), 9);
    assert.equal(stepFontSize(9.5, 1), 10);
    assert.equal(stepFontSize(8, -1), 7);
    assert.equal(stepFontSize(2, -1), 2);
  });

  it('lists sizes, with the one a text has', () => {
    assert.deepEqual(sizeChoices([27]).slice(6, 9), [24, 27, 28]);
  });

  it('reads a typed size: none for an empty field, one decimal, within range', () => {
    assert.equal(typedSize(' '), null);
    assert.equal(typedSize('48'), 48);
    assert.equal(typedSize('36 px'), 36);
    assert.equal(typedSize('\uff14\uff18'), 48);
    assert.equal(typedSize('12.34'), 12.3);
    assert.equal(typedSize('0.5'), 2);
    assert.equal(typedSize('4000'), 1000);
    for (const none of ['abc', '0', '-4', 'px', '12 14']) assert.equal(typedSize(none), undefined, none);
  });
});
