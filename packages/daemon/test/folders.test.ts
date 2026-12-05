/**
 * The library's folders (`FolderStore`): every rule the daemon holds a request to, the etags, deleting with what a
 * folder holds moved up a level, the file read back as written, and a file that cannot be read.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { FOLDER_ID, FOLDER_LIMITS, type FolderRecord } from '@openartifactsai/protocol';
import { FolderStore, newFolderId } from '../src/folders.ts';
import { ArtifactStore } from '../src/store.ts';

const artifacts = new ArtifactStore();

/** A store of its own file, and how many times it said it changed. */
function fresh(): { folders: FolderStore; file: string; changes: () => number } {
  const file = join(tempDir('open-artifacts-folders-'), 'folders.json');
  const folders = new FolderStore(artifacts, file);
  let count = 0;
  folders.on('changed', () => count++);
  return { folders, file, changes: () => count };
}

function artifact(title: string, folderId?: string | null) {
  return artifacts.create({ root: join(tempDir('open-artifacts-folder-art-'), 'a'), type: 'design', title, ...(folderId ? { folderId } : {}) });
}

/** The limits set to `change` while `run` runs. */
function withLimits<T>(change: Partial<typeof FOLDER_LIMITS>, run: () => T): T {
  const was = { ...FOLDER_LIMITS };
  Object.assign(FOLDER_LIMITS, change);
  try {
    return run();
  } finally {
    Object.assign(FOLDER_LIMITS, was);
  }
}

test('folders: made, listed and read back from folders.json as written', () => {
  const { folders, file, changes } = fresh();
  assert.deepEqual(folders.list(), [], 'no file: no folders');
  assert.equal(existsSync(file), false, 'reading writes nothing');
  const top = folders.create('  Work  ');
  assert.match(top.id, FOLDER_ID);
  assert.equal(top.name, 'Work', 'trimmed');
  assert.equal(top.parentId, null);
  assert.equal(top.etag, 1);
  assert.equal(top.pinnedAt, null);
  const child = folders.create('Drafts', top.id);
  assert.equal(child.parentId, top.id);
  assert.equal(changes(), 2);
  const saved = JSON.parse(readFileSync(file, 'utf8')) as { version: number; folders: FolderRecord[] };
  assert.equal(saved.version, 1);
  assert.deepEqual(saved.folders, [top, child]);
  assert.deepEqual(new FolderStore(artifacts, file).list(), [top, child], 'another store reads the same');
  const view = folders.view(child);
  assert.deepEqual(view.path, [{ id: top.id, name: 'Work' }]);
  assert.equal(view.etag, '1');
  assert.equal(view.shared, false);
  assert.deepEqual(view.can, ['add_artifact', 'add_child', 'delete', 'delete_keeps', 'move', 'rename']);
  assert.match(newFolderId(), FOLDER_ID);
});

test('folders: a name that is empty, holds a control or invisible character or is too long is refused (400)', () => {
  const { folders, changes } = fresh();
  for (const name of ['', '   ', 'a\u0007b', 'a​b', 'x'.repeat(FOLDER_LIMITS.name + 1), 42]) {
    assert.throws(() => folders.create(name), { code: 'folder_name_invalid', status: 400 }, JSON.stringify(name));
  }
  assert.equal(folders.create('x'.repeat(FOLDER_LIMITS.name)).name.length, FOLDER_LIMITS.name);
  const made = folders.list()[0]!;
  assert.throws(() => folders.update(made.id, { name: ' ' }), { code: 'folder_name_invalid' });
  assert.equal(changes(), 1);
});

