/**
 * Library folders through the site's Library API (`folders*`; Node's SQLite here, D1 when the Cloudflare suite runs
 * this file): each route's success, each refusal in the order the routes ask (signed in, a role, the owner's, the tree's
 * rules, `etag`, `from`), the confirmation of a move that changes who can open something (checked on the artifact
 * routes themselves), the events and refreshes a folder write sends, and `folderId` in the artifact views.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FOLDER_LIMITS, type ArtifactView, type FolderMovePreview, type FolderView, type FoldersResponse } from '@openartifactsai/protocol';
import { makeApp, type TestApp } from './app-fixture.ts';

type Answer = { status: number; body: Record<string, unknown> };

/** Calls a Library route (`GET` without a body) and reads its JSON. */
async function call(app: TestApp, route: string, cookie: string | undefined, body?: unknown): Promise<Answer> {
  const response = await app.fetch(`/api/open-artifacts.${route}`, { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { body }) });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** The answer when it has this status (the body says why otherwise). */
function expect(answer: Answer, status: number, code?: string): Record<string, unknown> {
  assert.equal(answer.status, status, JSON.stringify(answer.body));
  if (code) assert.equal(answer.body.code, code);
  return answer.body;
}

async function create(app: TestApp, cookie: string, name: string, parentId?: string): Promise<FolderView> {
  return expect(await call(app, 'folders.create', cookie, { name, ...(parentId ? { parentId } : {}) }), 201).folder as FolderView;
}

async function folders(app: TestApp, cookie: string): Promise<FolderView[]> {
  return (expect(await call(app, 'folders', cookie), 200) as unknown as FoldersResponse).folders;
}

async function list(app: TestApp, cookie: string): Promise<ArtifactView[]> {
  return expect(await call(app, 'artifacts', cookie), 200).artifacts as ArtifactView[];
}

/** Whether a person opens an artifact through the artifact routes (the detail, and the Shell's page). */
async function opens(app: TestApp, cookie: string, id: string): Promise<boolean> {
  const detail = (await app.fetch(`/api/open-artifacts.artifact?id=${id}`, { cookie })).status;
  const page = (await app.fetch(`/a/${id}`, { cookie })).status;
  assert.equal(detail === 200, page === 200, `the detail (${detail}) and the page (${page}) agree`);
  return detail === 200;
}

test('a folder filter lists only the visible artifacts in that folder and its descendants', async (t) => {
  const app = await makeApp({
    plugins: [{ plugin: { id: 'hide', apiVersion: 1, authz: { role: ({ artifact }: { artifact: { title: string } }) => (artifact.title === 'Hidden' ? null : undefined) } } }],
  });
  t.after(() => app.close());
  const ada = await app.person('Ada');
  const bob = await app.person('Bob');
  await app.catalog.setUserGroups(bob.user.id, 'plugin:teams', ['plugin:teams:design', 'plugin:teams:product']);
  const team = await create(app, ada.cookie, 'Design');
  const drafts = await create(app, ada.cookie, 'Drafts', team.id);
  const inner = await create(app, ada.cookie, 'Inner', drafts.id);
  const empty = await create(app, ada.cookie, 'Empty', team.id);
  const other = await create(app, ada.cookie, 'Product');
  const privateFolder = await create(app, ada.cookie, 'Private');
  const file = async (title: string, folder: FolderView) => {
    const { id } = await app.artifact(ada.user, { title });
    await app.catalog.moveArtifactToFolder(id, folder.id);
    return id;
  };
  const first = await file('First', team);
  const deep = await file('Deep', inner);
  await file('Hidden', drafts);
  await app.catalog.trashArtifact(await file('Trashed', inner));
  const product = await file('Other team', other);
  const direct = await file('Shared alone', privateFolder);
  const top = await app.artifact(bob.user, { title: 'Top' });
  expect(await call(app, 'folder.share', ada.cookie, { id: team.id, members: { 'group:plugin:teams:design': 'editor' } }), 200);
  expect(await call(app, 'folder.share', ada.cookie, { id: other.id, members: { 'group:plugin:teams:product': 'viewer' } }), 200);
  expect(await call(app, 'artifact.share', ada.cookie, { id: direct, members: { [`user:${bob.user.id}`]: 'viewer' } }), 200);
  await app.catalog.setPinned(bob.user.id, deep, true);

  const all = await list(app, bob.cookie);
  assert.deepEqual(all.map((a) => a.id).sort(), [first, deep, product, direct, top.id].sort());
  assert.equal(all.find((a) => a.id === direct)?.folderId, null);
  const inFolder = (id: string) => call(app, `artifacts?folder=${id}`, bob.cookie);
  const expected = all.filter((a) => a.id === first || a.id === deep);
  assert.deepEqual(expect(await inFolder(team.id), 200), { artifacts: expected });
  assert.deepEqual(expect(await inFolder(drafts.id), 200), { artifacts: expected.filter((a) => a.id === deep) });
  assert.deepEqual(expect(await inFolder(empty.id), 200), { artifacts: [] });
  expect(await inFolder(privateFolder.id), 404, 'not_found');
  await app.catalog.setUserGroups(bob.user.id, 'plugin:teams', ['plugin:teams:product']);
  expect(await inFolder(team.id), 404, 'not_found');
});

