import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { droppedBrandFiles, type BrandDrop, type DropEntry, type DropHandle } from '../src/files/drop-files.ts';

/** A dropped folder: names to file text, or to a folder of the same shape. */
interface Tree { [name: string]: string | Tree }

function entryOf(name: string, node: string | Tree): DropEntry {
  if (typeof node === 'string') {
    return { name, isFile: true, isDirectory: false, file: (done: (file: File) => void) => done(new File([node], name)) };
  }
  return {
    name, isFile: false, isDirectory: true,
    createReader() {
      // Two to a batch, so a reader that stops after the first one loses files.
      const children = Object.entries(node).map(([child, value]) => entryOf(child, value));
      return { readEntries: (done) => queueMicrotask(() => done(children.splice(0, 2))) };
    },
  };
}

function handleOf(name: string, node: string | Tree): DropHandle {
  if (typeof node === 'string') return { name, kind: 'file', getFile: async () => new File([node], name) };
  return {
    name, kind: 'directory',
    async *values() {
      for (const [child, value] of Object.entries(node)) yield handleOf(child, value);
    },
  };
}

interface Dropped {
  name: string;
  node: string | Tree;
  /** What the entry answers, when it is a namesake's content. */
  entryNode?: string | Tree;
  handle?: true | 'missing' | 'rejected';
}

/** A drop whose items answer nothing once the event is over, as in a browser. */
function drop(...items: Dropped[]): BrandDrop {
  let over = false;
  queueMicrotask(() => { over = true; });
  const live = <T>(value: T): T | null => over ? null : value;
  return {
    files: [],
    items: items.map(({ name, node, entryNode, handle }) => ({
      kind: 'file',
      webkitGetAsEntry: () => live(entryOf(name, entryNode ?? node)),
      getAsFile: () => live(typeof node === 'string' ? new File([node], name) : null),
      ...(handle ? { getAsFileSystemHandle: async () => {
        if (handle === 'rejected') throw new Error('Access denied');
        return handle === 'missing' ? null : live(handleOf(name, node));
      } } : {}),
    })),
  };
}

const read = async (files: File[]): Promise<string[]> => Promise.all(files.map(async (file) => `${file.webkitRelativePath}=${await file.text()}`));

describe('files dropped on the page', () => {
  it('reads two files of one name from their own items', async () => {
    const files = await droppedBrandFiles(drop(
      { name: 'logo.svg', node: 'first' },
      { name: 'logo.svg', node: 'second', entryNode: 'first' },
    ));
    assert.deepEqual(await read(files), ['logo.svg=first', 'logo.svg=second']);
  });

  it('numbers the folders that share a name and reads each through its handle', async () => {
    const files = await droppedBrandFiles(drop(
      { name: 'Marks', node: { 'a.svg': '1' }, handle: true },
      { name: 'Marks', node: { 'b.svg': '2', deep: { 'c.svg': '3' }, '.DS_Store': 'x' }, entryNode: { 'a.svg': '1' }, handle: true },
      { name: 'Marks (2)', node: { 'd.svg': '4' }, handle: true },
      { name: 'Marks', node: { 'e.svg': '5' }, handle: true },
    ));
    assert.deepEqual(await read(files), ['Marks/a.svg=1', 'Marks (3)/b.svg=2', 'Marks (3)/deep/c.svg=3', 'Marks (2)/d.svg=4', 'Marks (4)/e.svg=5']);
  });

  it('falls back to the entry reader without handles', async () => {
    const files = await droppedBrandFiles(drop(
      { name: 'Marks', node: { 'a.svg': '1' } },
      { name: 'Marks', node: { 'b.svg': '2' } },
    ));
    assert.deepEqual(await read(files), ['Marks/a.svg=1', 'Marks (2)/b.svg=2']);
  });

  it('never reads the first folder twice if the second handle is missing or refused', async () => {
    const first = { 'a.svg': '1' };
    const files = await droppedBrandFiles(drop(
      { name: 'Icons', node: first },
      { name: 'Icons', node: {}, entryNode: first, handle: 'missing' },
      { name: 'Icons', node: {}, entryNode: first, handle: 'rejected' },
      { name: 'Icons', node: { 'd.svg': '4' }, handle: true },
    ));
    assert.deepEqual(await read(files), ['Icons/a.svg=1', 'Icons (4)/d.svg=4']);
  });

  it('keeps readable siblings when a file inside a second folder is gone', async () => {
    const data = drop({ name: 'Icons', node: {} });
    const folder = {
      kind: 'file',
      getAsFile: () => null,
      webkitGetAsEntry: () => entryOf('Icons', {}),
      getAsFileSystemHandle: async (): Promise<DropHandle> => ({
        name: 'Icons', kind: 'directory',
        async *values() {
          yield { kind: 'file' as const, name: 'gone.svg', getFile: async () => { throw new Error('Gone'); } };
          yield handleOf('kept.svg', 'left');
        },
      }),
    };
    const files = await droppedBrandFiles({ files: [], items: [...data.items ?? [], folder] });
    assert.deepEqual(await read(files), ['Icons (2)/kept.svg=left']);
  });

  it('skips metadata in folders read either way, at the top level and in a flat file list', async () => {
    const metadata = { 'Thumbs.DB': 'cache', 'Desktop.ini': 'config', __MACOSX: { 'mark.svg': 'resource' } };
    const files = await droppedBrandFiles(drop(
      { name: '__macosx', node: { 'a.svg': 'extra' } },
      { name: 'desktop.ini', node: 'junk' },
      { name: 'A', node: { ...metadata, 'one.svg': '1' } },
      { name: 'A', node: { ...metadata, 'two.svg': '2' }, handle: true },
    ));
    assert.deepEqual(await read(files), ['A/one.svg=1', 'A (2)/two.svg=2']);
    const picked = Object.assign(new File([], 'hidden.svg'), { webkitRelativePath: 'Brand/.extra/hidden.svg' });
    const logo = new File([], 'brand.svg');
    assert.deepEqual(await droppedBrandFiles({ items: [], files: [picked, new File([], 'thumbs.db'), logo] }), [logo]);
  });

  it('walks every batch of a folder and skips hidden names', async () => {
    const files = await droppedBrandFiles(drop({ name: 'Brand', node: { '.git': { HEAD: 'x' }, 'a.png': '1', 'b.png': '2', 'c.png': '3', sub: { '.env': 'x', 'd.png': '4' } } }));
    assert.deepEqual(await read(files), ['Brand/a.png=1', 'Brand/b.png=2', 'Brand/c.png=3', 'Brand/sub/d.png=4']);
  });
});
