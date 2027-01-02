import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FOCUS_REGIONS, HOME, escapesToStage, regionsToTry, thumbsTakeDelete, walkOf, type FocusRegion } from '../src/lib/focus-regions.ts';

const plain = { key: 'F6', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false };

/** The first of `order` that is showing. */
const first = (order: readonly FocusRegion[], showing: readonly FocusRegion[]): FocusRegion | undefined => order.find((id) => showing.includes(id));

describe('walkOf', () => {
  it('walks on with F6, back with Shift, and leaves Alt+F6 and other keys', () => {
    assert.equal(walkOf(plain), 1);
    assert.equal(walkOf({ ...plain, shiftKey: true }), -1);
    assert.equal(walkOf({ ...plain, altKey: true }), null);
    assert.equal(walkOf({ ...plain, key: 'F5' }), null);
  });
});

describe('regionsToTry', () => {
  it('starts from the slide when the focus is in no region, and tries the slide last', () => {
    assert.deepEqual(regionsToTry(null, 1), ['format', 'foot', 'end', 'pager', 'thumbs', 'edge', 'panel', 'toasts', 'start', 'notice', 'stage']);
    assert.deepEqual(regionsToTry(null, -1), ['notice', 'start', 'toasts', 'panel', 'edge', 'thumbs', 'pager', 'end', 'foot', 'format', 'stage']);
  });

  it('goes round every other region from the one that has the focus', () => {
    for (const at of FOCUS_REGIONS) {
      const on = regionsToTry(at, 1);
      assert.equal(on.length, FOCUS_REGIONS.length - 1);
      assert.ok(!on.includes(at));
      assert.deepEqual(regionsToTry(at, -1), [...on].reverse());
    }
    assert.equal(regionsToTry('toasts', 1)[0], 'start');
    assert.equal(regionsToTry('start', -1)[0], 'toasts');
  });

  it('walks through the regions that show and comes back to the slide', () => {
    const showing: FocusRegion[] = ['stage', 'format', 'foot', 'end', 'pager', 'thumbs', 'panel'];
    const seen: FocusRegion[] = [];
    let at: FocusRegion = HOME;
    do {
      at = first(regionsToTry(at, 1), showing)!;
      seen.push(at);
    } while (at !== HOME);
    assert.deepEqual(seen, ['format', 'foot', 'end', 'pager', 'thumbs', 'panel', 'stage']);
  });

  it('goes on past the notifications from where it was called to them', () => {
    const showing: FocusRegion[] = ['stage', 'format', 'foot', 'thumbs', 'toasts'];
    const from = (step: 1 | -1, went: 1 | -1) => first(regionsToTry('toasts', step, { from: 'format', step: went }), showing);
    assert.equal(from(1, 1), 'foot');
    assert.equal(from(-1, 1), 'format');
    assert.equal(from(-1, -1), 'stage');
    assert.equal(from(1, -1), 'format');
  });

  it('goes on past the notifications from the slide when the focus was nowhere', () => {
    assert.equal(regionsToTry('toasts', 1, { from: null, step: 1 })[0], 'format');
    assert.equal(regionsToTry('toasts', -1, { from: null, step: 1 })[0], 'stage');
  });
});

describe('escapesToStage', () => {
  const escape = { ...plain, key: 'Escape' };

  it('leaves the strip and the panel, and nothing else', () => {
    assert.deepEqual(FOCUS_REGIONS.filter((id) => escapesToStage(escape, id)), ['format', 'panel']);
    assert.equal(escapesToStage(escape, null), false);
  });

  it('is a bare Escape', () => {
    assert.equal(escapesToStage({ ...escape, shiftKey: true }, 'format'), false);
    assert.equal(escapesToStage({ ...escape, metaKey: true }, 'format'), false);
    assert.equal(escapesToStage({ ...escape, key: 'Enter' }, 'format'), false);
  });
});

describe('thumbsTakeDelete', () => {
  const del = { ...plain, key: 'Delete' };
  const there = { walked: true, onThumbs: true, slides: 3 };

  it('is the slide\u2019s once F6 reached the thumbnails', () => {
    assert.equal(thumbsTakeDelete(del, there), true);
    assert.equal(thumbsTakeDelete({ ...del, key: 'Backspace' }, there), true);
  });

  it('stays the table\u2019s after a press with the pointer, off the thumbnails, and in a deck of one slide', () => {
    assert.equal(thumbsTakeDelete(del, { ...there, walked: false }), false);
    assert.equal(thumbsTakeDelete(del, { ...there, onThumbs: false }), false);
    assert.equal(thumbsTakeDelete(del, { ...there, slides: 1 }), false);
  });

  it('is a plain press of the key', () => {
    for (const held of ['metaKey', 'ctrlKey', 'altKey', 'repeat'] as const) assert.equal(thumbsTakeDelete({ ...del, [held]: true }, there), false, held);
    assert.equal(thumbsTakeDelete({ ...del, key: 'x' }, there), false);
  });
});
