/**
 * The Shell's toasts over a page that says where they go: in the page's column, under its notices, as wide as the
 * page's toasts, kept on screen.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { toastColumn } from '../src/lib/toast-place.ts';

/** A 1280 by 800 window; the frame fills it under a 48px bar. */
const view = { width: 1280, height: 800 };
const frame = { left: 0, top: 48, right: 1280, bottom: 800 };

describe('the Shell\'s toasts in the page\'s column', () => {
  it('hang from the place, measured from the frame\'s top, their end on the column\'s, 360px wide', () => {
    assert.deepEqual(toastColumn({ top: 172, end: 12 }, frame, view, false), { top: 220, end: 12, width: 360, room: 800 - 16 - 220 });
  });

  it('count the end from the frame\'s end side when the frame stops short of the window\'s', () => {
    assert.equal(toastColumn({ top: 60, end: 12 }, { ...frame, right: 900 }, view, false).end, 380 + 12);
  });

  it('count the end from the left in a right-to-left page', () => {
    assert.equal(toastColumn({ top: 60, end: 12 }, { ...frame, left: 240 }, view, true).end, 240 + 12);
  });

  it('narrow with a narrow frame, down to 160px', () => {
    assert.equal(toastColumn({ top: 60, end: 12 }, { ...frame, right: 300 }, view, false).width, 300 - 12 - 16);
    assert.equal(toastColumn({ top: 60, end: 12 }, { ...frame, right: 120 }, view, false).width, 160);
  });

  it('keep the least room above the foot, moving up from a place lower than that leaves', () => {
    const low = toastColumn({ top: 740, end: 12 }, frame, view, false);
    assert.equal(low.top, 800 - 16 - 48);
    assert.equal(low.room, 48);
    // Not above the frame's top, however short it is.
    assert.equal(toastColumn({ top: 10, end: 12 }, { ...frame, bottom: 80 }, view, false).top, 48);
  });

  it('keep within the window when the frame reaches past its foot', () => {
    assert.equal(toastColumn({ top: 60, end: 12 }, { ...frame, bottom: 1200 }, view, false).room, 800 - 16 - 108);
  });
});
