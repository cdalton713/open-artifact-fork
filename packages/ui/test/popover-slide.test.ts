import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boxAround, slideOff } from '../src/popover-slide.ts';

const popup = { left: 100, right: 400, top: 50, bottom: 250 };
const button = { left: 150, right: 190, top: 0, bottom: 40 };

test('a popover over the object moves beside it, 8px away', () => {
  assert.equal(slideOff(popup, { box: { left: 60, right: 150, top: 60, bottom: 200 } }, button, 1000), 58);
});

test('it stays when it hides half of the object or less', () => {
  assert.equal(slideOff(popup, { box: { left: 0, right: 200, top: 60, bottom: 200 } }, button, 1000), 0);
  assert.equal(slideOff(popup, { box: { left: 0, right: 199, top: 60, bottom: 200 } }, button, 1000), 0);
  assert.equal(slideOff(popup, { box: { left: 2, right: 200, top: 260, bottom: 300 } }, button, 1000), 0);
});

test('it stays when it would leave its button or the window', () => {
  assert.equal(slideOff({ ...popup, right: 300 }, { box: { left: 120, right: 280, top: 60, bottom: 200 } }, button, 1000), 0);
  assert.equal(slideOff(popup, { box: { left: 60, right: 150, top: 60, bottom: 200 } }, button, 465), 0);
  assert.equal(slideOff(popup, { box: { left: 60, right: 150, top: 60, bottom: 200 } }, button, 466), 58);
});

test('picked words count before the object, and take the furthest place when neither side is free', () => {
  const box = { left: 0, right: 900, top: 50, bottom: 400 };
  const wide = { left: 40, right: 440, top: 0, bottom: 40 };
  assert.equal(slideOff(popup, { box, words: { left: 110, right: 180, top: 60, bottom: 80 } }, wide, 1000), 88);
  assert.equal(slideOff(popup, { box, words: { left: 110, right: 390, top: 60, bottom: 80 } }, wide, 1000), 298);
  assert.equal(slideOff(popup, { box, words: { left: 110, right: 420, top: 60, bottom: 80 } }, wide, 1000), 328);
  assert.equal(slideOff(popup, { box, words: { left: 110, right: 520, top: 60, bottom: 80 } }, wide, 1000), 328);
});

test('the box around several boxes', () => {
  assert.equal(boxAround([]), null);
  assert.deepEqual(boxAround([{ left: 5, right: 9, top: 4, bottom: 8 }, { left: 1, right: 6, top: 6, bottom: 12 }]), { left: 1, right: 9, top: 4, bottom: 12 });
});
