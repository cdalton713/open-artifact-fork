import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sortDrop } from '../src/clips/drop-files.ts';

test('only an expansion asks to read a folder once per volume and full path', () => {
  let reads = 0;
  function folder(volume: string, fullPath: string) {
    return {
      file: null,
      entry: {
        isDirectory: true, filesystem: { name: volume }, fullPath,
        createReader() { reads++; },
      } as unknown as FileSystemDirectoryEntry,
    };
  }
  const input = [folder('local', '/a/docs'), folder('local', '/b/docs'), folder('local', '/a/docs'), folder('stick', '/a/docs')];
  const { folders } = sortDrop(input, 'expand');
  for (const folder of folders) if (folder.action === 'expand') folder.entry.createReader();
  assert.equal(reads, 3);
  assert.deepEqual(folders.map((item) => item.action), ['expand', 'expand', 'read-error', 'expand']);
  for (const action of ['keep', 'reject'] as const) {
    assert.ok(sortDrop(input, action).folders.every((item) => item.action === action));
  }
  const file = new File(['pixels'], 'sky.png');
  assert.deepEqual(sortDrop([...input, { file, entry: null }], 'reject').files, [file]);
});
