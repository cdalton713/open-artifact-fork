import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filmPages, readFilmVersions, type JsonObject } from '@openartifactsai/motion-core';
import { namedPages, nextPageName, titleForView } from '../src/versions/page-names.ts';

const editions = readFilmVersions(new Map<string, JsonObject>([
  ['film/versions', { v: 1 }],
  ['versions/crane', { v: 1, n: 1, name: 'Takeoff', page: { id: 'sky', name: 'Page 3', n: 1 } }],
]));

test('a generated page name stays stable in the file even when the first page has no label', () => {
  const pages = filmPages(editions);
  assert.equal(namedPages(pages)[0]!.storedName, 'Page 1');
  assert.equal(nextPageName(pages), 'Page 4');
  assert.equal(nextPageName(pages.slice(0, 1)), 'Page 2');
});

test('the selected variant, page and shape accompany the title on export', () => {
  assert.equal(titleForView('Lift', editions, { version: null, ratio: null }), 'Lift');
  assert.equal(titleForView('Lift', editions, { version: 'crane', ratio: '9:16' }), 'Lift - Page 3 Takeoff 9x16');
  const long = titleForView('\u{1f30a}'.repeat(140), editions, { version: 'crane', ratio: null });
  assert.equal([...long].length, 120);
  assert.ok(long.endsWith(' - Page 3 Takeoff'));
});
