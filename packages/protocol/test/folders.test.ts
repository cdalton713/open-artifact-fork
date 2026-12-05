import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  compareFolders,
  FOLDER_ERRORS,
  FOLDER_ID,
  FOLDER_LIMITS,
  folderDescendants,
  folderHeight,
  folderLevel,
  folderMatches,
  folderName,
  folderTree,
  LIBRARY_ROUTES,
  MOVE_REFUSAL_ERRORS,
  moveRefusal,
  type FolderCan,
  type FolderNode,
} from '../src/index.ts';

function node(id: string, parentId: string | null, name = id, createdAt = '2026-01-01T00:00:00.000Z', can?: FolderCan[]): FolderNode {
  return { id, name, parentId, createdAt, ...(can ? { can } : {}) };
}

/** A chain a > b > c > … of `count` folders, `a` at the top level. */
function chain(count: number, prefix = 'f'): FolderNode[] {
  return Array.from({ length: count }, (_, i) => node(`${prefix}${i}`, i ? `${prefix}${i - 1}` : null));
}

test('folder names: trimmed, not empty', () => {
  assert.deepEqual(folderName('  Plans  '), { name: 'Plans' });
  assert.deepEqual(folderName(''), { problem: 'empty' });
  assert.deepEqual(folderName(' \t\u3000 '), { problem: 'empty' });
});

test('folder names: line breaks and hidden characters are refused; emoji with joiners are not', () => {
  for (const bad of ['a\nb', 'a\rb', 'a\tb', 'a\u0085b', 'a\u200bb', 'a\u2060b', 'a\u00adb', 'a\u2028b', 'a\ue000b', 'a\ufffeb', 'a\u2800b', 'a\ufffcb', 'a\ufffdb', 'a\ud800b', 'a\udc00b', 'a\u{16fe4}b', 'a\u{1d159}b', 'a\u{e0041}b']) {
    assert.deepEqual(folderName(bad), { problem: 'characters' }, JSON.stringify(bad));
  }
  for (const good of ['👨\u200d👩\u200d👧', '❤\ufe0f', 'می\u200cخواهم', 'Q3 Reports', '项目 / 草稿', '😀']) {
    assert.deepEqual(folderName(good), { name: good }, good);
  }
});

test('folder names: at most 200 code points, a surrogate pair is one', () => {
  assert.equal(FOLDER_LIMITS.name, 200);
  assert.deepEqual(folderName('a'.repeat(200)), { name: 'a'.repeat(200) });
  assert.deepEqual(folderName('a'.repeat(201)), { problem: 'too_long' });
  assert.deepEqual(folderName('😀'.repeat(200)), { name: '😀'.repeat(200) });
  assert.deepEqual(folderName('😀'.repeat(201)), { problem: 'too_long' });
  assert.deepEqual(folderName(` ${'a'.repeat(200)} `), { name: 'a'.repeat(200) });
});

test('folder ids', () => {
  assert.ok(FOLDER_ID.test('fld_0123456789ab'));
  assert.ok(!FOLDER_ID.test('art_0123456789ab'));
  assert.ok(!FOLDER_ID.test('fld_short'));
});

test('folder order: name without case, numbers by value, empty names last, then newest, then id', () => {
  const folders = [
    node('1', null, 'beta'),
    node('2', null, ''),
    node('3', null, 'Folder 10'),
    node('4', null, 'folder 9'),
    node('5', null, 'Alpha'),
    node('6', null, 'alpha', '2026-02-01T00:00:00.000Z'),
    node('7', null, 'ALPHA', '2026-02-01T00:00:00.000Z'),
  ];
  const sorted = [...folders].sort((a, b) => compareFolders(a, b, 'en'));
  assert.deepEqual(sorted.map((f) => f.id), ['6', '7', '5', '1', '4', '3', '2']);
  assert.equal(compareFolders(folders[0]!, folders[0]!), 0);
});

test('folder search folds case and Unicode forms', () => {
  assert.ok(folderMatches('Quarterly Plans', 'plan'));
  assert.ok(folderMatches('Ｐｌａｎｓ', 'plans'));
  assert.ok(folderMatches('Café', 'café'));
  assert.ok(folderMatches('anything', '  '));
  assert.ok(!folderMatches('Plans', 'drafts'));
});

