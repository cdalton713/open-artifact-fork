import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeApp } from './app-fixture.ts';

const path = '/api/open-artifacts.folders.default';
const top = { folderId: null, unavailable: false, suggestedFolderIds: [] };

test('only the person can set their default, and only to a folder that takes their work', async (t) => {
  const app = await makeApp();
  t.after(() => app.close());
  const ann = await app.person('Ann');
  const bob = await app.person('Bob');
  const { id } = await app.catalog.createFolder({ name: 'Drafts', createdBy: ann.user.id });
  const set = (cookie: string, folderId: string | null) => app.fetch(path, { cookie, body: { folderId } });
  assert.equal((await app.fetch(path)).status, 401);
  assert.equal((await app.fetch(path, { body: { folderId: id } })).status, 401);
  for (const body of [{}, { folderId: '' }, { folderId: 1 }, { folderId: id, userId: bob.user.id }]) {
    assert.equal((await app.fetch(path, { cookie: ann.cookie, body })).status, 400);
  }
  assert.equal((await app.fetch(path, { cookie: ann.cookie, origin: 'https://elsewhere.example', body: { folderId: id } })).status, 403);
  assert.equal((await set(bob.cookie, id)).status, 404);
  assert.equal((await set(bob.cookie, 'fld_0000000000')).status, 404);
  assert.deepEqual(await (await set(ann.cookie, id)).json(), { ...top, folderId: id });
  assert.equal(await app.catalog.defaultFolderId(ann.user.id), id);
  assert.equal(await app.catalog.defaultFolderId(bob.user.id), null);
  await app.catalog.upsertFolderGrant({ folderId: id, subjectKind: 'user', subject: bob.user.id, role: 'viewer', createdBy: ann.user.id });
  assert.equal((await set(bob.cookie, id)).status, 409);
  assert.equal((await set(ann.cookie, null)).status, 200);
  assert.equal(await app.catalog.defaultFolderId(ann.user.id), null);
  await set(ann.cookie, id);
  await app.catalog.deleteFolder(id);
  assert.equal(await app.catalog.defaultFolderId(ann.user.id), null);
});

test('a mapped group suggests an accessible folder, never files by itself or overrides a personal choice', async (t) => {
  const app = await makeApp();
  t.after(() => app.close());
  const admin = await app.person('Ann');
  const { user, cookie } = await app.person('Bo');
  const group = 'plugin:teams:设计';
  const other = 'plugin:teams:ops';
  await app.catalog.setUserGroups(user.id, 'plugin:teams', [group, other]);
  const parent = await app.catalog.createFolder({ name: 'Group', createdBy: admin.user.id });
  const child = await app.catalog.createFolder({ name: 'Plans', parentId: parent.id, createdBy: admin.user.id });
  const extra = await app.catalog.createFolder({ name: 'Second', createdBy: admin.user.id });
  const get = async () => (await app.fetch(path, { cookie })).json();
  const share = async (id: string, name: string, role: string | null) => {
    const response = await app.fetch('/api/open-artifacts.folder.share', { cookie: admin.cookie, body: { id, members: { ['group:' + name]: role } } });
    assert.equal(response.status, 200, await response.text());
  };
  app.config.groupFolders = { [group]: child.id, [other]: extra.id, 'oidc:corp:设计': parent.id };
  assert.deepEqual(await get(), top);
  await share(parent.id, group, 'editor');
  await share(extra.id, other, 'viewer');
  assert.deepEqual(await get(), { ...top, suggestedFolderIds: [child.id] });
  assert.equal(await app.catalog.defaultFolderId(user.id), null);
  await share(extra.id, other, 'editor');
  assert.deepEqual(await get(), { ...top, suggestedFolderIds: [child.id, extra.id] });
  app.config.sharePeople = ['email'];
  assert.deepEqual(await get(), top);
  app.config.sharePeople = ['group'];
  assert.equal((await app.fetch(path, { cookie, body: { folderId: child.id } })).status, 200);
  const imported = await app.fetch('/api/open-artifacts.artifacts.import?useDefaultFolder=1', {
    cookie, headers: { 'content-type': 'application/zip' }, body: JSON.stringify({ type: 'whiteboard', title: 'A new plan' }),
  });
  assert.equal(imported.status, 201);
  assert.equal(((await imported.json()) as { folderId: string }).folderId, child.id);
  app.config.groupFolders = { [other]: extra.id };
  assert.deepEqual(await get(), { ...top, folderId: child.id });
  await share(parent.id, group, null);
  assert.deepEqual(await get(), { ...top, unavailable: true }, 'no name or id of an inaccessible folder');
  assert.equal((await app.fetch(path, { cookie, body: { folderId: null } })).status, 200);
  assert.deepEqual(await get(), top, 'a saved top level wins over any suggestion');
});
