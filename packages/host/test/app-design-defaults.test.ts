/**
 * Default design systems on the site's Library API: the one a folder names (`folders.update` with `designSystem`, who
 * may, which systems it may name, what its folder views say), the person's own and the site's
 * (`design-systems.default`: anyone for their own, only a site admin for the site's, and only a system everyone on the
 * site can open), what the artifact views and the Share view say, and a default that stops applying (the trash, moved
 * out of the folder's chain, no longer open to everyone) without anything being cleaned up.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type ArtifactView, type FolderView, type FoldersResponse, type ShareView } from '@openartifactsai/protocol';
import { makeApp, type TestApp } from './app-fixture.ts';

type Answer = { status: number; body: Record<string, unknown> };

async function call(app: TestApp, route: string, cookie: string | undefined, body?: unknown): Promise<Answer> {
  const response = await app.fetch(`/api/open-artifacts.${route}`, { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { body }) });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

function expect(answer: Answer, status: number, code?: string): Record<string, unknown> {
  assert.equal(answer.status, status, JSON.stringify(answer.body));
  if (code) assert.equal(answer.body.code, code);
  return answer.body;
}

async function create(app: TestApp, cookie: string, name: string, parentId?: string): Promise<FolderView> {
  return expect(await call(app, 'folders.create', cookie, { name, ...(parentId ? { parentId } : {}) }), 201).folder as FolderView;
}

async function folder(app: TestApp, cookie: string, id: string): Promise<FolderView> {
  const found = (expect(await call(app, 'folders', cookie), 200) as unknown as FoldersResponse).folders.find((f) => f.id === id);
  assert.ok(found, `folder ${id} is listed`);
  return found;
}

async function listed(app: TestApp, cookie: string, id: string): Promise<ArtifactView | undefined> {
  return (expect(await call(app, 'artifacts', cookie), 200).artifacts as ArtifactView[]).find((a) => a.id === id);
}

test("a folder names a design system for itself and the folders inside it, and only its owner and editors choose it", async (t) => {
  const app = await makeApp();
  t.after(() => app.close());
  const ada = await app.person('Ada');
  const bob = await app.person('Bob');
  const cy = await app.person('Cy');
  const product = await create(app, ada.cookie, 'Product');
  const team = await create(app, ada.cookie, 'Team', product.id);
  const inner = await create(app, ada.cookie, 'Inner', team.id);
  const other = await create(app, ada.cookie, 'Other');
  const system = await app.artifact(ada.user, { type: 'design-system', title: 'Product DS' });
  await app.catalog.moveArtifactToFolder(system.id, product.id);
  const elsewhere = await app.artifact(ada.user, { type: 'design-system', title: 'Other DS' });
  await app.catalog.moveArtifactToFolder(elsewhere.id, other.id);
  const notASystem = await app.artifact(ada.user, { type: 'whiteboard', title: 'Board' });
  await app.catalog.moveArtifactToFolder(notASystem.id, product.id);

  // Only one filed in the folder or above it, and only a design system.
  expect(await call(app, 'folders.update', ada.cookie, { id: team.id, designSystem: elsewhere.id }), 400, 'design_system_invalid');
  expect(await call(app, 'folders.update', ada.cookie, { id: team.id, designSystem: notASystem.id }), 400, 'design_system_invalid');
  expect(await call(app, 'folders.update', ada.cookie, { id: product.id, designSystem: 'art_nope' }), 400, 'design_system_invalid');

  // A viewer may not; an editor may.
  expect(await call(app, 'folder.share', ada.cookie, { id: product.id, members: { [`user:${bob.user.id}`]: 'editor', [`user:${cy.user.id}`]: 'viewer' } }), 200);
  expect(await call(app, 'folders.update', cy.cookie, { id: team.id, designSystem: system.id }), 403, 'not_granted');
  const named = expect(await call(app, 'folders.update', bob.cookie, { id: team.id, designSystem: `open-artifacts://artifact/${system.id}` }), 200).folder as FolderView;
  assert.deepEqual(named.designSystem, { id: system.id, title: 'Product DS', from: team.id });

  // Inherited below, not above.
  assert.deepEqual((await folder(app, cy.cookie, inner.id)).designSystem, { id: system.id, title: 'Product DS', from: team.id });
  assert.equal((await folder(app, ada.cookie, product.id)).designSystem, undefined);

  // Cleared with null.
  const cleared = expect(await call(app, 'folders.update', ada.cookie, { id: team.id, designSystem: null }), 200).folder as FolderView;
  assert.equal(cleared.designSystem, undefined);
});

test("a folder's design system stops applying in the trash or moved out of the folder's chain, and comes back", async (t) => {
  const app = await makeApp();
  t.after(() => app.close());
  const ada = await app.person('Ada');
  const product = await create(app, ada.cookie, 'Product');
  const team = await create(app, ada.cookie, 'Team', product.id);
  const other = await create(app, ada.cookie, 'Other');
  const outer = await app.artifact(ada.user, { type: 'design-system', title: 'Outer DS' });
  await app.catalog.moveArtifactToFolder(outer.id, product.id);
  const near = await app.artifact(ada.user, { type: 'design-system', title: 'Team DS' });
  await app.catalog.moveArtifactToFolder(near.id, team.id);
  expect(await call(app, 'folders.update', ada.cookie, { id: product.id, designSystem: outer.id }), 200);
  expect(await call(app, 'folders.update', ada.cookie, { id: team.id, designSystem: near.id }), 200);
  assert.equal((await folder(app, ada.cookie, team.id)).designSystem?.id, near.id);

  // The nearest one in the trash: the one above applies.
  await app.catalog.trashArtifact(near.id);
  assert.deepEqual((await folder(app, ada.cookie, team.id)).designSystem, { id: outer.id, title: 'Outer DS', from: product.id });
  await app.catalog.restoreArtifact(near.id);
  assert.equal((await folder(app, ada.cookie, team.id)).designSystem?.id, near.id);

  // Moved out of the chain of the folder that named it: no longer that folder's.
  await app.catalog.moveArtifactToFolder(outer.id, other.id);
  assert.equal((await folder(app, ada.cookie, product.id)).designSystem, undefined);
  assert.equal((await folder(app, ada.cookie, team.id)).designSystem?.id, near.id);

  // Deleted for good: the folder no longer names it at all.
  await app.catalog.deleteArtifact(near.id);
  assert.equal((await app.catalog.getFolder(team.id))?.designSystem, null);
});

test("a person's own default is any design system they can open; the site's is an admin's, of one everyone can open", async (t) => {
  const app = await makeApp();
  t.after(() => app.close());
  const ada = await app.person('Ada', undefined, { siteRole: 'admin' });
  const bob = await app.person('Bob');
  const restricted = await app.artifact(ada.user, { type: 'design-system', title: 'Team DS' });
  const open = await app.artifact(ada.user, { type: 'design-system', title: 'Brand', generalAccess: 'public' });
  const board = await app.artifact(ada.user, { type: 'whiteboard', title: 'Board', generalAccess: 'public' });
  // Shared with Bob by name too, so his library lists it (a public artifact alone is not in anyone's list).
  expect(await call(app, 'artifact.share', ada.cookie, { id: open.id, members: { [`user:${bob.user.id}`]: 'viewer' } }), 200);

  // Bob cannot open the restricted one: as for any artifact he cannot see, it is not there.
  expect(await call(app, 'design-systems.default', bob.cookie, { id: restricted.id, level: 'you', on: true }), 404);
  expect(await call(app, 'design-systems.default', bob.cookie, { id: board.id, level: 'you', on: true }), 400, 'design_system_invalid');
  assert.deepEqual(expect(await call(app, 'design-systems.default', bob.cookie, { id: open.id, level: 'you', on: true }), 200), { you: open.id, site: null });
  assert.deepEqual((await listed(app, bob.cookie, open.id))?.designDefault, { you: true });

  // The site's: only an admin, only one everyone can open.
  expect(await call(app, 'design-systems.default', bob.cookie, { id: open.id, level: 'site', on: true }), 403, 'not_granted');
  const refused = expect(await call(app, 'design-systems.default', ada.cookie, { id: restricted.id, level: 'site', on: true }), 409, 'design_system_not_everyone');
  assert.match(String(refused.fix), /Duplicate it/);
  expect(await call(app, 'design-systems.default', ada.cookie, { id: open.id, level: 'site', on: true }), 200);
  assert.deepEqual((await listed(app, bob.cookie, open.id))?.designDefault, { you: true, site: true });
  assert.deepEqual((await listed(app, ada.cookie, open.id))?.designDefault, { site: true });

  // The Share view of a design system says so, and who may change it.
  const shareOf = async (cookie: string, id: string) => (expect(await call(app, `artifact.share?id=${id}`, cookie), 200) as unknown as ShareView).cloud;
  assert.deepEqual((await shareOf(ada.cookie, open.id))?.siteDefault, { on: true, canSet: true, everyone: true });
  assert.deepEqual((await shareOf(bob.cookie, open.id))?.siteDefault, { on: true, canSet: false, everyone: true });
  assert.deepEqual((await shareOf(ada.cookie, restricted.id))?.siteDefault, { on: false, canSet: true, everyone: false });
  assert.equal((await shareOf(ada.cookie, board.id))?.siteDefault, undefined);

  // Removing one that is not yours changes nothing.
  assert.deepEqual(expect(await call(app, 'design-systems.default', ada.cookie, { id: open.id, level: 'you', on: false }), 200), { you: null, site: open.id });
  assert.deepEqual(expect(await call(app, 'design-systems.default', bob.cookie, { id: open.id, level: 'you', on: false }), 200), { you: null, site: open.id });
  assert.deepEqual(expect(await call(app, 'design-systems.default', ada.cookie, { id: open.id, level: 'site', on: false }), 200), { you: null, site: null });
});