test('folders: made only in a folder that is there, under the limits of folders, children and depth', () => {
  const { folders, changes } = fresh();
  assert.throws(() => folders.create('A', newFolderId()), { code: 'not_found', status: 404 });
  let parent: string | null = null;
  for (let level = 1; level <= FOLDER_LIMITS.depth; level++) parent = folders.create(`L${level}`, parent).id;
  assert.throws(() => folders.create('Too deep', parent), { code: 'folder_depth_limit', status: 409 });
  withLimits({ children: 1 }, () => {
    assert.throws(() => folders.create('Second at the top'), { code: 'folder_full', status: 409 });
  });
  withLimits({ folders: FOLDER_LIMITS.depth }, () => {
    assert.throws(() => folders.create('One too many'), { code: 'folder_limit', status: 409 });
  });
  assert.equal(folders.list().length, FOLDER_LIMITS.depth);
  assert.equal(changes(), FOLDER_LIMITS.depth, 'a refusal writes nothing');
});

test('folders: a rename moves updatedAt and the etag; pinning moves the etag only; nothing to change writes nothing', async () => {
  const { folders, changes } = fresh();
  const made = folders.create('Notes');
  await new Promise((done) => setTimeout(done, 5));
  const renamed = folders.update(made.id, { name: 'Notes 2' }, '1');
  assert.equal(renamed.name, 'Notes 2');
  assert.equal(renamed.etag, 2);
  assert.ok(renamed.updatedAt > made.updatedAt);
  await new Promise((done) => setTimeout(done, 5));
  const pinned = folders.update(made.id, { pinned: true });
  assert.ok(pinned.pinnedAt);
  assert.equal(pinned.etag, 3);
  assert.equal(pinned.updatedAt, renamed.updatedAt, 'pinning keeps the time');
  assert.equal(changes(), 3);
  assert.deepEqual(folders.update(made.id, { name: '  Notes 2 ', pinned: true }), pinned, 'the same once trimmed');
  assert.deepEqual(folders.update(made.id, {}), pinned);
  assert.equal(changes(), 3, 'not written');
  assert.throws(() => folders.update(made.id, { name: 'Late' }, '2'), { code: 'folder_stale', status: 409 });
  assert.throws(() => folders.update(newFolderId(), { name: 'Gone' }), { code: 'not_found' });
  assert.equal(folders.update(made.id, { pinned: false }, '3').pinnedAt, null);
});

test('folders: only an empty folder is deleted without contents; the trash does not count', () => {
  const { folders } = fresh();
  const parent = folders.create('Parent');
  const child = folders.create('Child', parent.id);
  assert.throws(() => folders.remove(parent.id), { code: 'folder_not_empty', status: 409 });
  const filed = artifact('Filed', child.id);
  assert.throws(() => folders.remove(child.id), { code: 'folder_not_empty' });
  artifacts.remove(filed.id);
  assert.throws(() => folders.remove(child.id, { etag: '7' }), { code: 'folder_stale' });
  assert.deepEqual(folders.remove(child.id, { etag: '1' }), { moved: { artifacts: 0, folders: 0 } });
  assert.equal(artifacts.restore(filed.id)?.folderId, child.id, 'one in the trash keeps naming it');
  assert.equal(folders.liveId(child.id), null, 'which reads as the top level');
  assert.throws(() => folders.remove(child.id), { code: 'not_found' });
  artifacts.remove(filed.id);
});

test("folders: deleting with contents 'up' moves its folders and artifacts to its parent, their times kept", async () => {
  const { folders, changes } = fresh();
  const top = folders.create('Top');
  const middle = folders.create('Middle', top.id);
  const a = folders.create('A', middle.id);
  const b = folders.create('B', middle.id);
  const deep = folders.create('Deep', a.id);
  const one = artifact('One', middle.id);
  const two = artifact('Two', middle.id);
  const elsewhere = artifact('Elsewhere', a.id);
  const before = changes();
  await new Promise((done) => setTimeout(done, 5));
  assert.deepEqual(folders.remove(middle.id, { contents: 'up' }), { moved: { artifacts: 2, folders: 2 } });
  assert.equal(changes(), before + 1, 'one write');
  assert.equal(folders.get(middle.id), null);
  assert.equal(folders.get(a.id)?.parentId, top.id);
  assert.equal(folders.get(a.id)?.etag, 2);
  assert.equal(folders.get(b.id)?.parentId, top.id);
  assert.equal(folders.get(deep.id)?.parentId, a.id, 'what is deeper stays where it is');
  for (const was of [one, two]) {
    const now = artifacts.get(was.id)!;
    assert.equal(now.folderId, top.id);
    assert.equal(now.updatedAt, was.updatedAt, 'filing is not an edit');
  }
  assert.equal(artifacts.get(elsewhere.id)?.folderId, a.id);
  // At the top level, what it holds goes to the top level.
  assert.deepEqual(folders.remove(top.id, { contents: 'up' }), { moved: { artifacts: 2, folders: 2 } });
  assert.equal(folders.get(a.id)?.parentId, null);
  assert.equal(artifacts.get(one.id)?.folderId, null);
  for (const made of [one, two, elsewhere]) artifacts.remove(made.id);
});

