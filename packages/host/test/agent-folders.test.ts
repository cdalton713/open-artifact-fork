/**
 * Agents and the site's library folders (this fork, FORK.md): the Artifact tool's `folder` action on `/mcp`, and the
 * Link API's `folders` route that a person's computer calls. Both run the same folder operations as the library page.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LINK_API_PREFIX, LINK_FOLDERS_ROUTE, type LibraryFolder } from '@open-artifact/protocol';
import { makeLinkHost } from './link-fixture.ts';
import { makeMcpHost } from './mcp-fixture.ts';

const urlOf = (id: string): string => `open-artifact://artifact/${id}`;
const codeOf = (result: Record<string, unknown>): string | undefined => (result.error as { code?: string } | undefined)?.code;

test('MCP: an agent lists, makes, renames and deletes folders, and moves what it may edit', async (t) => {
  const host = await makeMcpHost();
  t.after(() => host.close());
  const ada = await host.person('Ada');
  const bo = await host.person('Bo');
  const adaToken = (await host.connect(ada.cookie)).access_token;
  const mine = await host.artifact(ada.user, undefined, { title: 'Mine' });
  const viewed = await host.artifact(bo.user, undefined, { title: 'Viewed' });
  await host.catalog.upsertGrant({ artifactId: viewed.id, subjectKind: 'user', subject: ada.user.id, role: 'viewer', createdBy: bo.user.id });

  const made = await host.tool(adaToken, 'Artifact', { action: 'folder', op: 'create', name: 'Reports' });
  const folder = made.folder as LibraryFolder;
  assert.equal(folder.name, 'Reports');
  assert.equal(codeOf(await host.tool(adaToken, 'Artifact', { action: 'folder', op: 'create', name: 'Reports' })), 'conflict');
  assert.deepEqual(((await host.tool(adaToken, 'Artifact', { action: 'folder', op: 'list' })).folders as LibraryFolder[]).map((f) => f.name), ['Reports']);

  // Move by name; a viewer's artifact is refused.
  const moved = await host.tool(adaToken, 'Artifact', { action: 'folder', op: 'move', url: urlOf(mine.id), folder: 'Reports' });
  assert.deepEqual(moved, { url: urlOf(mine.id), folder: { id: folder.id, name: 'Reports' } });
  assert.equal(codeOf(await host.tool(adaToken, 'Artifact', { action: 'folder', op: 'move', url: urlOf(viewed.id), folder: 'Reports' })), 'not_granted');
  // `create` makes a missing folder first.
  const created = await host.tool(adaToken, 'Artifact', { action: 'folder', op: 'move', url: urlOf(mine.id), folder: 'Q4', create: true });
  assert.equal((created.folder as { name: string }).name, 'Q4');
  assert.equal(codeOf(await host.tool(adaToken, 'Artifact', { action: 'folder', op: 'move', url: urlOf(mine.id), folder: 'Nope' })), 'not_found');

  assert.equal(((await host.tool(adaToken, 'Artifact', { action: 'folder', op: 'rename', folder: 'Reports', name: 'Archive' })).folder as LibraryFolder).name, 'Archive');
  const q4 = (await host.catalog.folderNamed('Q4'))!;
  assert.deepEqual(await host.tool(adaToken, 'Artifact', { action: 'folder', op: 'delete', folder: q4.id }), { deleted: q4.id });
  assert.equal(await host.catalog.folderOf(mine.id), null, 'deleting the folder leaves the artifact in none');
  assert.ok(await host.catalog.getArtifact(mine.id));
  // Out of a folder with "".
  await host.tool(adaToken, 'Artifact', { action: 'folder', op: 'move', url: urlOf(mine.id), folder: 'Archive' });
  assert.deepEqual(await host.tool(adaToken, 'Artifact', { action: 'folder', op: 'move', url: urlOf(mine.id), folder: '' }), { url: urlOf(mine.id), folder: null });
  assert.equal(codeOf(await host.tool(adaToken, 'Artifact', { action: 'folder', op: 'nope' })), 'invalid_argument');
});

test('Link: the person\'s computer manages folders and files its own artifacts', async (t) => {
  const host = await makeLinkHost();
  t.after(() => host.close());
  const { user: ada } = await host.person('Ada');
  const { user: bob } = await host.person('Bob');
  const token = await host.token(ada);
  const mine = await host.artifact(ada);
  const bobs = await host.artifact(bob);
  const call = async (body: unknown): Promise<{ status: number; json: Record<string, unknown> }> => {
    const response = await host.call(LINK_FOLDERS_ROUTE, token.access, body);
    return { status: response.status, json: (await response.json()) as Record<string, unknown> };
  };

  // A Link token is needed.
  assert.equal((await host.fetch(`${LINK_API_PREFIX}${LINK_FOLDERS_ROUTE}`, { method: 'POST', body: { op: 'list' } })).status, 401);

  const made = await call({ op: 'create', name: 'Published' });
  assert.equal(made.status, 200);
  const id = (made.json.folder as LibraryFolder).id;
  assert.deepEqual(await call({ op: 'move', id: mine.id, folder: 'Published' }), { status: 200, json: { id: mine.id, folder: { id, name: 'Published' } } });
  assert.equal((await call({ op: 'move', id: bobs.id, folder: 'Published' })).status, 404, "another person's artifact");
  assert.equal(((await call({ op: 'list' })).json.folders as LibraryFolder[]).length, 1);
  assert.equal(((await call({ op: 'rename', folder: id, name: 'Live' })).json.folder as LibraryFolder).name, 'Live');
  assert.deepEqual((await call({ op: 'delete', folder: 'Live' })).json, { deleted: id });
  assert.equal(await host.catalog.folderOf(mine.id), null);
  assert.equal((await call({ op: 'move', id: mine.id })).status, 400, 'folder is needed (null for none)');
});
