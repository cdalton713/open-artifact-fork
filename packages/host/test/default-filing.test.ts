import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LINK_API_PREFIX, type ArtifactView } from '@openartifactsai/protocol';
import { makeApp } from './app-fixture.ts';
import { makeLinkHost } from './link-fixture.ts';
import { makeMcpHost } from './mcp-fixture.ts';

const archive = { body: JSON.stringify({ title: 'New' }), headers: { 'content-type': 'application/zip' } };

test('site uploads use the owner’s chosen folder and its current sharing only when requested', async (t) => {
  const app = await makeApp();
  t.after(() => app.close());
  const ada = await app.person('Ada');
  const bo = await app.person('Bo');
  const upload = async (cookie: string, query = '?useDefaultFolder=1'): Promise<ArtifactView> => {
    const response = await app.fetch('/api/open-artifacts.artifacts.import' + query, { cookie, ...archive });
    assert.equal(response.status, 201);
    return await response.json() as ArtifactView;
  };
  const team = await app.catalog.createFolder({ name: 'Team', createdBy: bo.user.id });
  const plans = await app.catalog.createFolder({ name: 'Plans', createdBy: bo.user.id, parentId: team.id });
  const group = 'plugin:staff:design';
  await app.catalog.setUserGroups(ada.user.id, 'plugin:staff', [group]);
  await app.catalog.upsertFolderGrant({ folderId: team.id, subjectKind: 'group', subject: group, role: 'editor', createdBy: bo.user.id });
  await app.catalog.setDefaultFolderId(ada.user.id, plans.id);
  assert.equal((await upload(ada.cookie, '')).folderId, null, 'an upload with its own destination starts at the top');
  assert.equal((await upload(bo.cookie)).folderId, null, 'each person has their own choice');
  const first = await upload(ada.cookie);
  assert.equal(first.folderId, plans.id);
  assert.equal((await app.catalog.getArtifact(first.id))?.ownerUser, ada.user.id);
  assert.equal((await app.ctx.access.role(first.id, { kind: 'user', id: bo.user.id }))?.role, 'editor');
  assert.ok(app.heard['access-changed'].some((e) => e.id === first.id));
  const audit = (await app.catalog.listAudit()).find((row) => row.action === 'folder.move' && row.artifactId === first.id);
  assert.equal(audit?.actorId, ada.user.id);
  assert.equal((audit?.detail as { via: string })?.via, 'site');

  const cy = await app.person('Cy');
  await app.catalog.upsertFolderGrant({ folderId: team.id, subjectKind: 'user', subject: cy.user.id, role: 'viewer', createdBy: bo.user.id });
  const second = await upload(ada.cookie);
  assert.equal((await app.ctx.access.role(second.id, { kind: 'user', id: cy.user.id }))?.role, 'viewer');
  await app.catalog.setUserGroups(ada.user.id, 'plugin:staff', []);
  assert.equal((await upload(ada.cookie)).folderId, null, 'lost the group that allowed adding');
  await app.catalog.upsertFolderGrant({ folderId: team.id, subjectKind: 'user', subject: ada.user.id, role: 'viewer', createdBy: bo.user.id });
  assert.equal((await upload(ada.cookie)).folderId, null, 'viewers cannot add');
  await app.catalog.deleteFolder(plans.id, { contents: 'up' });
  assert.equal((await upload(ada.cookie)).folderId, null, 'the destination was deleted');
});

test('a denied default move keeps the upload at the top without granting folder access', async (t) => {
  const asked: string[] = [];
  const app = await makeApp({ plugins: [{ plugin: {
    id: 'no-default-sharing', apiVersion: 1,
    guard({ action, detail }: { action: string; detail: { via: string } }) {
      if (action === 'folder.move') {
        asked.push(detail.via);
        return { deny: 'No automatic sharing.' };
      }
    },
  } }] });
  t.after(() => app.close());
  const ada = await app.person('Ada');
  const bo = await app.person('Bo');
  const team = await app.catalog.createFolder({ name: 'Team', createdBy: ada.user.id });
  await app.catalog.setDefaultFolderId(ada.user.id, team.id);
  await app.catalog.upsertFolderGrant({ folderId: team.id, subjectKind: 'user', subject: bo.user.id, role: 'viewer', createdBy: ada.user.id });
  const response = await app.fetch('/api/open-artifacts.artifacts.import?useDefaultFolder=1', { cookie: ada.cookie, ...archive });
  assert.equal(response.status, 201);
  const made = await response.json() as ArtifactView;
  assert.deepEqual(asked, ['site']);
  assert.equal(made.folderId, null);
  assert.equal(await app.ctx.access.role(made.id, { kind: 'user', id: bo.user.id }), null);
  assert.ok(!(await app.catalog.listAudit()).some((row) => row.action === 'folder.move'));
});

