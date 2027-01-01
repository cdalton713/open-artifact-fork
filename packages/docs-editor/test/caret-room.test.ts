/** The line being written keeps clear of the toolbar at the foot of a writing embed. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CARET_GAP, scrollToClear } from '../src/editor/caret-room.ts';

describe('the room under the line being written', () => {
  it('is none while the caret ends above the toolbar by the gap or more', () => {
    assert.equal(scrollToClear(300, 560), 0);
    assert.equal(scrollToClear(560 - CARET_GAP, 560), 0);
  });

  it('is what brings the caret’s foot the gap above the toolbar, in whole pixels', () => {
    assert.equal(scrollToClear(561 - CARET_GAP, 560), 1);
    assert.equal(scrollToClear(614, 567), 47 + CARET_GAP);
    assert.equal(scrollToClear(600.2, 567, 0), 34);
    // A caret far below the pane comes up all the way.
    assert.equal(scrollToClear(4000, 567), 3433 + CARET_GAP);
  });
});
