/**
 * What folders cost a list: the artifact list and the folder list each run the same number of catalog statements for
 * one folder as for 25, one level deep as eight, with the roles the per-artifact lookup (`AccessCache`) gives.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ArtifactView } from '@openartifactsai/protocol';
import { loadPrincipal } from '../src/core/authz/access.ts';
import { folderViews } from '../src/core/authz/folders.ts';
import type { UserRecord } from '../src/core/types.ts';
import { makeApp, type TestApp } from './app-fixture.ts';

/** Counts the catalog's statements (a batch counts once, as one D1 call). */
function countQueries(app: TestApp): () => number {
  const driver = app.catalog.driver as unknown as Record<'all' | 'get' | 'run' | 'batch', (...args: unknown[]) => Promise<unknown>>;
  let count = 0;
  for (const name of ['all', 'get', 'run', 'batch'] as const) {
    const original = driver[name].bind(driver);
    driver[name] = (...args: unknown[]) => {
      count++;
      return original(...args);
    };
  }
  return () => count;
}

async function cost<T>(queries: () => number, run: () => Promise<T>): Promise<{ cost: number; value: T }> {
  const before = queries();
  const value = await run();
  return { cost: queries() - before, value };
}

async function artifacts(app: TestApp, cookie: string, folder?: string): Promise<ArtifactView[]> {
  const response = await app.fetch(`/api/open-artifacts.artifacts${folder ? `?folder=${folder}` : ''}`, { cookie });
  assert.equal(response.status, 200, await response.clone().text());
  return ((await response.json()) as { artifacts: ArtifactView[] }).artifacts;
}

/** The folder list as a site's `GET folders` reads it: the folders with what roles need, and the owners' names. */
async function folders(app: TestApp, user: UserRecord) {
  const principal = (await loadPrincipal(app.catalog, app.config, { kind: 'user', id: user.id }))!;
  const listed = await app.catalog.listFoldersWithAccess({ id: user.id, email: user.email, emailVerified: user.emailVerified });
  const owners = await app.catalog.getUsers(listed.folders.map((folder) => folder.ownerUser));
  return folderViews(principal, listed, owners, app.config);
}

