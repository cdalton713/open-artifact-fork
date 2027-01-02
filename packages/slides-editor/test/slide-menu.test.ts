import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { slideMenuRefusals, slideMoves, slidePasteRow } from '../src/lib/slide-menu.ts';

describe('why the rows of the slide menu are unavailable', () => {
  it('has nothing against a slide that can be read, among others', () => {
    assert.deepEqual(slideMenuRefusals({ count: 1, total: 2, held: false }), { remove: null, change: null, copy: null });
  });

  it('keeps the last slide, and all of them at once', () => {
    const last = 'A presentation needs at least one slide';
    assert.deepEqual(slideMenuRefusals({ count: 1, total: 1, held: false }), { remove: last, change: null, copy: null });
    assert.equal(slideMenuRefusals({ count: 3, total: 3, held: false }).remove, last);
    assert.equal(slideMenuRefusals({ count: 1, total: 1, held: true }).remove, last);
  });

  it('says that a slide with broken content cannot be edited, or copied', () => {
    const edit = 'Can\u2019t be edited until its saved content is fixed';
    assert.deepEqual(slideMenuRefusals({ count: 1, total: 4, held: true }), { remove: edit, change: edit, copy: 'Can\u2019t be copied until its saved content is fixed' });
    const one = 'One of these can\u2019t be edited until its saved content is fixed';
    assert.deepEqual(slideMenuRefusals({ count: 2, total: 4, held: true }), { remove: one, change: one, copy: 'One of these can\u2019t be copied until its saved content is fixed' });
  });
});

describe('the Paste row of the slide menu', () => {
  it('counts the copied slides', () => {
    assert.deepEqual(slidePasteRow(1), { label: 'Paste slide after', refusal: null });
    assert.deepEqual(slidePasteRow(3), { label: 'Paste 3 slides after', refusal: null });
  });

  it('says why nothing can be pasted', () => {
    assert.deepEqual(slidePasteRow(0), { label: 'Paste slide after', refusal: 'This menu can only paste right after you copy or cut here.' });
  });
});

describe('the moves of the slide menu', () => {
  it('leaves out the ones that go nowhere', () => {
    assert.deepEqual(slideMoves(0, 3), { back: false, on: true });
    assert.deepEqual(slideMoves(1, 3), { back: true, on: true });
    assert.deepEqual(slideMoves(2, 3), { back: true, on: false });
    assert.deepEqual(slideMoves(0, 1), { back: false, on: false });
    assert.deepEqual(slideMoves(-1, 3), { back: false, on: false });
  });
});