test('an invalid or inaccessible folder filter never falls back to the full library', async (t) => {
  const app = await makeApp();
  t.after(() => app.close());
  const ada = await app.person('Ada');
  const bob = await app.person('Bob');
  const folder = await create(app, ada.cookie, 'Team');
  const filter = `artifacts?folder=${folder.id}`;
  expect(await call(app, filter, undefined), 401, 'unauthorized');
  for (const query of ['folder=', 'folder=bad', `folder=${folder.id}&folder=${folder.id}`, `folder=${folder.id}&trashed=1`]) {
    expect(await call(app, `artifacts?${query}`, ada.cookie), 400, 'invalid_argument');
  }
  const missing = expect(await call(app, 'artifacts?folder=fld_nosuchfolder', bob.cookie), 404, 'not_found');
  assert.deepEqual(expect(await call(app, filter, bob.cookie), 404), missing);
  await app.catalog.setFolderGeneralAccess(folder.id, 'link');
  const { link } = await app.catalog.createFolderLink(folder.id, 'viewer');
  await app.catalog.joinFolderGuest(link.id, bob.user.id);
  assert.deepEqual(expect(await call(app, filter, bob.cookie), 200), { artifacts: [] });
  await app.catalog.setFolderLinkEnabled(link.id, false);
  assert.deepEqual(expect(await call(app, filter, bob.cookie), 404), missing);
});

