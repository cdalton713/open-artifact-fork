/** The typing bar and the menu Android floats over selected words. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { floatsSelectionMenu, shiftPastSelectionMenu, type ScreenSpan } from '../src/lib/selection-menu-room.ts';

const at = (top: number, bottom: number): ScreenSpan => ({ top, bottom });
const shift = (bar: ScreenSpan, words: ScreenSpan, now = 0) => shiftPastSelectionMenu(bar, words, at(52, 800), now);

describe('room for the selection menu', () => {
  it('moves the bar above the menu, or under the words where that does not fit', () => {
    assert.equal(shift(at(300, 348), at(356, 380)), -56);
    assert.equal(shift(at(60, 108), at(116, 140)), 108);
    assert.equal(shift(at(108, 156), at(164, 188)), -56, 'touching the top of the room');
    assert.equal(shift(at(107, 155), at(163, 187)), 108, 'one pixel past it');
  });

  it('rounds away from the words', () => {
    assert.equal(shift(at(300.4, 348.4), at(356.2, 380.2)), -57);
    assert.equal(shift(at(60.4, 108.4), at(116.2, 140.2)), 108);
  });

  it('leaves a bar that is clear, under the words, or without a place', () => {
    assert.equal(shift(at(200, 248), at(320, 344)), 0);
    assert.equal(shift(at(208, 256), at(320, 344)), 0, 'touching the menu');
    assert.equal(shift(at(209, 257), at(320, 344)), -1);
    assert.equal(shift(at(400, 448), at(356, 380)), 0);
    assert.equal(shift(at(356, 404), at(356, 380)), 0, 'level with the words');
    assert.equal(shift(at(60, 108), at(116, 760)), 0);
    assert.equal(shift(at(300, 300), at(356, 380)), 0, 'not measured yet');
  });

  it('keeps its place while the selection grows, until it no longer clears the menu', () => {
    assert.equal(shift(at(300, 348), at(356, 404), -56), -56);
    assert.equal(shift(at(300, 348), at(372, 404), -56), -56);
    assert.equal(shift(at(300, 348), at(340, 404), -56), -72);
    assert.equal(shift(at(60, 108), at(116, 140), 108), 108);
    assert.equal(shift(at(60, 108), at(116, 160), 108), 128);
    assert.equal(shift(at(300, 348), at(356, 380), 108), 108, 'already under them');
    assert.equal(shift(at(60, 108), at(400, 424), 40), 0, 'moved down, and above the words now');
  });

  it('is needed on Android, also when it asks for the desktop site', () => {
    assert.equal(floatsSelectionMenu({ userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9)', platform: 'Linux armv8l' }), true);
    assert.equal(floatsSelectionMenu({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)', platform: 'Linux armv81' }), true);
    assert.equal(floatsSelectionMenu({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', platform: 'iPhone' }), false);
    assert.equal(floatsSelectionMenu({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)', platform: 'Linux x86_64' }), false);
  });
});
