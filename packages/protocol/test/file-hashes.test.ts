import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FILE_TIME_SETTLED_MS, keptHashHolds } from '../src/file-hashes.ts';

test('a kept hash holds while size and time are the same, and only if its bytes were read once that time was settled', () => {
  const mtimeMs = 1_766_000_000_000;
  const settled = { size: 3, mtimeMs, readAt: mtimeMs + FILE_TIME_SETTLED_MS };
  assert.equal(keptHashHolds(settled, 3, mtimeMs), true);
  assert.equal(keptHashHolds(settled, 4, mtimeMs), false, 'another size');
  assert.equal(keptHashHolds(settled, 3, mtimeMs + 1), false, 'another time');
  assert.equal(keptHashHolds(undefined, 3, mtimeMs), false, 'nothing kept');
  // Read within a tick of the write: a second write of the same size in that tick would leave the same size and time.
  assert.equal(keptHashHolds({ ...settled, readAt: mtimeMs + 15 }, 3, mtimeMs), false);
  assert.equal(keptHashHolds({ ...settled, readAt: mtimeMs + FILE_TIME_SETTLED_MS - 1 }, 3, mtimeMs), false);
  // A time ahead of the clock (a file system that rounds up, another computer's clock) is never settled.
  assert.equal(keptHashHolds({ ...settled, readAt: mtimeMs - 60_000 }, 3, mtimeMs), false);
  // Longer than FAT's two-second tick.
  assert.ok(FILE_TIME_SETTLED_MS > 2000);
});