test("folders: deleting with contents 'up' is refused, with nothing changed, when the parent would hold too many", () => {
  const { folders, file } = fresh();
  const parent = folders.create('Parent');
  folders.create('Sibling');
  folders.create('One', parent.id);
  folders.create('Two', parent.id);
  const filed = artifact('Filed', parent.id);
  const was = readFileSync(file, 'utf8');
  withLimits({ children: 2 }, () => {
    assert.throws(() => folders.remove(parent.id, { contents: 'up' }), { code: 'folder_full', status: 409 });
  });
  assert.equal(readFileSync(file, 'utf8'), was);
  assert.equal(artifacts.get(filed.id)?.folderId, parent.id);
  withLimits({ children: 3 }, () => assert.deepEqual(folders.remove(parent.id, { contents: 'up' }), { moved: { artifacts: 1, folders: 2 } }));
  artifacts.remove(filed.id);
});

test('folders: a folder moves anywhere but into itself, too deep or into a full folder', () => {
  const { folders, changes } = fresh();
  const a = folders.create('A');
  const b = folders.create('B');
  const inner = folders.create('Inner', a.id);
  assert.throws(() => folders.move(newFolderId(), null), { code: 'not_found', status: 404 });
  assert.throws(() => folders.move(a.id, newFolderId()), { code: 'not_found' });
  assert.throws(() => folders.move(a.id, a.id), { code: 'folder_cycle', status: 409 });
  assert.throws(() => folders.move(a.id, inner.id), { code: 'folder_cycle' });
  assert.throws(() => folders.move(inner.id, b.id, null), { code: 'moved_elsewhere', status: 409 });
  const before = changes();
  assert.deepEqual(folders.move(inner.id, a.id), { folder: inner, moved: false }, 'there already');
  assert.equal(changes(), before);
  withLimits({ children: 0 }, () => assert.throws(() => folders.move(inner.id, b.id), { code: 'folder_full' }));
  withLimits({ depth: 2 }, () => assert.throws(() => folders.move(a.id, b.id), { code: 'folder_depth_limit' }));
  const moved = folders.move(inner.id, b.id, a.id);
  assert.equal(moved.moved, true);
  assert.equal(moved.folder.parentId, b.id);
  assert.equal(moved.folder.etag, 2);
  assert.deepEqual(folders.view(moved.folder).path, [{ id: b.id, name: 'B' }]);
  assert.equal(folders.move(inner.id, null).folder.parentId, null);
  assert.equal(changes(), before + 2);
});

test('folders: an artifact is filed and moved without its updatedAt changing', async () => {
  const { folders, file } = fresh();
  const a = folders.create('A');
  const b = folders.create('B');
  const made = artifact('Mine');
  await new Promise((done) => setTimeout(done, 5));
  assert.throws(() => folders.moveArtifact('art_0000000000000000000000000', a.id), { code: 'not_found', status: 404 });
  assert.throws(() => folders.moveArtifact(made.id, newFolderId()), { code: 'not_found' });
  assert.equal(folders.moveArtifact(made.id, null).moved, false, 'at the top level already');
  const filed = folders.moveArtifact(made.id, a.id, null);
  assert.equal(filed.artifact.folderId, a.id);
  assert.equal(filed.artifact.updatedAt, made.updatedAt);
  assert.throws(() => folders.moveArtifact(made.id, b.id, null), { code: 'moved_elsewhere' });
  assert.equal(folders.moveArtifact(`open-artifacts://artifact/${made.id}`, b.id, a.id).artifact.folderId, b.id);
  // Its folder gone (taken out of the file by hand), it is at the top level: a move from there is from null.
  writeFileSync(file, JSON.stringify({ version: 1, folders: folders.list().filter((folder) => folder.id !== b.id) }));
  assert.equal(folders.moveArtifact(made.id, a.id, null).artifact.folderId, a.id);
  artifacts.remove(made.id);
});