test('a choice, permission or token changed during a default move takes effect before filing', async (t) => {
  let duringMove: (id: string) => Promise<unknown>;
  const host = await makeLinkHost({
    share: { connected: () => [] },
    plugins: [{ plugin: {
      id: 'check-filing', apiVersion: 1,
      async guard({ action, detail }: { action: string; detail: { id: string } }) {
        if (action === 'folder.move') await duringMove(detail.id);
      },
    } }],
  });
  t.after(() => host.close());
  const { user } = await host.person('Ada');
  const owner = await host.person('Bo');
  const team = await host.catalog.createFolder({ name: 'Team', createdBy: owner.user.id });
  const drafts = await host.catalog.createFolder({ name: 'Drafts', createdBy: user.id });
  const token = await host.token(user, ['link', 'share']);
  const send = async (id: string) => {
    await host.catalog.upsertFolderGrant({ folderId: team.id, subjectKind: 'user', subject: user.id, role: 'editor', createdBy: owner.user.id });
    await host.catalog.setDefaultFolderId(user.id, team.id);
    const result = await host.fetch(`${LINK_API_PREFIX}import?id=${id}&useDefaultFolder=1`, { token: token.access, ...archive });
    assert.equal(result.status, 201);
    return host.catalog.artifactFolderId(id);
  };
  duringMove = () => host.catalog.setDefaultFolderId(user.id, null);
  assert.equal(await send('art_concurrent01'), null);
  duringMove = (id) => host.catalog.moveArtifactToFolder(id, drafts.id);
  assert.equal(await send('art_concurrent02'), drafts.id, 'a manual move wins');
  duringMove = () => host.catalog.removeFolderGrant(team.id, 'user', user.id);
  assert.equal(await send('art_concurrent03'), null);
  duringMove = () => host.catalog.revokeAgentToken(token.id);
  assert.equal(await send('art_concurrent04'), null);
  assert.ok(!(await host.catalog.listAudit()).some((row) => row.action === 'folder.move'));
});

test('Link uses the default only for first individual publishes from a computer with sharing permission', async (t) => {
  const host = await makeLinkHost({ share: { connected: () => [] } });
  t.after(() => host.close());
  const { user } = await host.person('Ada');
  const other = await host.person('Bo');
  const team = await host.catalog.createFolder({ name: 'Team', createdBy: user.id });
  await host.catalog.upsertFolderGrant({ folderId: team.id, subjectKind: 'user', subject: other.user.id, role: 'viewer', createdBy: user.id });
  await host.catalog.setDefaultFolderId(user.id, team.id);
  const token = await host.token(user, ['link', 'share']);
  const old = await host.token(user, ['link']);
  const send = async (id: string, query = '&useDefaultFolder=1', access = token.access) => {
    const result = await host.fetch(`${LINK_API_PREFIX}import?id=${id}${query}`, { token: access, ...archive });
    assert.equal(result.status, 201);
    return host.catalog.artifactFolderId(id);
  };
  assert.equal(await send('art_publish0001'), team.id);
  assert.equal(await send('art_publish0002', ''), null, 'whole folders and earlier clients file separately');
  assert.equal(await send('art_publish0003', '&useDefaultFolder=1', old.access), null);
  assert.equal((await host.call('unpublish', token.access, { id: 'art_publish0001' })).status, 200);
  assert.equal(await send('art_publish0001'), null, 'republishing starts over without sharing');
  const moves = (await host.catalog.listAudit()).filter((row) => row.action === 'folder.move');
  assert.deepEqual(moves.map((row) => [row.actorId, (row.detail as { via: string }).via]), [[token.id, 'link']]);
});

test('site MCP applies the saved default only on create without a destination, never as a general sharing permission', async (t) => {
  const host = await makeMcpHost();
  t.after(() => host.close());
  const ada = await host.person('Ada');
  const bo = await host.person('Bo');
  const team = await host.catalog.createFolder({ name: 'Team', createdBy: ada.user.id });
  const drafts = await host.catalog.createFolder({ name: 'Drafts', createdBy: ada.user.id });
  await host.catalog.setDefaultFolderId(ada.user.id, team.id);
  await host.catalog.upsertFolderGrant({ folderId: team.id, subjectKind: 'user', subject: bo.user.id, role: 'viewer', createdBy: ada.user.id });
  const read = await host.connect(ada.cookie, { scope: 'artifacts.read' });
  const write = await host.connect(ada.cookie, { scope: 'artifacts.write' });
  const create = { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title: 'Plans' };
  const refused = await host.tool(read.access_token, 'Artifact', create);
  assert.equal((refused.error as { code: string }).code, 'not_granted');
  const call = (args: Record<string, unknown>) => host.tool(write.access_token, 'Artifact', args);
  for (const [fields, expected] of [[{}, team.id], [{ library_folder: 'top' }, null], [{ library_folder: drafts.id }, drafts.id]] as const) {
    const made = await call({ ...create, ...fields });
    assert.equal(made.error, undefined, JSON.stringify(made));
    const id = String(made.url).split('/').at(-1)!;
    assert.equal(await host.catalog.artifactFolderId(id), expected);
    if (!expected) {
      const moved = await call({ action: 'move', url: made.url, library_folder: team.id });
      assert.equal((moved.error as { code: string }).code, 'not_granted');
      assert.equal(await host.catalog.artifactFolderId(id), null);
    }
  }
  const explicit = await call({ ...create, library_folder: team.id });
  assert.equal((explicit.error as { code: string }).code, 'not_granted');
  const moves = (await host.catalog.listAudit()).filter((row) => row.action === 'folder.move');
  assert.deepEqual(moves.map((row) => (row.detail as { via: string }).via), ['mcp']);
});
