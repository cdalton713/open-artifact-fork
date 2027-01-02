import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ReadingScan, type ReadingSample } from '../src/runtime/look/reading.ts';

const line = (text: string, main = true): ReadingSample => ({ text, main, owner: { isConnected: true } });
const phrase = 'The first three frames explain every detail on screen';

test('reading checks include the time spent on concurrent lines and ignore the last scene', () => {
  const scan = new ReadingScan();
  const copy = [line('Pick a theme'), line('Bring in a few friends')];
  for (let i = 0; i < 5; i++) scan.add('start', copy);
  assert.equal(scan.message(), null);
  for (let i = 0; i < 2; i++) scan.add('last', [line(phrase)]);
  assert.equal(scan.message(), 'too fast to read: scene start lacks 2.4 s (words leave 1.0 s in).');
});

test('numbers changing and a typing caret use one slot while the line stays on screen', () => {
  const scan = new ReadingScan();
  const mark = line('');
  for (let i = 1; i <= 8; i++) scan.add('count', [{ ...mark, text: 'Value is now ' + i + (i % 2 ? '|' : ' ') }]);
  scan.add('next', []);
  assert.equal(scan.message(), null);
});

test('failed scenes, carried text and brief flashes cannot produce a reading warning', () => {
  const scan = new ReadingScan();
  const held = line(phrase);
  scan.add('blink', [line(phrase)]);
  scan.add('miss', null);
  scan.add('miss', [line(phrase)]);
  scan.add('miss', [line(phrase)]);
  scan.add('seen', [held]);
  scan.add('seen', [held]);
  scan.add('end', [held]);
  assert.equal(scan.message(), null);
});

test('a growing line gets enough time for the last words to appear', () => {
  const scan = new ReadingScan();
  const text = line('The first');
  for (let i = 0; i < 10; i++) scan.add('type', [text]);
  scan.add('type', [{ ...text, text: phrase }]);
  scan.add('end', []);
  assert.equal(scan.message(), 'too fast to read: scene type lacks 2.9 s (words leave 2.2 s in).');
});