test('the artifact and folder lists cost the same for 1 folder and 25, 1 level and 8, with the roles AccessCache gives', async () => {
  const app = await makeApp({ env: { OA_LINK_MAX_ROLE: 'editor' } });
  try {
    const ada = await app.person('Ada');
    const bob = await app.person('Bob');
    const queries = countQueries(app);

    // One folder of Ada's, shared with Bob, holding one artifact.
    const solo = await app.catalog.createFolder({ name: 'Solo', createdBy: ada.user.id });
    await app.catalog.upsertFolderGrant({ folderId: solo.id, subjectKind: 'user', subject: bob.user.id, role: 'viewer', createdBy: ada.user.id });
    const first = await app.artifact(ada.user, { title: 'In Solo' });
    await app.catalog.moveArtifactToFolder(first.id, solo.id);

    const one = {
      bobInSolo: await cost(queries, () => artifacts(app, bob.cookie, solo.id)),
      bobArtifacts: await cost(queries, () => artifacts(app, bob.cookie)),
      adaArtifacts: await cost(queries, () => artifacts(app, ada.cookie)),
      bobFolders: await cost(queries, () => folders(app, bob.user)),
      adaFolders: await cost(queries, () => folders(app, ada.user)),
    };
    assert.deepEqual(one.bobInSolo.value, one.bobArtifacts.value);
    assert.equal(one.bobInSolo.cost, one.bobArtifacts.cost);
    assert.equal(one.bobArtifacts.value.length, 1);
    assert.equal(one.bobFolders.value.length, 1);
    assert.ok(one.bobArtifacts.cost <= 10, `an artifact list costs ${one.bobArtifacts.cost} queries`);

    // 24 more folders: a chain eight levels deep and folders beside it, shared every way (a share high up, a share
    // low down, an expired one, a link Bob opened), and an artifact in each.
    const chain = [solo];
    for (let level = 2; level <= 8; level++) chain.push(await app.catalog.createFolder({ name: `Level ${level}`, parentId: chain.at(-1)!.id, createdBy: ada.user.id }));
    const beside = [];
    for (let i = 0; i < 17; i++) beside.push(await app.catalog.createFolder({ name: `Beside ${i}`, parentId: i % 2 ? chain[i % 7]!.id : null, createdBy: ada.user.id }));
    await app.catalog.upsertFolderGrant({ folderId: chain[5]!.id, subjectKind: 'user', subject: bob.user.id, role: 'editor', createdBy: ada.user.id });
    await app.catalog.upsertFolderGrant({ folderId: beside[0]!.id, subjectKind: 'email', subject: 'bob@example.com', role: 'commenter', createdBy: ada.user.id });
    await app.catalog.upsertFolderGrant({ folderId: beside[2]!.id, subjectKind: 'user', subject: bob.user.id, role: 'editor', createdBy: ada.user.id, expiresAt: '2000-01-01T00:00:00.000Z' });
    await app.catalog.setFolderGeneralAccess(beside[6]!.id, 'link');
    const { link } = await app.catalog.createFolderLink(beside[6]!.id, 'editor');
    await app.catalog.joinFolderGuest(link.id, bob.user.id);
    const all = [...chain, ...beside];
    assert.equal(all.length, 25);
    for (const [i, folder] of all.entries()) {
      if (i === 0) continue;
      const artifact = await app.artifact(i % 3 ? ada.user : bob.user, { title: `In ${folder.name}` });
      await app.catalog.moveArtifactToFolder(artifact.id, folder.id);
    }

    const many = {
      bobInSolo: await cost(queries, () => artifacts(app, bob.cookie, solo.id)),
      bobArtifacts: await cost(queries, () => artifacts(app, bob.cookie)),
      adaArtifacts: await cost(queries, () => artifacts(app, ada.cookie)),
      bobFolders: await cost(queries, () => folders(app, bob.user)),
      adaFolders: await cost(queries, () => folders(app, ada.user)),
    };
    for (const key of Object.keys(one) as (keyof typeof one)[]) assert.equal(many[key].cost, one[key].cost, `${key}: ${one[key].cost} for one folder, ${many[key].cost} for 25`);
    assert.equal(many.bobInSolo.value.length, 16, 'eight levels plus eight side branches inside Solo');
    assert.equal(many.adaFolders.value.length, 25);
    assert.equal(many.adaArtifacts.value.length, 25);
    // Bob: the eight levels (Solo shared with him), what is beside them inside those, Beside 0, Beside 6 (his link).
    const bobsFolders = new Set(many.bobFolders.value.map((f) => f.name));
    assert.ok(bobsFolders.has('Level 8') && bobsFolders.has('Beside 0') && bobsFolders.has('Beside 6') && !bobsFolders.has('Beside 2'), [...bobsFolders].join(', '));
    assert.equal(many.bobFolders.value.find((f) => f.name === 'Level 8')?.role, 'editor');
    assert.equal(many.bobFolders.value.find((f) => f.name === 'Level 2')?.role, 'viewer');

    // Every role in both lists is the one the per-artifact lookup gives.
    for (const [person, list] of [[ada, many.adaArtifacts.value], [bob, many.bobArtifacts.value]] as const) {
      for (const view of list) {
        const access = await app.ctx.access.role(view.id, { kind: 'user', id: person.user.id });
        assert.equal(view.role, access?.role, `${person.user.name}: ${view.title}`);
      }
    }
    assert.equal(many.adaArtifacts.value.filter((v) => v.role === 'editor').length, 8, "Ada edits Bob's artifacts in her folders");
    assert.equal(many.bobArtifacts.value.find((v) => v.title === 'In Beside 6')?.role, 'editor', 'through the link he opened');
    assert.equal(many.bobArtifacts.value.some((v) => v.title === 'In Beside 2'), false, 'an expired share gives nothing');
  } finally {
    await app.close();
  }
});
