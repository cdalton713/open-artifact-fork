/**
 * Library folders (this fork, FORK.md): the site's flat folders, their routes beside the Library's (`folders`,
 * `folders.create|rename|delete`), moving an artifact with `artifacts.update`'s `folder`, and the folder in the
 * artifact list. Any signed-in person manages folders; only an artifact's owner and editors move it; writes come from
 * the app origin only.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ArtifactView, LibraryFolder, LibraryFoldersResponse } from '@open-artifact/protocol';
import { makeApp, type TestApp } from './app-fixture.ts';

async function call<T>(app: TestApp, path: string, cookie: string | undefined, body?: unknown): Promise<{ status: number; json: T }> {
  const response = await app.fetch(`/api/open-artifact.${path}`, { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { body } : {}) });
  return { status: response.status, json: (await response.json()) as T };
}

const list = async (app: TestApp, cookie: string): Promise<ArtifactView[]> => (await call<{ artifacts: ArtifactView[] }>(app, 'artifacts', cookie)).json.artifacts;

test('folders: make, list, rename, move artifacts in and out, delete leaves them unfiled', async () => {
  const app = await makeApp();
  try {
    const ada = await app.person('Ada');
    const a = await app.artifact(ada.user, { title: 'A' });
    const b = await app.artifact(ada.user, { title: 'B' });

    const made = await call<LibraryFolder>(app, 'folders.create', ada.cookie, { name: '  Client   work ' });
    assert.equal(made.status, 201);
    assert.equal(made.json.name, 'Client work');
    assert.equal((await call(app, 'folders.create', ada.cookie, { name: 'Client work' })).status, 409);
    assert.equal((await call(app, 'folders.create', ada.cookie, { name: '   ' })).status, 400);
    assert.equal((await call(app, 'folders.create', ada.cookie, { name: 'x'.repeat(81) })).status, 400);
    assert.equal((await call(app, 'folders.create', ada.cookie, { name: 7 })).status, 400);
    const other = (await call<LibraryFolder>(app, 'folders.create', ada.cookie, { name: 'Archive' })).json;
    assert.deepEqual((await call<LibraryFoldersResponse>(app, 'folders', ada.cookie)).json.folders.map((f) => f.name), ['Archive', 'Client work']);

    // Every artifact says its folder: none at first.
    assert.deepEqual((await list(app, ada.cookie)).map((v) => v.folder), [null, null]);
    const moved = await call<ArtifactView>(app, 'artifacts.update', ada.cookie, { id: a.id, folder: made.json.id });
    assert.equal(moved.status, 200);
    assert.deepEqual(moved.json.folder, { id: made.json.id, name: 'Client work' });
    await call(app, 'artifacts.update', ada.cookie, { id: b.id, folder: other.id });
    assert.equal((await call(app, 'artifacts.update', ada.cookie, { id: b.id, folder: 5 })).status, 400);
    assert.equal((await call(app, 'artifacts.update', ada.cookie, { id: b.id, folder: 'fld_nope' })).status, 404);
    const byId = new Map((await list(app, ada.cookie)).map((v) => [v.id, v.folder]));
    assert.deepEqual(byId.get(a.id), { id: made.json.id, name: 'Client work' });
    assert.deepEqual(byId.get(b.id), { id: other.id, name: 'Archive' });
    // One artifact's view (the Shell's) says it too.
    assert.deepEqual((await call<ArtifactView>(app, `artifact?id=${a.id}`, ada.cookie)).json.folder, { id: made.json.id, name: 'Client work' });

    const renamed = await call<LibraryFolder>(app, 'folders.rename', ada.cookie, { id: made.json.id, name: 'Clients' });
    assert.equal(renamed.json.name, 'Clients');
    assert.equal((await call(app, 'folders.rename', ada.cookie, { id: made.json.id, name: 'Archive' })).status, 409);
    assert.deepEqual((await list(app, ada.cookie)).find((v) => v.id === a.id)?.folder, { id: made.json.id, name: 'Clients' });

    // Out of a folder.
    assert.equal((await call<ArtifactView>(app, 'artifacts.update', ada.cookie, { id: b.id, folder: null })).json.folder, null);

    // Deleting the folder leaves its artifact where it was, in none.
    assert.deepEqual((await call(app, 'folders.delete', ada.cookie, { id: made.json.id })).json, { deleted: made.json.id });
    const after = await list(app, ada.cookie);
    assert.equal(after.length, 2);
    assert.deepEqual(after.map((v) => v.folder), [null, null]);
    assert.ok(await app.catalog.getArtifact(a.id));
    assert.equal((await call(app, 'folders.delete', ada.cookie, { id: made.json.id })).status, 404);
  } finally {
    await app.close();
  }
});

test('folders: site-wide; sign-in needed; owner and editors move, viewers do not', async () => {
  const app = await makeApp({ env: { OA_LINK_MAX_ROLE: 'editor' } });
  try {
    const ada = await app.person('Ada');
    const bob = await app.person('Bob');
    const board = await app.artifact(ada.user, { title: 'Board' });
    const deck = await app.artifact(ada.user, { title: 'Deck' });
    await app.catalog.upsertGrant({ artifactId: board.id, subjectKind: 'user', subject: bob.user.id, role: 'viewer', createdBy: ada.user.id });
    await app.catalog.upsertGrant({ artifactId: deck.id, subjectKind: 'user', subject: bob.user.id, role: 'editor', createdBy: ada.user.id });
    const shared = (await call<LibraryFolder>(app, 'folders.create', ada.cookie, { name: 'Shared' })).json;

    // Signed out: 401 everywhere.
    assert.equal((await call(app, 'folders', undefined)).status, 401);
    assert.equal((await call(app, 'folders.create', undefined, { name: 'X' })).status, 401);
    assert.equal((await call(app, 'folders.rename', undefined, { id: shared.id, name: 'X' })).status, 401);
    assert.equal((await call(app, 'folders.delete', undefined, { id: shared.id })).status, 401);

    // Bob sees Ada's folder, and the name is taken for him too.
    assert.deepEqual((await call<LibraryFoldersResponse>(app, 'folders', bob.cookie)).json.folders.map((f) => f.id), [shared.id]);
    assert.equal((await call(app, 'folders.create', bob.cookie, { name: 'Shared' })).status, 409);

    // A viewer may not file an artifact; an editor may, and the owner sees it.
    assert.equal((await call(app, 'artifacts.update', bob.cookie, { id: board.id, folder: shared.id })).status, 403);
    assert.equal((await call(app, 'artifacts.update', bob.cookie, { id: deck.id, folder: shared.id })).status, 200);
    const adaList = new Map((await list(app, ada.cookie)).map((v) => [v.id, v.folder]));
    assert.deepEqual(adaList.get(deck.id), { id: shared.id, name: 'Shared' });
    assert.equal(adaList.get(board.id), null);
    assert.deepEqual((await list(app, bob.cookie)).find((v) => v.id === deck.id)?.folder, { id: shared.id, name: 'Shared' });

    // Any member renames and deletes a site folder; the artifacts stay.
    assert.equal((await call<LibraryFolder>(app, 'folders.rename', bob.cookie, { id: shared.id, name: 'Team' })).json.name, 'Team');
    assert.deepEqual((await list(app, ada.cookie)).find((v) => v.id === deck.id)?.folder, { id: shared.id, name: 'Team' });
    assert.equal((await call(app, 'folders.delete', bob.cookie, { id: shared.id })).status, 200);
    assert.equal((await list(app, ada.cookie)).length, 2);
    assert.equal((await list(app, ada.cookie)).find((v) => v.id === deck.id)?.folder, null);

    // Each change is in the audit log.
    const actions = (await app.catalog.listAudit({ limit: 50 })).map((r) => r.action);
    for (const action of ['folder.create', 'artifact.folder', 'folder.rename', 'folder.delete']) assert.ok(actions.includes(action), action);

    // A write from another origin is refused, as every write.
    const cross = await app.fetch('/api/open-artifact.folders.create', { cookie: ada.cookie, body: { name: 'Evil' }, origin: 'https://evil.example' });
    assert.equal(cross.status, 403);
  } finally {
    await app.close();
  }
});