test('the routes: list, make, rename, pin, delete (empty, or with what it holds moved up) and move', async () => {
  const app = await makeApp();
  try {
    const ada = await app.person('Ada');
    const projects = await create(app, ada.cookie, '  Projects ');
    assert.equal(projects.name, 'Projects');
    assert.equal(projects.role, 'owner');
    assert.equal(projects.owner, undefined, 'her own: no owner named');
    assert.deepEqual([...projects.can].sort(), ['add_artifact', 'add_child', 'delete', 'delete_keeps', 'move', 'rename', 'share']);
    assert.equal(projects.shared, false);
    const q1 = await create(app, ada.cookie, 'Q1', projects.id);
    assert.deepEqual(q1.path, [{ id: projects.id, name: 'Projects' }]);

    const listed = expect(await call(app, 'folders', ada.cookie), 200) as unknown as FoldersResponse;
    assert.deepEqual(listed.limits, FOLDER_LIMITS);
    assert.deepEqual(listed.folders.map((folder) => folder.id).sort(), [projects.id, q1.id].sort());

    const renamed = expect(await call(app, 'folders.update', ada.cookie, { id: q1.id, name: 'Quarter 1', etag: q1.etag }), 200).folder as FolderView;
    assert.equal(renamed.name, 'Quarter 1');
    assert.notEqual(renamed.etag, q1.etag);
    const same = expect(await call(app, 'folders.update', ada.cookie, { id: q1.id, name: 'Quarter 1 ' }), 200).folder as FolderView;
    assert.equal(same.etag, renamed.etag, 'the same name once trimmed changes nothing');
    const pinned = expect(await call(app, 'folders.update', ada.cookie, { id: q1.id, pinned: true }), 200).folder as FolderView;
    assert.equal(pinned.pinned, true);
    assert.equal(pinned.etag, renamed.etag, 'a pin is the person\'s, not a change of the folder');

    // An artifact moved into Q1 comes in the lists with its folder.
    const board = await app.artifact(ada.user);
    assert.equal((await list(app, ada.cookie)).find((a) => a.id === board.id)?.folderId, null);
    const moved = expect(await call(app, 'folders.move', ada.cookie, { kind: 'artifact', id: board.id, to: q1.id }), 200);
    assert.deepEqual(moved, { kind: 'artifact', id: board.id, folderId: q1.id });
    assert.equal((await list(app, ada.cookie)).find((a) => a.id === board.id)?.folderId, q1.id);
    assert.equal((expect(await call(app, `artifact?id=${board.id}`, ada.cookie), 200) as unknown as ArtifactView).folderId, q1.id);
    // Moving it where it is is done.
    expect(await call(app, 'folders.move', ada.cookie, { kind: 'artifact', id: board.id, to: q1.id, from: q1.id }), 200);

    // A folder moved to the top level answers itself as it is now.
    const top = expect(await call(app, 'folders.move', ada.cookie, { kind: 'folder', id: q1.id, to: null, from: projects.id }), 200);
    assert.equal(top.folderId, null);
    assert.deepEqual((top.folder as FolderView).path, []);

    // Deleting: an empty folder at once; one that holds something only with its contents moved up.
    expect(await call(app, 'folders.delete', ada.cookie, { id: projects.id }), 200);
    expect(await call(app, 'folders.delete', ada.cookie, { id: q1.id }), 409, 'folder_not_empty');
    assert.deepEqual(expect(await call(app, 'folders.delete', ada.cookie, { id: q1.id, contents: 'up' }), 200), { moved: { artifacts: 1, folders: 0 } });
    assert.deepEqual(await folders(app, ada.cookie), []);
    assert.equal((await list(app, ada.cookie)).find((a) => a.id === board.id)?.folderId, null);
  } finally {
    await app.close();
  }
});

