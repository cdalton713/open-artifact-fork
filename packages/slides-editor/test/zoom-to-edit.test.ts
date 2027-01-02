/** Tests of the stage's zoom while text is typed on a touch screen. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { aboveKeyboard, followsCaret, isLowPage, steadyScale, zoomForEditing, type TypingView } from '../src/lib/zoom-to-edit.ts';

/** A 375 px wide phone with the slide fitted. */
const phone: TypingView = { w: 375, h: 600, scale: 0.17, max: 16, oneLine: true, toolbarBelow: false };

describe('zoomForEditing', () => {
  it('brings one line of a wide text to the width of the screen, however tall the box is', () => {
    assert.deepEqual(zoomForEditing({ w: 1100, h: 5000, fontSize: 40 }, phone), { scale: 343 / 1100, top: 76 });
  });

  it('fits the whole box where the box is what counts, down to readable type', () => {
    const whole = { ...phone, oneLine: false };
    assert.equal(zoomForEditing({ w: 600, h: 1032, fontSize: 40 }, whole).scale, 516 / 1032);
    assert.equal(zoomForEditing({ w: 600, h: 5000, fontSize: 40 }, whole).scale, 14 / 40);
  });

  it('never magnifies past actual size or the largest zoom', () => {
    assert.equal(zoomForEditing({ w: 100, h: 40, fontSize: 24 }, phone).scale, 1);
    assert.equal(zoomForEditing({ w: 100, h: 40, fontSize: 24 }, { ...phone, max: 0.5 }).scale, 0.5);
  });

  it('stays where it is for less than a fifth more', () => {
    assert.equal(zoomForEditing({ w: 1100, h: 60, fontSize: 40 }, { ...phone, scale: 0.27 }).scale, 0.27);
    assert.equal(zoomForEditing({ w: 1100, h: 60, fontSize: 40 }, { ...phone, scale: 0.25 }).scale, 343 / 1100);
    assert.equal(zoomForEditing({ w: 0, h: 0, fontSize: null }, phone).scale, phone.scale);
  });

  it('keeps room for the toolbar only where the view has it', () => {
    assert.equal(zoomForEditing({ w: 600, h: 60, fontSize: 40 }, { ...phone, h: 152 }).top, 76);
    assert.equal(zoomForEditing({ w: 600, h: 60, fontSize: 40 }, { ...phone, h: 151 }).top, 8);
  });

  it('puts the text at the top when the toolbar goes under it', () => {
    const below = { ...phone, oneLine: false, toolbarBelow: true };
    assert.deepEqual(zoomForEditing({ w: 400, h: 1016, fontSize: 40 }, below), { scale: 508 / 1016, top: 8 });
  });
});

describe('typing on', () => {
  it('keeps the scale while the next one is hardly different', () => {
    assert.equal(steadyScale(1.5, 1.507), 1.5);
    assert.equal(steadyScale(1.5, 1.6), 1.6);
  });

  it('goes after the caret, not after picked words', () => {
    assert.equal(followsCaret({ cell: false, collapsed: true }), true);
    assert.equal(followsCaret({ cell: false, collapsed: false }), false);
    assert.equal(followsCaret({ cell: true, collapsed: false }), true);
  });
});

describe('the room a keyboard leaves', () => {
  it('counts a page as low until it has grown well past its lowest', () => {
    assert.equal(isLowPage(519, null), true);
    assert.equal(isLowPage(520, null), false);
    assert.equal(isLowPage(559, 500), true);
    assert.equal(isLowPage(560, 500), false);
  });

  it('expects a keyboard of 380 px, or of three fifths of a low window', () => {
    assert.equal(aboveKeyboard(812), 432);
    assert.equal(aboveKeyboard(375), 150);
  });
});
