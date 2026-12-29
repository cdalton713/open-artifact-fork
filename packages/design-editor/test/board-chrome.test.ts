import { it } from 'node:test';
import assert from 'node:assert/strict';
import { emptyCanvas } from '@openartifactsai/design-core';
import { firstCover, topRows, captionPlacement, titleShows, titleSpace } from '../src/lib/board-chrome.ts';

it('chooses an automatic cover by distance, skips pieces, and uses whole available rows', () => {
  const doc = emptyCanvas();
  const size = { w: 320, h: 640 };
  doc.boards = {
    loose: { ...size, x: 0, y: 0, frameless: true },
    middle: { ...size, x: 600, y: 100 },
    left: { ...size, x: 100, y: 400 },
    top: { ...size, x: 500, y: 0 },
  };
  assert.equal(firstCover(doc, Object.keys(doc.boards)), 'top');
  assert.equal(firstCover(doc, ['loose']), undefined);
  assert.equal(topRows(size, 57599), undefined);
  assert.equal(topRows(size, 57600), 180);
  assert.equal(topRows(size, 57690), 180);
  assert.equal(topRows(size, 204800), undefined);
});

it('moves a cramped mobile label inside an empty card, keeping a current picture clear', () => {
  const above = { x: 0, y: 0, w: 360, h: 480 };
  const bottom = { ...above, y: 500 };
  const room = titleSpace(bottom, [above, bottom]);
  assert.equal(room, 20);
  const input = { room, pixels: 48, compact: true, card: true, active: false, image: 'absent' as const, finding: false };
  assert.equal(captionPlacement(input), 'inside');
  assert.equal(captionPlacement({ ...input, pixels: 47 }), 'backed');
  assert.equal(captionPlacement({ ...input, image: 'stale' }), 'inside');
  assert.equal(captionPlacement({ ...input, image: 'current' }), 'hidden');
  assert.equal(captionPlacement({ ...input, image: 'current', active: true }), 'backed');
  assert.equal(captionPlacement({ ...input, room: 28 }), 'above');
});

it('leaves the title out of Prototype view, except to rename the screen', () => {
  assert.equal(titleShows('a', false, null), true);
  assert.equal(titleShows('a', true, null), false);
  assert.equal(titleShows('a', true, 'a'), true);
  assert.equal(titleShows('a', true, 'b'), false);
});