test('the refusals: signed out, no role, an editor doing the owner\'s part, someone else\'s tree, someone else\'s artifact, etag, from, the tree\'s rules', async () => {
  const app = await makeApp();
  try {
    const ada = await app.person('Ada');
    const bob = await app.person('Bob');
    const team = await create(app, ada.cookie, 'Team');
    const board = await app.artifact(ada.user);

    // Signed out: 401 on every route.
    expect(await call(app, 'folders', undefined), 401, 'unauthorized');
    expect(await call(app, 'folders.create', undefined, { name: 'X' }), 401, 'unauthorized');
    expect(await call(app, 'folders.update', undefined, { id: team.id, name: 'X' }), 401, 'unauthorized');
    expect(await call(app, 'folders.move', undefined, { kind: 'folder', id: team.id, to: null }), 401, 'unauthorized');
    // A write from another origin, as every write.
    assert.equal((await app.fetch('/api/open-artifacts.folders.create', { cookie: ada.cookie, body: { name: 'X' }, origin: 'https://evil.example' })).status, 403);

    // No role: the folder is not there for Bob (404), whatever he asks.
    assert.deepEqual(await folders(app, bob.cookie), []);
    expect(await call(app, 'folders.update', bob.cookie, { id: team.id, name: 'Mine' }), 404, 'not_found');
    expect(await call(app, 'folders.update', bob.cookie, { id: team.id, pinned: true }), 404, 'not_found');
    expect(await call(app, 'folders.delete', bob.cookie, { id: team.id }), 404, 'not_found');
    expect(await call(app, 'folders.create', bob.cookie, { name: 'In', parentId: team.id }), 404, 'not_found');
    expect(await call(app, 'folders.move', bob.cookie, { kind: 'folder', id: team.id, to: null }), 404, 'not_found');
    expect(await call(app, 'folders.update', bob.cookie, { id: 'fld_nothere00000000000', name: 'X' }), 404, 'not_found');

    // An editor of Ada's folder: pins it and makes folders in it (hers), never renames, deletes or moves it.
    await app.catalog.upsertFolderGrant({ folderId: team.id, subjectKind: 'user', subject: bob.user.id, role: 'editor', createdBy: ada.user.id });
    const seen = (await folders(app, bob.cookie)).find((folder) => folder.id === team.id)!;
    assert.equal(seen.role, 'editor');
    assert.deepEqual(seen.owner, { id: ada.user.id, name: 'Ada' });
    assert.deepEqual([...seen.can].sort(), ['add_artifact', 'add_child']);
    expect(await call(app, 'folders.update', bob.cookie, { id: team.id, name: 'Mine' }), 403, 'not_granted');
    expect(await call(app, 'folders.delete', bob.cookie, { id: team.id }), 403, 'not_granted');
    expect(await call(app, 'folders.move', bob.cookie, { kind: 'folder', id: team.id, to: null }), 403, 'not_granted');
    assert.equal((expect(await call(app, 'folders.update', bob.cookie, { id: team.id, pinned: true }), 200).folder as FolderView).pinned, true);
    const inside = await create(app, bob.cookie, 'Notes', team.id);
    assert.equal(inside.owner?.id, ada.user.id, "a folder made in Ada's tree is hers");
    assert.equal((await app.catalog.getFolder(inside.id))?.createdBy, bob.user.id);
    // A viewer may not make folders in it.
    const cy = await app.person('Cy');
    await app.catalog.upsertFolderGrant({ folderId: team.id, subjectKind: 'user', subject: cy.user.id, role: 'viewer', createdBy: ada.user.id });
    expect(await call(app, 'folders.create', cy.cookie, { name: 'No', parentId: team.id }), 409, 'folder_closed');

    // Someone else's tree takes no folder of Bob's; and only an artifact's owner moves it.
    const bobs = await create(app, bob.cookie, 'Bob\'s');
    expect(await call(app, 'folders.move', bob.cookie, { kind: 'folder', id: bobs.id, to: team.id }), 409, 'folder_closed');
    const preview = expect(await call(app, 'folders.move', ada.cookie, { kind: 'artifact', id: board.id, to: team.id }), 409, 'move_preview_required').preview as FolderMovePreview;
    expect(await call(app, 'folders.move', ada.cookie, { kind: 'artifact', id: board.id, to: team.id, confirm: preview.digest }), 200);
    assert.ok(await opens(app, bob.cookie, board.id), 'Bob edits what is in the folder');
    expect(await call(app, 'folders.move', bob.cookie, { kind: 'artifact', id: board.id, to: null }), 403, 'not_granted');
    const hidden = await app.artifact(ada.user);
    expect(await call(app, 'folders.move', bob.cookie, { kind: 'artifact', id: hidden.id, to: bobs.id }), 404, 'not_found');
    // Bob's own artifact goes into Ada's folder (he edits it); a folder he has no role on is not there.
    const bobsBoard = await app.artifact(bob.user);
    expect(await call(app, 'folders.move', bob.cookie, { kind: 'artifact', id: bobsBoard.id, to: (await create(app, ada.cookie, 'Private')).id }), 404, 'not_found');

    // etag, from, the tree's rules.
    const renamed = expect(await call(app, 'folders.update', ada.cookie, { id: team.id, name: 'Team A', etag: team.etag }), 200).folder as FolderView;
    expect(await call(app, 'folders.update', ada.cookie, { id: team.id, name: 'Team B', etag: team.etag }), 409, 'folder_stale');
    expect(await call(app, 'folders.delete', ada.cookie, { id: team.id, etag: team.etag, contents: 'up' }), 409, 'folder_stale');
    expect(await call(app, 'folders.update', ada.cookie, { id: team.id, pinned: true, etag: team.etag }), 409, 'folder_stale');
    expect(await call(app, 'folders.move', ada.cookie, { kind: 'artifact', id: board.id, to: null, from: null }), 409, 'moved_elsewhere');
    expect(await call(app, 'folders.move', ada.cookie, { kind: 'folder', id: team.id, to: inside.id }), 409, 'folder_cycle');
    expect(await call(app, 'folders.move', ada.cookie, { kind: 'folder', id: team.id, to: team.id }), 409, 'folder_cycle');
    expect(await call(app, 'folders.create', ada.cookie, { name: '   ' }), 400, 'folder_name_invalid');
    expect(await call(app, 'folders.update', ada.cookie, { id: team.id, name: 'a\u0000b', etag: renamed.etag }), 400, 'folder_name_invalid');
    expect(await call(app, 'folders.update', ada.cookie, { id: team.id, pinned: 'yes' }), 400, 'invalid_argument');
    expect(await call(app, 'folders.delete', ada.cookie, { id: team.id, contents: 'all' }), 400, 'invalid_argument');
    expect(await call(app, 'folders.move', ada.cookie, { kind: 'file', id: team.id, to: null }), 400, 'invalid_argument');
  } finally {
    await app.close();
  }
});

