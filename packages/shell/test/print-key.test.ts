/** The key that prints the page while the Shell itself has the keyboard, and the page's height in the browser's own print. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeReport } from '../src/shell/model.ts';
import { isPrintKey } from '../src/shell/print-key.ts';
import { printedHeightOf } from '../src/shell/printed-height.ts';

type Key = Parameters<typeof isPrintKey>[0];
const key = (over: Partial<Key>): Key => ({ key: 'p', keyCode: 80, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, ...over });

describe('the print shortcut', () => {
  it('is Cmd+P on a Mac and Ctrl+P elsewhere, and neither on the other', () => {
    assert.deepEqual([key({ metaKey: true }), key({ ctrlKey: true }), key({})].map((ev) => isPrintKey(ev, true)), [true, false, false]);
    assert.deepEqual([key({ metaKey: true }), key({ ctrlKey: true }), key({})].map((ev) => isPrintKey(ev, false)), [false, true, false]);
  });

  it('goes by the letter, and by the key where the layout has no such letter', () => {
    assert.equal(isPrintKey(key({ metaKey: true, key: 'P' }), true), true, 'with Caps Lock');
    assert.equal(isPrintKey(key({ metaKey: true, key: '\u0437' }), true), true, 'a Russian keyboard');
    for (const other of ['l', '\u00fc']) assert.equal(isPrintKey(key({ metaKey: true, key: other }), true), false, 'another letter is there');
  });

  it('is not with another modifier, or while a word is being composed', () => {
    for (const over of [{ altKey: true }, { shiftKey: true }, { ctrlKey: true }, { isComposing: true }]) assert.equal(isPrintKey(key({ metaKey: true, ...over }), true), false);
  });

  it('is told by the report of a page that prints itself', () => {
    assert.equal(normalizeReport({ prints: true }).prints, true);
    assert.equal(normalizeReport({ prints: 'yes' }).prints, undefined);
  });
});

describe('the height of the printed page', () => {
  it('is what the page says, up to half a million pixels', () => {
    assert.deepEqual([printedHeightOf(4800.4), printedHeightOf(1e9), printedHeightOf(0), printedHeightOf('4800'), printedHeightOf(NaN)], ['4800px', '500000px', null, null, null]);
  });
});
