import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  HOME_CAPTION, captionValue, mergeLaid, movedCaption, parseLaidRecord, placeCaptions,
  placedCaption, readCaptionPlace, resizeCaption, serializeLaidRecord,
} from '../src/index.ts';

test('Position is required, but a bad font scale or width is discarded independently', () => {
  const base = { x: 0.5, y: 0.8 };
  for (const input of [null, [], {}, { x: 0 }, { ...base, y: -0.01 }, { ...base, x: NaN }, { ...base, y: 1.1 }]) {
    assert.equal(readCaptionPlace(input), undefined);
  }
  for (const [size, wide] of [[0.5, 0.15], [0.7, 0.8], [3, 1]]) {
    const at = { ...base, size, wide };
    assert.deepEqual(readCaptionPlace(at), at);
  }
  assert.deepEqual(readCaptionPlace({ ...base, size: 0.25, wide: 0.1 }), base);
  assert.deepEqual(readCaptionPlace({ ...base, size: 3.01, wide: 1 }), { ...base, wide: 1 });
  assert.deepEqual(readCaptionPlace({ ...base, size: 1.1, wide: Infinity }), { ...base, size: 1.1 });
  assert.equal(captionValue('size', 4), 3);
  assert.equal(captionValue('wide', 0.104), 0.15);
  assert.equal(captionValue('wide', 0.56789), 0.568);
  assert.deepEqual(resizeCaption({ ...base, wide: 0.25 }, 4), { ...base, size: 3, wide: 0.75 });
  assert.deepEqual(resizeCaption({ ...base, size: 2, wide: 0.2 }, 1), { ...base, wide: 0.15 });
});

test('Caption placement survives with no rows and merges independently of visibility and unrelated edits', () => {
  const base = parseLaidRecord(null);
  const at = { x: 1, y: 0, size: 1.2, wide: 0.55 };
  const moved = placeCaptions(base, at);
  const hidden = { ...base, captions: { off: true } as const };
  const merged = mergeLaid(base, moved, hidden);
  assert.deepEqual(merged.captionsAt, at);
  assert.deepEqual(merged.captions, hidden.captions);
  assert.deepEqual(parseLaidRecord(serializeLaidRecord(moved)).captionsAt, at);
  assert.deepEqual(parseLaidRecord(serializeLaidRecord({ ...moved, captionsAt: { ...at, wide: 2 } })).captionsAt, { x: 1, y: 0, size: 1.2 });
  const theirs = placeCaptions(hidden, { x: 0, y: 0 });
  assert.deepEqual(mergeLaid(base, moved, theirs).captionsAt, { ...at, x: 0 });
  assert.equal(serializeLaidRecord(placeCaptions(moved, HOME_CAPTION)), null);
});

test('Position runs through the usable picture space and round-trips from its box', () => {
  const frame = { width: 1280, height: 720 };
  const place = { x: 0.1, y: 0.8 };
  const box = placedCaption(place, { w: 322, h: 52 }, frame);
  assert.deepEqual(box, { x: 107, y: 526, w: 322, h: 52 });
  assert.deepEqual(movedCaption(box, frame), place);
  const full = placedCaption({ ...place, wide: 1 }, box, frame);
  assert.equal(full.w, 1252);
  assert.equal(movedCaption(full, frame).x, 0.5);
});

test('A caption move, a resize on another client and undo keep independent coordinates', () => {
  const base = parseLaidRecord(null);
  const move = placeCaptions(base, { ...HOME_CAPTION, x: 0.12 });
  const resize = placeCaptions(base, { ...HOME_CAPTION, y: 0.26, size: 1.8, wide: 0.39 });
  const combined = mergeLaid(base, move, resize);
  assert.deepEqual(combined.captionsAt, { x: 0.12, y: 0.26, size: 1.8, wide: 0.39 });
  assert.deepEqual(mergeLaid(move, base, combined).captionsAt, resize.captionsAt);
  assert.deepEqual(mergeLaid(resize, base, combined).captionsAt, move.captionsAt);
  const reset = mergeLaid(combined, base, combined);
  assert.equal(Object.hasOwn(reset, 'captionsAt'), false);
  const later = placeCaptions(combined, { ...combined.captionsAt!, x: 0.3 });
  assert.deepEqual(mergeLaid(move, base, later).captionsAt, later.captionsAt);
});