test('folders: deleting a folder that holds an artifact leaves it to the caller to say up', () => {
  const { folders } = fresh();
  const a = folders.create('A');
  const made = artifact('In A', a.id);
  assert.throws(() => folders.remove(a.id, {}), { code: 'folder_not_empty' });
  artifacts.remove(made.id);
  assert.deepEqual(folders.remove(a.id, {}), { moved: { artifacts: 0, folders: 0 } });
});

test('folders: a file that cannot be read means no folders, and is set aside before the next write', () => {
  const { folders, file } = fresh();
  writeFileSync(file, '{ "version": 1, "folders": [');
  assert.deepEqual(folders.list(), []);
  assert.equal(readFileSync(file, 'utf8'), '{ "version": 1, "folders": [', 'reading changes nothing');
  const made = folders.create('After');
  const kept = readdirSync(dirname(file)).filter((name) => name.startsWith('folders.json.broken-'));
  assert.equal(kept.length, 1);
  assert.equal(readFileSync(join(dirname(file), kept[0]!), 'utf8'), '{ "version": 1, "folders": [');
  assert.deepEqual(folders.list(), [made]);
  // The wrong shape counts as broken too.
  writeFileSync(file, '[]');
  assert.deepEqual(folders.list(), []);
});

test('folders: bad data reads as the top level: a parent that is gone, a cycle, an entry without an id', () => {
  const { folders, file } = fresh();
  const [x, y, z] = [newFolderId(), newFolderId(), newFolderId()];
  const at = new Date().toISOString();
  const record = (id: string, parentId: string | null): FolderRecord => ({ id, name: id, parentId, createdAt: at, updatedAt: at, pinnedAt: null, etag: 1 });
  writeFileSync(file, JSON.stringify({ version: 1, folders: [record(x, newFolderId()), record(y, z), record(z, y), { name: 'no id' }, record(x, null)] }));
  const list = folders.list();
  assert.deepEqual(list.map((f) => f.id), [x, y, z], 'the first of an id, entries with one');
  assert.equal(folders.view(list[0]!).parentId, null, 'a parent that is gone');
  assert.deepEqual(folders.view(list[1]!, list).path, [{ id: z, name: z }], 'a cycle walked once');
  assert.deepEqual(folders.remove(x), { moved: { artifacts: 0, folders: 0 } });
});

test('folders: the file is parsed again only when it changed, also by another hand', () => {
  const { folders, file } = fresh();
  const made = folders.create('Cached');
  const first = folders.list();
  const second = folders.list();
  assert.equal(second[0], first[0], 'the same record: not parsed again');
  assert.notEqual(second, first, 'each caller has its own list');
  first.length = 0;
  assert.deepEqual(folders.list(), [made], 'emptying a list given out changes nothing');
  assert.throws(() => {
    (second[0] as { name: string }).name = 'Changed';
  }, TypeError);
  // Written by another process (a different size): read again.
  const other = new FolderStore(artifacts, file);
  const added = other.create('From elsewhere');
  assert.deepEqual(folders.list().map((f) => f.id), [made.id, added.id]);
  // Edited by hand, the same size: its time tells.
  const renamed = readFileSync(file, 'utf8').replace('"Cached"', '"Hidden"');
  writeFileSync(file, renamed);
  utimesSync(file, new Date(), new Date(Date.now() + 5000));
  assert.equal(folders.get(made.id)?.name, 'Hidden');
  // Gone: no folders.
  rmSync(file);
  assert.deepEqual(folders.list(), []);
});