test('a move that changes who can open it asks for confirmation: not needed, needed, stale; the artifact routes follow it', async () => {
  const app = await makeApp();
  try {
    const ada = await app.person('Ada');
    const bob = await app.person('Bob');
    const cy = await app.person('Cy');
    const board = await app.artifact(ada.user);
    const plain = await create(app, ada.cookie, 'Plain');
    const shared = await create(app, ada.cookie, 'Shared');
    expect(await call(app, 'folder.share', ada.cookie, { id: shared.id, members: { [`user:${bob.user.id}`]: 'viewer' } }), 200);

    // Not needed: into a folder nobody else reaches.
    expect(await call(app, 'folders.move', ada.cookie, { kind: 'artifact', id: board.id, to: plain.id }), 200);
    assert.equal(await opens(app, bob.cookie, board.id), false);

    // Needed: into the shared folder. Nothing moves until the preview is confirmed.
    const asked = expect(await call(app, 'folders.move', ada.cookie, { kind: 'artifact', id: board.id, to: shared.id }), 409, 'move_preview_required');
    const preview = asked.preview as FolderMovePreview;
    assert.deepEqual({ ...preview, digest: '' }, { gains: { people: 1, link: false }, loses: { people: 0, link: false }, from: 'Plain', to: 'Shared', digest: '' });
    assert.equal(await app.catalog.artifactFolderId(board.id), plain.id);
    assert.equal(await opens(app, bob.cookie, board.id), false);

    // Stale: the folder was shared with Cy too since; the old digest is refused with the new preview.
    expect(await call(app, 'folder.share', ada.cookie, { id: shared.id, members: { [`user:${cy.user.id}`]: 'commenter' } }), 200);
    const stale = expect(await call(app, 'folders.move', ada.cookie, { kind: 'artifact', id: board.id, to: shared.id, confirm: preview.digest }), 409, 'move_preview_stale');
    const fresh = stale.preview as FolderMovePreview;
    assert.equal(fresh.gains.people, 2);
    assert.notEqual(fresh.digest, preview.digest);
    assert.equal(await app.catalog.artifactFolderId(board.id), plain.id);

    // Confirmed: moved, and Bob and Cy open it through the artifact routes (with the folder's roles).
    expect(await call(app, 'folders.move', ada.cookie, { kind: 'artifact', id: board.id, to: shared.id, confirm: fresh.digest }), 200);
    assert.ok(await opens(app, bob.cookie, board.id));
    assert.equal((expect(await call(app, `artifact?id=${board.id}`, cy.cookie), 200) as unknown as ArtifactView).role, 'commenter');
    const bobs = (await list(app, bob.cookie)).find((a) => a.id === board.id);
    assert.equal(bobs?.role, 'viewer');
    assert.equal(bobs?.folderId, shared.id, 'Bob sees the folder it is in');
    const audit = (await app.catalog.listAudit({ actionPrefix: 'folder.move' })).map((entry) => entry.detail as Record<string, unknown>);
    assert.equal(audit.length, 1);
    assert.deepEqual(audit[0]!.gains, { people: 2, link: false });

    // Out again: they lose it, once that is confirmed too.
    const out = expect(await call(app, 'folders.move', ada.cookie, { kind: 'artifact', id: board.id, to: null }), 409, 'move_preview_required').preview as FolderMovePreview;
    assert.deepEqual(out.loses, { people: 2, link: false });
    assert.equal(out.to, null);
    expect(await call(app, 'folders.move', ada.cookie, { kind: 'artifact', id: board.id, to: null, confirm: out.digest }), 200);
    assert.equal(await opens(app, bob.cookie, board.id), false);
    assert.equal(await opens(app, cy.cookie, board.id), false);

    // A folder moved into the shared one: what it holds follows.
    expect(await call(app, 'folders.move', ada.cookie, { kind: 'artifact', id: board.id, to: plain.id }), 200);
    const folderAsk = expect(await call(app, 'folders.move', ada.cookie, { kind: 'folder', id: plain.id, to: shared.id }), 409, 'move_preview_required').preview as FolderMovePreview;
    assert.equal(folderAsk.gains.people, 2);
    const done = expect(await call(app, 'folders.move', ada.cookie, { kind: 'folder', id: plain.id, to: shared.id, confirm: folderAsk.digest }), 200);
    assert.equal(done.folderId, shared.id);
    assert.equal((done.folder as FolderView).shared, true, 'in a shared folder');
    assert.ok(await opens(app, bob.cookie, board.id));
    // Bob sees both folders, the inner one under the shared one.
    const bobFolders = await folders(app, bob.cookie);
    assert.deepEqual(bobFolders.find((folder) => folder.id === plain.id)?.path, [{ id: shared.id, name: 'Shared' }]);
  } finally {
    await app.close();
  }
});

