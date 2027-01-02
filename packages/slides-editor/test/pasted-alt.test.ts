import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pastedFileAlt, statedAlt } from '../src/lib/pasted-alt.ts';

test('a stated description is kept, a file name is not', () => {
  assert.equal(statedAlt('Red barn'), 'Red barn');
  assert.equal(statedAlt('Screenshot 2026-01-02 at 3.04.05 PM.png'), '');
});

test('a lone picture keeps the words it was copied with', () => {
  assert.equal(pastedFileAlt('<meta charset="utf-8"><img src="x.png" alt="Red barn">', ''), 'Red barn');
  assert.equal(pastedFileAlt('<p>x</p><img src="x.png" alt="a">', ''), '');
  assert.equal(pastedFileAlt('<img data-open-artifacts-clipboard="e30=" src="x.png" alt="Pasted IMG_1.png">', ''), '');
});

test('without them, the words copied with it describe it', () => {
  const bare = '<img src="x.png">';
  assert.equal(pastedFileAlt(bare, 'Sales\nQ3'), 'Sales, Q3');
  assert.equal(pastedFileAlt(bare, 'https://example.com/barn.png'), '');
  assert.ok(pastedFileAlt(bare, 'barn '.repeat(200)).length <= 250);
  assert.equal(pastedFileAlt('', 'Sales'), '');
});