test('levels, heights and descendants', () => {
  const folders = [...chain(3), node('x', 'f0'), node('y', null)];
  assert.equal(folderLevel(folders, 'f0'), 1);
  assert.equal(folderLevel(folders, 'f2'), 3);
  assert.equal(folderLevel(folders, 'x'), 2);
  assert.equal(folderLevel(folders, 'nope'), 0);
  assert.equal(folderHeight(folders, 'f0'), 3);
  assert.equal(folderHeight(folders, 'f2'), 1);
  assert.equal(folderHeight(folders, 'y'), 1);
  assert.equal(folderHeight(folders, 'nope'), 0);
  assert.deepEqual([...folderDescendants(folders, 'f0')].sort(), ['f1', 'f2', 'x']);
  assert.deepEqual([...folderDescendants(folders, 'f2')], []);
});

test('the tree: depth first, each level in order', () => {
  const folders = [node('b', null, 'B'), node('a', null, 'A'), node('a2', 'a', 'Z'), node('a1', 'a', 'Y'), node('a11', 'a1', 'X'), node('b1', 'b', 'C')];
  assert.deepEqual(
    folderTree(folders).map(({ folder, level }) => `${folder.id}:${level}`),
    ['a:1', 'a1:2', 'a11:3', 'a2:2', 'b:1', 'b1:2'],
  );
});

test('bad data: a missing parent is the top level, cycles end', () => {
  const folders = [node('orphan', 'gone'), node('p', 'q'), node('q', 'p'), node('r', 'p'), node('self', 'self')];
  assert.equal(folderLevel(folders, 'orphan'), 1);
  assert.equal(folderLevel(folders, 'self'), 1);
  assert.equal(folderLevel(folders, 'r'), 3);
  assert.ok(folderHeight(folders, 'p') >= 1);
  assert.deepEqual([...folderDescendants(folders, 'p')].sort(), ['q', 'r']);
  assert.deepEqual([...folderDescendants(folders, 'self')], []);
  const tree = folderTree(folders);
  assert.deepEqual(tree.map(({ folder }) => folder.id).sort(), ['orphan', 'p', 'q', 'r', 'self']);
  assert.equal(tree.find(({ folder }) => folder.id === 'orphan')!.level, 1);
  assert.equal(moveRefusal(folders, FOLDER_LIMITS, { kind: 'folder', id: 'p' }, 'r'), 'inside');
  assert.equal(moveRefusal(folders, FOLDER_LIMITS, { kind: 'folder', id: 'p' }, 'q'), 'here');
  assert.equal(moveRefusal(folders, FOLDER_LIMITS, { kind: 'folder', id: 'orphan' }, null), 'here');
  assert.equal(moveRefusal(folders, FOLDER_LIMITS, { kind: 'artifact', folderId: 'gone' }, null), 'here');
  assert.equal(moveRefusal(folders, FOLDER_LIMITS, { kind: 'folder', id: 'r' }, 'orphan'), null);
});

test('moves: where it is now', () => {
  const folders = [node('a', null), node('b', 'a')];
  assert.equal(moveRefusal(folders, FOLDER_LIMITS, { kind: 'artifact', folderId: null }, null), 'here');
  assert.equal(moveRefusal(folders, FOLDER_LIMITS, { kind: 'artifact', folderId: 'a' }, 'a'), 'here');
  assert.equal(moveRefusal(folders, FOLDER_LIMITS, { kind: 'folder', id: 'b' }, 'a'), 'here');
  assert.equal(moveRefusal(folders, FOLDER_LIMITS, { kind: 'folder', id: 'a' }, null), 'here');
  assert.equal(moveRefusal(folders, FOLDER_LIMITS, { kind: 'artifact', folderId: null }, 'b'), null);
  assert.equal(moveRefusal(folders, FOLDER_LIMITS, { kind: 'folder', id: 'b' }, null), null);
});

test('moves: not into itself or a folder inside it', () => {
  const folders = chain(3);
  assert.equal(moveRefusal(folders, FOLDER_LIMITS, { kind: 'folder', id: 'f0' }, 'f0'), 'self');
  assert.equal(moveRefusal(folders, FOLDER_LIMITS, { kind: 'folder', id: 'f0' }, 'f2'), 'inside');
  assert.equal(moveRefusal(folders, FOLDER_LIMITS, { kind: 'folder', id: 'f2' }, 'f0'), null);
});

test('moves: the target level and the moved height together at most the depth', () => {
  const limits = { ...FOLDER_LIMITS, depth: 4 };
  const folders = [...chain(4, 'd'), ...chain(2, 'm')];
  // d3 is at level 4: nothing that is a folder fits in it, an artifact does.
  assert.equal(moveRefusal(folders, limits, { kind: 'folder', id: 'm1' }, 'd3'), 'too_deep');
  assert.equal(moveRefusal(folders, limits, { kind: 'artifact', folderId: null }, 'd3'), null);
  // d2 is at level 3: a folder with nothing in it fits, one holding a folder does not.
  assert.equal(moveRefusal(folders, limits, { kind: 'folder', id: 'm1' }, 'd2'), null);
  assert.equal(moveRefusal(folders, limits, { kind: 'folder', id: 'm0' }, 'd2'), 'too_deep');
  assert.equal(moveRefusal(folders, limits, { kind: 'folder', id: 'm0' }, 'd1'), null);
  // To the top level: 0 + its height.
  assert.equal(moveRefusal(folders, { ...limits, depth: 3 }, { kind: 'folder', id: 'd1' }, null), null);
  assert.equal(moveRefusal(folders, { ...limits, depth: 2 }, { kind: 'folder', id: 'd1' }, null), 'too_deep');
});

