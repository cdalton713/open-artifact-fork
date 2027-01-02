import assert from 'node:assert/strict';
import { test } from 'node:test';
import { touchClipboardCommand, type TouchKeys, type TouchPlace } from '../src/lib/touch-clipboard.ts';

const press = (over: Partial<TouchKeys> = {}): TouchKeys => ({ code: 'KeyC', key: 'c', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, defaultPrevented: false, ...over });
const ipad: TouchPlace = { vendor: 'Apple Computer, Inc.', touchPoints: 5, typing: false, overlay: false, wordsSelected: false };

test('the command keys copy, cut and paste on an Apple touch device', () => {
  assert.equal(touchClipboardCommand(press(), ipad), 'copy');
  assert.equal(touchClipboardCommand(press({ code: 'KeyX', key: 'x' }), ipad), 'cut');
  assert.equal(touchClipboardCommand(press({ code: '', key: 'V' }), ipad), 'paste');
  assert.equal(touchClipboardCommand(press({ code: 'KeyB', key: 'b' }), ipad), undefined);
});

test('they are left alone elsewhere, in a field and under a menu', () => {
  assert.equal(touchClipboardCommand(press(), { ...ipad, vendor: 'Google Inc.' }), undefined);
  assert.equal(touchClipboardCommand(press(), { ...ipad, touchPoints: 0 }), undefined);
  assert.equal(touchClipboardCommand(press(), { ...ipad, typing: true }), undefined);
  assert.equal(touchClipboardCommand(press(), { ...ipad, overlay: true }), undefined);
  assert.equal(touchClipboardCommand(press({ defaultPrevented: true }), ipad), undefined);
});

test('only the command key alone counts', () => {
  for (const key of ['ctrlKey', 'altKey', 'shiftKey'] as const) assert.equal(touchClipboardCommand(press({ [key]: true }), ipad), undefined);
  assert.equal(touchClipboardCommand(press({ metaKey: false }), ipad), undefined);
});

test('selected words are copied by the browser, but a paste still comes to the slide', () => {
  assert.equal(touchClipboardCommand(press(), { ...ipad, wordsSelected: true }), undefined);
  assert.equal(touchClipboardCommand(press({ code: 'KeyV', key: 'v' }), { ...ipad, wordsSelected: true }), 'paste');
});