test('events: folders-changed for every folder write, access-changed and a refresh for each artifact reached, however many', async () => {
  const app = await makeApp();
  try {
    const ada = await app.person('Ada');
    const bob = await app.person('Bob');
    const box = await create(app, ada.cookie, 'Box');
    assert.deepEqual(app.heard['folders-changed'].map((e) => e.id), [box.id]);
    const board = await app.artifact(ada.user);
    const changedBefore = app.heard['artifact-changed'].length;
    expect(await call(app, 'folders.move', ada.cookie, { kind: 'artifact', id: board.id, to: box.id }), 200);
    assert.ok(app.heard['artifact-changed'].slice(changedBefore).some((e) => e.id === board.id), 'the artifact filed elsewhere');
    assert.ok(app.heard['access-changed'].some((e) => e.id === board.id));
    assert.ok(app.refreshed.includes(board.id));

    // Sharing the folder reaches what is in it.
    app.refreshed.length = 0;
    app.heard['access-changed'].length = 0;
    expect(await call(app, 'folder.share', ada.cookie, { id: box.id, members: { [`user:${bob.user.id}`]: 'viewer' } }), 200);
    assert.deepEqual(app.refreshed, [board.id]);
    assert.deepEqual(app.heard['access-changed'].map((e) => e.id), [board.id]);
    assert.ok(app.heard['folders-changed'].length >= 2);

    // A larger subtree: each artifact in it is re-checked (never every page of the site), each told.
    for (let i = 0; i < 51; i++) await app.catalog.moveArtifactToFolder((await app.artifact(ada.user, { title: `B${i}` })).id, box.id);
    app.refreshed.length = 0;
    app.heard['access-changed'].length = 0;
    expect(await call(app, 'folder.share', ada.cookie, { id: box.id, members: { [`user:${bob.user.id}`]: null } }), 200);
    assert.ok(!app.refreshed.includes('*'), 'no refresh of the whole site');
    assert.equal(new Set(app.refreshed).size, 52);
    assert.ok(app.refreshed.includes(board.id));
    assert.equal(new Set(app.heard['access-changed'].map((e) => e.id)).size, 52);

    // The Library's event stream of a signed-in person says folders/changed.
    const abort = new AbortController();
    const stream = await app.fetch('/api/open-artifacts.events', { cookie: bob.cookie, signal: abort.signal });
    assert.equal(stream.status, 200);
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    let pending: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
    const until = async (needle: string): Promise<void> => {
      const end = Date.now() + 2000;
      while (!text.includes(needle)) {
        if (Date.now() > end) throw new Error(`no ${needle} in ${JSON.stringify(text)}`);
        pending ??= reader.read();
        const step = await Promise.race([pending, new Promise<null>((done) => setTimeout(() => done(null), 100))]);
        if (!step) continue;
        pending = null;
        if (!step.done) text += decoder.decode(step.value, { stream: true });
      }
    };
    await until(': hello');
    expect(await call(app, 'folders.update', ada.cookie, { id: box.id, name: 'Crate' }), 200);
    await until('"type":"folders/changed"');
    abort.abort();
  } finally {
    await app.close();
  }
});
