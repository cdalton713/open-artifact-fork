import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { slideMoveKey } from '../src/lib/slide-order-key.ts';
import { shortcutGroups } from '../src/lib/shortcut-list.ts';

const press = (key: string, mods: { meta?: boolean; ctrl?: boolean; shift?: boolean; alt?: boolean } = {}) => ({
  key,
  code: key,
  metaKey: Boolean(mods.meta),
  ctrlKey: Boolean(mods.ctrl),
  shiftKey: Boolean(mods.shift),
  altKey: Boolean(mods.alt),
});

describe('the keys that move a slide in the order', () => {
  it('goes one place, or all the way with Shift', () => {
    assert.equal(slideMoveKey(press('ArrowUp', { meta: true }), true), 'earlier');
    assert.equal(slideMoveKey(press('ArrowDown', { meta: true }), true), 'later');
    assert.equal(slideMoveKey(press('ArrowUp', { meta: true, shift: true }), true), 'start');
    assert.equal(slideMoveKey(press('ArrowDown', { ctrl: true, shift: true }), false), 'end');
  });

  it('takes the command key of the platform and no other', () => {
    assert.equal(slideMoveKey(press('ArrowUp', { ctrl: true }), true), null);
    assert.equal(slideMoveKey(press('ArrowUp', { meta: true }), false), null);
    for (const apple of [true, false]) {
      assert.equal(slideMoveKey(press('ArrowUp', { meta: true, ctrl: true }), apple), null);
      assert.equal(slideMoveKey(press('ArrowUp', { meta: apple, ctrl: !apple, alt: true }), apple), null);
      assert.equal(slideMoveKey(press('ArrowUp'), apple), null);
      assert.equal(slideMoveKey(press('ArrowLeft', { meta: apple, ctrl: !apple }), apple), null);
    }
  });

  it('is listed in Keyboard shortcuts where slides can be moved', () => {
    const labels = (readOnly: boolean): string[] => shortcutGroups({ readOnly, comments: false, singleKeys: true, apple: true }).flatMap((group) => group.rows.map((row) => row.label));
    const rows = ['Move a slide up or down', 'Move a slide to the beginning or end'];
    for (const row of rows) {
      assert.ok(labels(false).includes(row), row);
      assert.ok(!labels(true).includes(row), row);
    }
  });
});
