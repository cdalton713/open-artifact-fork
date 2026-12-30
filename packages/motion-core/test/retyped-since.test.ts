import assert from 'node:assert/strict';
import { test } from 'node:test';
import { descriptionForPaste, lineAsRetyped, retypedSince, shownOriginal, wordsAsRetyped } from '../src/retype/since.ts';

test('a line read under older retyped lines is shown as the film shows it now', () => {
  const before = [{ was: 'Hello world', v: 'Hi world' }];
  const after = [
    { was: 'Hello world', v: 'Hey there' },
    { was: 'Fish &amp; chips', v: 'Fish and chips' },
  ];
  const changes = retypedSince(before, after);
  assert.equal(lineAsRetyped('Hi world', changes), 'Hey there');
  assert.equal(lineAsRetyped('Fish & chips', changes), 'Fish and chips');
  assert.equal(lineAsRetyped('Other', changes), 'Other');
  assert.equal(retypedSince(after, after).size, 0);
});

test('the words of the code are read through escapes and entities', () => {
  assert.equal(shownOriginal('Caf\\u00e9  menu'), 'Café menu');
  assert.equal(shownOriginal('A &lt; B'), 'A < B');
});

test('a description shows retyped words where they stand whole, the longest first', () => {
  const changes = retypedSince(null, [
    { was: 'Launch', v: 'Liftoff' },
    { was: 'Launch day', v: 'Big day' },
  ]);
  assert.equal(wordsAsRetyped('The Launch day title, then Launch again, not Launched.', changes), 'The Big day title, then Liftoff again, not Launched.');
  assert.equal(wordsAsRetyped('nothing here', changes), 'nothing here');
});

test('edited descriptions keep numbers, times, combining marks and letter pairs intact', () => {
  const edits = new Map([['4', 'four'], ['3', 'three'], ['abc', 'def'], ['abc 3', 'story']]);
  assert.equal(wordsAsRetyped('4 4.3 3,400 4:30 abc abcd 3 abc 3', edits), 'four 4.3 3,400 4:30 def abcd three story');
  assert.equal(wordsAsRetyped('\u{20bb7}abc \u0663,4 abc\u0300', edits), '\u{20bb7}abc \u0663,4 abc\u0300');
  assert.equal(descriptionForPaste('4', new Map([['2', '4'], ['4', '5']])), '2');
  assert.equal(descriptionForPaste('4', new Map([['4', '5']])), '4');
});
