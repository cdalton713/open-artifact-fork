import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { closeOpenMenu, menuAnchor, menuOpened } from '../src/lib/open-menu.ts';

describe('the open menu', () => {
  it('points at the last of its slides until it closes', () => {
    const closed = menuOpened({ close: () => undefined, slides: ['b', 'c'] });
    assert.equal(menuAnchor(), 'c');
    closed();
    assert.equal(menuAnchor(), undefined);
  });
  it('points nowhere when it is not a menu of slides', () => {
    const closed = menuOpened({ close: () => undefined });
    assert.equal(menuAnchor(), undefined);
    closed();
  });
  it('is closed by a paste', () => {
    let shut = 0;
    const closed = menuOpened({ close: () => shut++, slides: ['b'] });
    closeOpenMenu();
    assert.equal(shut, 1);
    closed();
    closeOpenMenu();
    assert.equal(shut, 1);
  });
  it('is the menu opened last, whichever closes after it', () => {
    const first = menuOpened({ close: () => undefined, slides: ['a'] });
    const second = menuOpened({ close: () => undefined, slides: ['b'] });
    first();
    assert.equal(menuAnchor(), 'b');
    second();
  });
});