test('moves: a target full of folders still takes artifacts', () => {
  const limits = { ...FOLDER_LIMITS, children: 2 };
  const folders = [node('t', null), node('t1', 't'), node('t2', 't'), node('m', null), node('n', 't1')];
  assert.equal(moveRefusal(folders, limits, { kind: 'folder', id: 'm' }, 't'), 'full');
  assert.equal(moveRefusal(folders, limits, { kind: 'artifact', folderId: null }, 't'), null);
  // The top level counts its own folders: t and m.
  assert.equal(moveRefusal(folders, limits, { kind: 'folder', id: 'n' }, null), 'full');
  assert.equal(moveRefusal(folders, { ...limits, children: 3 }, { kind: 'folder', id: 'n' }, null), null);
});

test('moves: what the target can take', () => {
  const folders = [
    node('kids', null, 'kids', undefined, ['add_child']),
    node('arts', null, 'arts', undefined, ['add_artifact']),
    node('none', null, 'none', undefined, []),
    node('m', null),
  ];
  assert.equal(moveRefusal(folders, FOLDER_LIMITS, { kind: 'folder', id: 'm' }, 'kids'), null);
  assert.equal(moveRefusal(folders, FOLDER_LIMITS, { kind: 'folder', id: 'm' }, 'arts'), 'closed');
  assert.equal(moveRefusal(folders, FOLDER_LIMITS, { kind: 'artifact', folderId: null }, 'kids'), null);
  assert.equal(moveRefusal(folders, FOLDER_LIMITS, { kind: 'artifact', folderId: null }, 'arts'), null);
  assert.equal(moveRefusal(folders, FOLDER_LIMITS, { kind: 'artifact', folderId: null }, 'none'), 'closed');
  assert.equal(moveRefusal(folders, FOLDER_LIMITS, { kind: 'artifact', folderId: 'none' }, null), null);
  assert.equal(moveRefusal(folders, FOLDER_LIMITS, { kind: 'artifact', folderId: null }, 'nowhere'), 'closed');
});

test('moves: refusals come in order', () => {
  const closed: FolderCan[] = [];
  // Here before anything: a full, closed, too deep parent.
  const deep = chain(3).map((f) => ({ ...f, can: closed }));
  assert.equal(moveRefusal(deep, { ...FOLDER_LIMITS, depth: 1, children: 0 }, { kind: 'folder', id: 'f2' }, 'f1'), 'here');
  // Inside before too deep, full and closed.
  assert.equal(moveRefusal(deep, { ...FOLDER_LIMITS, depth: 1, children: 0 }, { kind: 'folder', id: 'f0' }, 'f2'), 'inside');
  // Too deep before full and closed.
  const folders = [node('t', null, 't', undefined, closed), node('t1', 't'), node('m', null), node('m1', 'm')];
  assert.equal(moveRefusal(folders, { ...FOLDER_LIMITS, depth: 2, children: 1 }, { kind: 'folder', id: 'm' }, 't'), 'too_deep');
  // Full before closed.
  assert.equal(moveRefusal(folders, { ...FOLDER_LIMITS, children: 1 }, { kind: 'folder', id: 'm' }, 't'), 'full');
  assert.equal(moveRefusal(folders, FOLDER_LIMITS, { kind: 'folder', id: 'm' }, 't'), 'closed');
});

test('refusals and their error codes, routes', () => {
  assert.deepEqual(MOVE_REFUSAL_ERRORS, {
    self: 'folder_cycle',
    inside: 'folder_cycle',
    too_deep: 'folder_depth_limit',
    full: 'folder_full',
    closed: 'folder_closed',
  });
  assert.equal(FOLDER_ERRORS.notFound, 'not_found');
  assert.deepEqual(
    [LIBRARY_ROUTES.folders, LIBRARY_ROUTES.foldersCreate, LIBRARY_ROUTES.foldersUpdate, LIBRARY_ROUTES.foldersDelete, LIBRARY_ROUTES.foldersMove],
    ['folders', 'folders.create', 'folders.update', 'folders.delete', 'folders.move'],
  );
});
