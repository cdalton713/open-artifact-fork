/**
 * The shorter answers of ArtifactData: a count and no documents, and a write's summary.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countDataRead, summarizeDataWrites } from '../src/data-answer.ts';

const docs = [
  { id: 'a', path: 'scenes/a', sha256: 'a'.repeat(64), data: { title: 'Arrival', body: 'x'.repeat(500) } },
  { id: 'b', path: 'scenes/b', sha256: 'b'.repeat(64), data: { title: 'Storm', body: 'y'.repeat(500) } },
];

test('a count answers how many there are and no documents', () => {
  assert.deepEqual(countDataRead({ collection: 'scenes', docs, total: 152, next_cursor: '100' }), { collection: 'scenes', total: 152 });
  assert.deepEqual(countDataRead({ collection: 'scenes', query: true, docs, total: 3 }), { collection: 'scenes', query: true, total: 3 });
  // The whole store's list.
  assert.deepEqual(countDataRead({ root: 'db', documents: ['book/book', 'scenes/a'], total: 2 }), { root: 'db', total: 2 });
  // A server that gives no total: the page's count, and where the next page starts.
  assert.deepEqual(countDataRead({ collection: 'old', docs, next_cursor: '2' }), { collection: 'old', count: 2, next_cursor: '2' });
  // One document has nothing to count.
  const one = { path: 'scenes/a', exists: true, sha256: 'a'.repeat(64), data: {} };
  assert.equal(countDataRead(one), one);
});

test('a write\'s summary says how many were made and of which kind', () => {
  const writes = [
    ...Array.from({ length: 150 }, (_, i) => ({ op: 'set', path: `scenes/s${i}`, sha256: 'c'.repeat(64) })),
    { op: 'update', path: 'book/book', sha256: 'd'.repeat(64) },
    { op: 'delete', path: 'scenes/old', sha256: null },
  ];
  assert.deepEqual(summarizeDataWrites({ writes }), { written: 152, ops: { set: 150, update: 1, delete: 1 } });
  const other = { task: 't1' };
  assert.equal(summarizeDataWrites(other), other);
});
