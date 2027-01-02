import assert from 'node:assert/strict';
import { it } from 'node:test';
import { dropCopies } from '../src/lib/word-drag.ts';

const drop = (keys: { altKey?: boolean; ctrlKey?: boolean }, effectAllowed: DataTransfer['effectAllowed'] = 'all') =>
  ({ altKey: false, ctrlKey: false, ...keys, dataTransfer: { effectAllowed } as DataTransfer });

it('leaves dragged words where they were too with Option on a Mac and Ctrl elsewhere', () => {
  assert.equal(dropCopies(drop({}), true), false);
  assert.equal(dropCopies(drop({ altKey: true }), true), true);
  assert.equal(dropCopies(drop({}, 'copy'), true), true);
  assert.equal(dropCopies(drop({ ctrlKey: true }), true), false);
  assert.equal(dropCopies(drop({ ctrlKey: true }), false), true);
  assert.equal(dropCopies(drop({ altKey: true }), false), false);
});
