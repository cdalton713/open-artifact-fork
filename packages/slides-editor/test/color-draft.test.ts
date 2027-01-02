import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hexGoesOn, leaveColor, readHex, readPercent, typeColor, wentBackMessage, type ColorDraft } from '../src/lib/color-draft.ts';
import type { Rgba } from '@openartifactsai/slides-core';

const VALUE = 'rgba(51, 102, 153, 0.5)';
const AT: Rgba = { r: 51, g: 102, b: 153, a: 0.5 };

/** Types each text in turn, as the field sees it. */
function typing(field: ColorDraft['field'], texts: readonly string[], value: string | null = VALUE, at: Rgba = AT): ColorDraft {
  let draft: ColorDraft | null = null;
  for (const text of texts) draft = typeColor(draft, field, text, value, at.a);
  assert.ok(draft);
  return draft;
}

describe('the hex field of the color picker', () => {
  it('reads 3, 4, 6 and 8 digits, with or without the #, and keeps the opacity', () => {
    assert.deepEqual(readHex('f00', 0.5), { r: 255, g: 0, b: 0, a: 0.5 });
    assert.deepEqual(readHex(' #112233 ', 1), { r: 17, g: 34, b: 51, a: 1 });
    assert.deepEqual(readHex('f008', 1), { r: 255, g: 0, b: 0, a: 136 / 255 });
    assert.deepEqual(readHex('#11223300', 1), { r: 17, g: 34, b: 51, a: 0 });
    for (const text of ['', '#', '12', '12345', '1234567', 'zzz', 'red', 'rgb(1, 2, 3)', '##123']) assert.equal(readHex(text, 1), null, text);
  });

  it('marks text no hex code goes on from', () => {
    for (const text of ['', '#', '1', '#12345', 'ABCDEF', '12345678']) assert.equal(hexGoesOn(text), true, text);
    for (const text of ['z', '#12g', '123456789', '1 2']) assert.equal(hexGoesOn(text), false, text);
  });

  it('shows a color once 6 or 8 digits are typed, not before', () => {
    assert.equal(typing('hex', ['1', '11', '112', '1122', '11223']).typed, null);
    assert.deepEqual(typing('hex', ['11223', '112233']).typed, { r: 17, g: 34, b: 51, a: 0.5 });
    assert.deepEqual(typing('hex', ['112233ff']).typed, { r: 17, g: 34, b: 51, a: 1 });
  });

  it('sets a short code when the field is left', () => {
    assert.deepEqual(leaveColor(typing('hex', ['f00']), AT, VALUE), { color: { r: 255, g: 0, b: 0, a: 0.5 }, backTo: null });
  });

  it('goes back to what it showed when the text is no color', () => {
    assert.deepEqual(leaveColor(typing('hex', ['zzz']), AT, VALUE), { color: null, backTo: '#336699' });
    assert.deepEqual(leaveColor(typing('hex', ['']), AT, VALUE), { color: null, backTo: '#336699' });
    assert.deepEqual(leaveColor(typing('hex', ['zzz'], null), AT, null), { color: null, backTo: '' });
    assert.deepEqual(leaveColor(typing('hex', [''], null), AT, null), { color: null, backTo: null });
  });

  it('keeps the last whole color typed when the text after it is no color', () => {
    assert.deepEqual(leaveColor(typing('hex', ['112233', '1122z', '1122zz']), AT, VALUE), { color: { r: 17, g: 34, b: 51, a: 0.5 }, backTo: '#112233' });
  });

  it('sets nothing for the color already set, and the shown color where none was', () => {
    assert.deepEqual(leaveColor(typing('hex', ['336699']), AT, VALUE), { color: null, backTo: null });
    assert.deepEqual(leaveColor(typing('hex', ['336699'], null), AT, null), { color: AT, backTo: null });
  });

  it('drops the draft when the color was changed elsewhere meanwhile', () => {
    assert.equal(leaveColor(typing('hex', ['f00']), { r: 0, g: 0, b: 0, a: 1 }, '#000000').color, null);
    const over = typeColor(typing('hex', ['112233']), 'hex', '11223', '#000000', 1);
    assert.deepEqual([over.start, over.typed], ['#000000', null]);
  });
});

describe('the opacity field of the color picker', () => {
  it('reads a number with or without %, held to 0-100', () => {
    assert.deepEqual(['50', '50%', '12.5 %', '.5', '250', '7.'].map(readPercent), [50, 50, 12.5, 0.5, 100, 7]);
    for (const text of ['', '50abc', '-5', '1,5', '%', '50%%', '.', '1.2.3', '1e2']) assert.equal(readPercent(text), null, text);
  });

  it('sets the opacity, or goes back to it', () => {
    assert.deepEqual(leaveColor(typing('opacity', ['250']), AT, VALUE), { color: { ...AT, a: 1 }, backTo: null });
    assert.deepEqual(leaveColor(typing('opacity', ['50abc']), AT, VALUE), { color: null, backTo: '50' });
    assert.deepEqual(leaveColor(typing('opacity', ['50%']), AT, VALUE), { color: null, backTo: null });
  });

  it('shows nothing while it is typed', () => {
    assert.equal(typing('opacity', ['100000']).typed, null);
  });
});

it('says what a field went back to', () => {
  assert.equal(wentBackMessage('#336699'), 'Not a color, so it went back to #336699.');
  assert.equal(wentBackMessage(''), 'Not a color, so the field stayed empty.');
});
