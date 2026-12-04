/**
 * Library folders (this fork, FORK.md): each person's own flat folders on the site, their routes beside the Library's
 * (`folders`, `folders.create|rename|delete`), moving an artifact with `artifacts.update`'s `folder`, and the folder in
 * the artifact list. Signed in only, writes from the app origin only, another person's folder answers as none.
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

test("folders: sign-in needed, another person's folders refused, filing is per person", async () => {
  const app = await makeApp({ env: { OA_LINK_MAX_ROLE: 'editor' } });
  try {
    const ada = await app.person('Ada');
    const bob = await app.person('Bob');
    const board = await app.artifact(ada.user, { title: 'Board' });
    await app.catalog.upsertGrant({ artifactId: board.id, subjectKind: 'user', subject: bob.user.id, role: 'viewer', createdBy: ada.user.id });
    const hers = (await call<LibraryFolder>(app, 'folders.create', ada.cookie, { name: 'Hers' })).json;

    // Signed out: 401 everywhere.
    assert.equal((await call(app, 'folders', undefined)).status, 401);
    assert.equal((await call(app, 'folders.create', undefined, { name: 'X' })).status, 401);
    assert.equal((await call(app, 'folders.rename', undefined, { id: hers.id, name: 'X' })).status, 401);
    assert.equal((await call(app, 'folders.delete', undefined, { id: hers.id })).status, 401);

    // Bob neither sees, renames, deletes nor files into Ada's folder.
    assert.deepEqual((await call<LibraryFoldersResponse>(app, 'folders', bob.cookie)).json.folders, []);
    assert.equal((await call(app, 'folders.rename', bob.cookie, { id: hers.id, name: 'Mine' })).status, 404);
    assert.equal((await call(app, 'folders.delete', bob.cookie, { id: hers.id })).status, 404);
    assert.equal((await call(app, 'artifacts.update', bob.cookie, { id: board.id, folder: hers.id })).status, 404);
    assert.equal((await app.catalog.getFolder(hers.id))?.name, 'Hers');

    // A viewer files a shared artifact in their own folder; the owner's list is unchanged.
    const his = (await call<LibraryFolder>(app, 'folders.create', bob.cookie, { name: 'Hers' })).json;
    assert.equal((await call(app, 'artifacts.update', bob.cookie, { id: board.id, folder: his.id })).status, 200);
    assert.deepEqual((await list(app, bob.cookie))[0]?.folder, { id: his.id, name: 'Hers' });
    assert.equal((await list(app, ada.cookie))[0]?.folder, null);

    // A write from another origin is refused, as every write.
    const cross = await app.fetch('/api/open-artifact.folders.create', { cookie: ada.cookie, body: { name: 'Evil' }, origin: 'https://evil.example' });
    assert.equal(cross.status, 403);
  } finally {
    await app.close();
  }
});
