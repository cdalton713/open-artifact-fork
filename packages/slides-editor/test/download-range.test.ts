import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { rangeWords, settledRange, takesFocus, typedRange } from '../src/lib/download-range.ts';

const all = () => true;

describe('a range put right on leaving its fields', () => {
  it('closes on the field changed last when it is the wrong way round', () => {
    assert.deepEqual(settledRange({ from: '2', to: '1' }, 'to', 5), { from: '1', to: '1' });
    assert.deepEqual(settledRange({ from: '4', to: '2' }, 'from', 5), { from: '4', to: '4' });
  });

  it('takes the nearest slide for a number past either end', () => {
    assert.deepEqual(settledRange({ from: '1', to: '99' }, 'to', 5), { from: '1', to: '5' });
    assert.deepEqual(settledRange({ from: '0', to: '-3' }, 'to', 5), { from: '1', to: '1' });
  });

  it('leaves alone a range that is right and words that are no whole number', () => {
    assert.deepEqual(settledRange({ from: '2', to: '3' }, 'to', 5), { from: '2', to: '3' });
    for (const typed of ['abc', '', '1.5']) assert.deepEqual(settledRange({ from: typed, to: '9' }, 'from', 5), { from: typed, to: '5' });
  });

  it('says what the range became', () => {
    assert.equal(rangeWords({ from: 1, to: 1 }), 'Range set to slide 1.');
    assert.equal(rangeWords({ from: 1, to: 5 }), 'Range set to slides 1 to 5.');
  });
});

describe('the range of a download', () => {
  it('is read from both fields', () => {
    assert.deepEqual(typedRange(' 2', '3 ', 5, all), { range: { from: 2, to: 3 }, problem: null, wrong: { from: false, to: false } });
  });

  it('says which field is not the number of a slide', () => {
    for (const typed of ['0', '6', '', 'abc', '1.5', '-1']) {
      assert.deepEqual(typedRange(typed, '3', 5, all), { problem: 'misread', wrong: { from: true, to: false } }, typed);
      assert.deepEqual(typedRange('1', typed, 5, all), { problem: 'misread', wrong: { from: false, to: true } }, typed);
    }
    assert.deepEqual(typedRange('0', '6', 5, all).wrong, { from: true, to: true });
    assert.deepEqual(typedRange('4', '2', 5, all), { problem: 'misread', wrong: { from: false, to: true } });
  });

  it('is wrong at both ends when every slide in it is skipped', () => {
    const downloads = (slide: number) => slide > 2;
    assert.deepEqual(typedRange('1', '2', 5, downloads), { range: { from: 1, to: 2 }, problem: 'skipped', wrong: { from: true, to: true } });
    assert.equal(typedRange('1', '3', 5, downloads).problem, null);
  });
});

it('sends the focus to a wrong field only when nothing else has it and no keyboard comes up', () => {
  assert.equal(takesFocus({ here: true, touch: false, on: 'nothing' }), true);
  assert.equal(takesFocus({ here: true, touch: false, on: 'download' }), true);
  assert.equal(takesFocus({ here: true, touch: false, on: 'other' }), false);
  assert.equal(takesFocus({ here: true, touch: true, on: 'download' }), false);
  assert.equal(takesFocus({ here: false, touch: false, on: 'nothing' }), false);
});
