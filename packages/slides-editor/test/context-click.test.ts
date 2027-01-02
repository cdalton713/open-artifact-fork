import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isContextMenuKey, isMacControlClick, menuPointOn, startsInField } from '../src/lib/context-click.ts';

const key = (k: string, mods: { shift?: boolean; meta?: boolean; ctrl?: boolean; alt?: boolean } = {}) => ({
  key: k,
  shiftKey: Boolean(mods.shift),
  metaKey: Boolean(mods.meta),
  ctrlKey: Boolean(mods.ctrl),
  altKey: Boolean(mods.alt),
});

describe('keys that open a context menu', () => {
  it('takes the menu key and Shift+F10 only', () => {
    assert.equal(isContextMenuKey(key('ContextMenu')), true);
    assert.equal(isContextMenuKey(key('F10', { shift: true })), true);
    assert.equal(isContextMenuKey(key('F10')), false);
    assert.equal(isContextMenuKey(key('F10', { shift: true, ctrl: true })), false);
  });
});

describe('a Control-click on a Mac', () => {
  const press = (pointerType: string, ctrlKey = true, button = 0) => ({ pointerType, ctrlKey, button });

  it('counts for a mouse, and a pen without touch points', () => {
    assert.equal(isMacControlClick(press('mouse'), true, 5), true);
    assert.equal(isMacControlClick(press('pen'), true, 0), true);
    assert.equal(isMacControlClick(press('pen'), true, 5), false);
    assert.equal(isMacControlClick(press('touch'), true, 0), false);
  });

  it('is an ordinary click elsewhere, without Control, or with another button', () => {
    assert.equal(isMacControlClick(press('mouse'), false, 0), false);
    assert.equal(isMacControlClick(press('mouse', false), true, 0), false);
    assert.equal(isMacControlClick(press('mouse', true, 2), true, 0), false);
  });
});

describe('a long press in something typed into', () => {
  const inside = (...matches: string[]) => ({
    closest: (selector: string) => matches.some((one) => selector.split(', ').some((part) => part === one)) || null,
  });

  it('is a field for an input, a text area, a choice and editable text', () => {
    for (const field of ['input', 'textarea', 'select', '[contenteditable]:not([contenteditable="false"])']) {
      assert.equal(startsInField(inside(field)), true, field);
    }
  });

  it('is not one anywhere else, or where nothing was pressed', () => {
    assert.equal(startsInField(inside('button')), false);
    assert.equal(startsInField(null), false);
  });
});

describe('the menu opened from the keyboard on a row', () => {
  const view = { width: 1000, height: 600 };

  it('starts 40 across and 24 down, or at the middle of a smaller row', () => {
    assert.deepEqual(menuPointOn({ left: 700, top: 200, width: 260, height: 60 }, view), { x: 740, y: 224 });
    assert.deepEqual(menuPointOn({ left: 700, top: 200, width: 60, height: 28 }, view), { x: 730, y: 214 });
  });

  it('stays 8 inside the window when the row is partly out of it', () => {
    assert.deepEqual(menuPointOn({ left: 980, top: 590, width: 260, height: 28 }, view), { x: 992, y: 592 });
    assert.deepEqual(menuPointOn({ left: -80, top: -40, width: 60, height: 28 }, view), { x: 8, y: 8 });
  });
});
