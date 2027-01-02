import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { filesInFolders, inPathOrder } from '../src/images/dropped-folder.ts';

const found = (...paths: string[]) => paths.map(path => ({ path, file: new File([], path.split('/').at(-1)!) }));
const order = (...paths: string[]) => inPathOrder(found(...paths)).map(({ path }) => path);

const file = (path: string) => ({
  isFile: true,
  isDirectory: false,
  fullPath: path,
  file: (done: (file: File) => void) => done(new File([], path.split('/').at(-1)!)),
});
/** A folder whose reader hands out its entries two at a time. */
const folder = (path: string, ...entries: unknown[]) => ({
  isFile: false,
  isDirectory: true,
  fullPath: path,
  createReader: () => {
    let read = 0;
    return { readEntries: (done: (entries: unknown[]) => void) => done(entries.slice(read, (read += 2))) };
  },
});
const drop = (...entries: unknown[]) => ({ items: entries.map(entry => ({ kind: 'file', webkitGetAsEntry: () => entry })) }) as never;

describe('a folder dropped on the page', () => {
  it('orders its files by the numbers in their paths', () => {
    assert.deepEqual(order('/a/p10.png', '/a/P1.png', '/a/p2.png'), ['/a/P1.png', '/a/p2.png', '/a/p10.png']);
    assert.deepEqual(order('/a/10/1.png', '/a/9/2.png', '/a/9/1.png'), ['/a/9/1.png', '/a/9/2.png', '/a/10/1.png']);
  });

  it('leaves out what the system keeps beside them', () => {
    assert.deepEqual(order('/a/._x.png', '/a/x.png', '/a/.DS_Store', '/a/b/Thumbs.db', '/a/._b/y.png'), ['/a/._b/y.png', '/a/x.png']);
  });

  it('reads folders in folders to their ends, and keeps the order things were dropped in', async () => {
    const files = await filesInFolders(drop(file('/z.png'), folder('/a', file('/a/p10.png'), file('/a/p2.png'), folder('/a/c', file('/a/c/1.png')), file('/a/._p2.png'), file('/a/p1.png')), file('/b.png')));
    assert.deepEqual(files?.map(({ name }) => name), ['z.png', '1.png', 'p1.png', 'p2.png', 'p10.png', 'b.png']);
  });

  it('has nothing to do with files that are in none', () => {
    assert.equal(filesInFolders(drop(file('/z.png'))), null);
    assert.equal(filesInFolders(null), null);
  });
});
