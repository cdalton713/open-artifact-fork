/** The site library's folder filter (this fork, FORK.md): its choices, the folder shown, and the list it leaves. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { LibraryFolder } from '@open-artifact/protocol';
import { folderChoices, folderOf, inFolder, shownFolder, UNFILED } from '../src/home/folders.ts';

const folders: LibraryFolder[] = [
  { id: 'fld_w', name: 'Work', createdAt: '2026-01-01T00:00:00.000Z' },
  { id: 'fld_a', name: 'Archive', createdAt: '2026-01-02T00:00:00.000Z' },
  { id: 'fld_e', name: 'Empty', createdAt: '2026-01-03T00:00:00.000Z' },
];
const list = [
  { id: 'a', folder: { id: 'fld_w', name: 'Work' } },
  { id: 'b', folder: { id: 'fld_w', name: 'Work' } },
  { id: 'c', folder: { id: 'fld_a', name: 'Archive' } },
  { id: 'd', folder: null },
  { id: 'e' },
  // Its folder was deleted since the list was read: it counts as in none.
  { id: 'f', folder: { id: 'fld_gone', name: 'Gone' } },
];

describe('folder filter', () => {
  it('lists every folder by name with its count (empty ones too), then the unfiled', () => {
    assert.deepEqual(folderChoices(list, folders, 'en'), [
      { folder: 'fld_a', label: 'Archive', count: 1 },
      { folder: 'fld_e', label: 'Empty', count: 0 },
      { folder: 'fld_w', label: 'Work', count: 2 },
      { folder: UNFILED, label: '', count: 3 },
    ]);
  });

  it('leaves out "Unfiled" when every artifact is in a folder', () => {
    assert.deepEqual(
      folderChoices([list[0]!], folders, 'en').map((c) => c.folder),
      ['fld_a', 'fld_e', 'fld_w'],
    );
  });

  it('shows the folder picked while it is a choice, else all', () => {
    const choices = folderChoices(list, folders, 'en');
    assert.equal(shownFolder(choices, 'fld_w'), 'fld_w');
    assert.equal(shownFolder(choices, UNFILED), UNFILED);
    assert.equal(shownFolder(choices, 'fld_deleted'), null);
    assert.equal(shownFolder(choices, null), null);
    assert.equal(shownFolder(folderChoices([list[0]!], folders), UNFILED), null, 'no unfiled artifacts: all');
  });

  it('keeps the artifacts of one folder, the unfiled, or all', () => {
    assert.deepEqual(inFolder(list, folders, 'fld_w').map((a) => a.id), ['a', 'b']);
    assert.deepEqual(inFolder(list, folders, UNFILED).map((a) => a.id), ['d', 'e', 'f']);
    assert.deepEqual(inFolder(list, folders, null).map((a) => a.id), ['a', 'b', 'c', 'd', 'e', 'f']);
    assert.equal(folderOf({}), UNFILED);
    assert.equal(folderOf(list[5]!), 'fld_gone');
    assert.equal(folderOf(list[5]!, new Set(['fld_w'])), UNFILED);
  });
});
