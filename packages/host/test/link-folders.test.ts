/**
 * Library folders put on the site from a computer (`link.folders`, `link.folders.stop`, `link.folder.share`): only
 * with the `share` scope; a put made twice is the same folder; it changes only what it put there; stopping it makes
 * the folder its owner's alone and forgets the computer's keys; the share calls are the site's own Share panel.
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { LINK_API_PREFIX, LINK_FOLDER_ROUTES, type LinkFolderPut, type LinkFolderPutResult, type LinkHello } from '@openartifactsai/protocol';
import { appRouter, type AppCtx } from '../src/core/app/index.ts';
import type { Router } from '../src/core/http.ts';
import { linkApiRoutes } from '../src/core/link/routes.ts';
import type { LinkServices } from '../src/core/link/services.ts';
import type { ArtifactRow, UserRecord } from '../src/core/types.ts';
import { makeApp, type TestApp } from './app-fixture.ts';

type Person = { user: UserRecord; cookie: string };

/** The app origin with the Link API mounted on its router, as the Node host mounts it. */
async function makeSite(): Promise<TestApp> {
  const router: Router<AppCtx> = appRouter();
  const app = await makeApp({ router });
  const never = (): never => {
    throw new Error('not used by this test');
  };
  const services: LinkServices = {
    files: { manifest: async () => ({}), read: async () => null, write: async () => never() },
    importArchive: async () => never(),
    removeArtifact: async () => never(),
    archive: async () => never(),
    action: async () => never(),
    contentTitle: async () => undefined,
    refreshAccess: (id) => app.ctx.refreshAccess(id),
    presence: { connected: () => undefined, disconnected: () => undefined, online: () => false },
    events: app.events,
    version: '0.0.0-test',
    share: { connected: (id) => app.ctx.connected(id) },
  };
  linkApiRoutes(router, services);
  return app;
}

describe('link.folders, link.folders.stop and link.folder.share', () => {
  let app: TestApp;
  let ada: Person, bob: Person;
  let one: ArtifactRow, two: ArtifactRow, three: ArtifactRow;
  let bearer: string;

  const post = (route: string, body: unknown, token = bearer): Promise<Response> => app.fetch(`${LINK_API_PREFIX}${route}`, { body, origin: null, headers: { authorization: `Bearer ${token}` } });
  const put = async (body: LinkFolderPut, status = 200): Promise<LinkFolderPutResult> => {
    const response = await post(LINK_FOLDER_ROUTES.folders, body);
    assert.equal(response.status, status, await response.clone().text());
    return (await response.json()) as LinkFolderPutResult;
  };
  const site = async (route: string, cookie: string, body?: unknown): Promise<Response> => app.fetch(`/api/open-artifacts.${route}`, { cookie, ...(body === undefined ? {} : { body }) });
  const issue = async (user: UserRecord, scopes: string[]): Promise<string> => (await app.catalog.issueAgentToken({ userId: user.id, label: 'Ada laptop', scopes, accessTtlMs: 3600_000 })).accessToken;

  /** The computer's folder: Notes (one, home), with Drafts (two) and Old (three) in it. */
  const first: LinkFolderPut = {
    key: 'fld_local0000000001',
    name: 'Notes',
    description: 'What we wrote.',
    folders: [
      { key: 'fld_local0000000002', name: 'Drafts', parent: null },
      { key: 'fld_local0000000003', name: 'Old', parent: 'fld_local0000000002' },
    ],
    items: [],
    home: null,
    access: { general: 'link', role: 'viewer' },
  };

  beforeEach(async () => {
    app = await makeSite();
    ada = await app.person('Ada');
    bob = await app.person('Bob');
    one = await app.artifact(ada.user, { title: 'One' });
    two = await app.artifact(ada.user, { title: 'Two' });
    three = await app.artifact(ada.user, { title: 'Three' });
    bearer = await issue(ada.user, ['link', 'share']);
    first.items = [
      { artifact: one.id, folder: null },
      { artifact: two.id, folder: 'fld_local0000000002' },
      { artifact: three.id, folder: 'fld_local0000000003' },
    ];
    first.home = one.id;
  });
  afterEach(() => app.close());

  it('says features.folders, and refuses a token without the share scope on every route', async () => {
    const hello = (await (await app.fetch(`${LINK_API_PREFIX}hello`, { headers: { authorization: `Bearer ${bearer}` } })).json()) as LinkHello;
    assert.equal(hello.features?.folders, 1);
    const linkOnly = await issue(ada.user, ['link']);
    for (const [route, body] of [
      [LINK_FOLDER_ROUTES.folders, first],
      [LINK_FOLDER_ROUTES.foldersStop, { key: first.key }],
      [LINK_FOLDER_ROUTES.folderShare, { id: 'fld_0000000000nothere0000' }],
    ] as const) {
      const refused = await post(route, body, linkOnly);
      assert.equal(refused.status, 403, route);
      assert.equal(((await refused.json()) as { code: string }).code, 'scope_missing');
    }
    const read = await app.fetch(`${LINK_API_PREFIX}${LINK_FOLDER_ROUTES.folderShare}?id=fld_0000000000nothere0000`, { headers: { authorization: `Bearer ${linkOnly}` } });
    assert.equal(read.status, 403);
    assert.deepEqual(await app.catalog.listFoldersOf(ada.user.id), []);
  });

  it('makes the folder with its subfolders, artifacts, description, home page and access; again, the same folder', async () => {
    const made = await put(first, 201);
    assert.equal(made.created, true);
    assert.equal(made.folder.url, `${app.config.appOrigin}/f/${made.folder.id}`);
    const root = (await app.catalog.getFolder(made.folder.id))!;
    assert.deepEqual([root.name, root.parentId, root.description, root.homeArtifact, root.linkKey, root.generalAccess], ['Notes', null, 'What we wrote.', one.id, first.key, 'link']);
    const drafts = made.folders['fld_local0000000002']!;
    const old = made.folders['fld_local0000000003']!;
    assert.equal((await app.catalog.getFolder(drafts))?.parentId, root.id);
    assert.equal((await app.catalog.getFolder(old))?.parentId, drafts);
    assert.deepEqual(await Promise.all([one, two, three].map((row) => app.catalog.artifactFolderId(row.id))), [root.id, drafts, old]);
    // Only the viewer link is on.
    const links = await app.catalog.listFolderLinks(root.id);
    assert.deepEqual(links.filter((link) => link.enabled).map((link) => link.role), ['viewer']);
    // Audited: the put, and each move that changed who may open it (into a folder with an open link).
    assert.equal((await app.catalog.listAudit({ actionPrefix: 'link.folders' })).length, 1);
    const moves = (await app.catalog.listAudit({ actionPrefix: 'folder.move' })).map((row) => [row.actorKind, (row.detail as { via?: string }).via]);
    assert.deepEqual(moves, [['agent', 'link'], ['agent', 'link'], ['agent', 'link']]);
    assert.ok(app.heard['folders-changed'].length > 0);
    assert.ok(app.heard['access-changed'].some((e) => e.id === one.id));

    // The same call again: the same folder, nothing new.
    const again = await put(first);
    assert.equal(again.created, false);
    assert.equal(again.folder.id, root.id);
    assert.deepEqual(again.folders, made.folders);
    assert.equal((await app.catalog.listFoldersOf(ada.user.id)).length, 3);
    assert.equal((await app.catalog.listAudit({ actionPrefix: 'folder.move' })).length, 3, 'no move the second time');
  });

  it('changes only what it put there; a subfolder it no longer names goes, what it holds moving up', async () => {
    const made = await put(first, 201);
    const root = made.folder.id;
    const drafts = made.folders['fld_local0000000002']!;
    const old = made.folders['fld_local0000000003']!;
    // Bob may add to the folder; he puts his own artifact in Old and makes a folder in the root. Ada files another of hers.
    assert.equal((await site('folder.share', ada.cookie, { id: root, members: { [`user:${bob.user.id}`]: 'editor' } })).status, 200);
    const bobs = await app.artifact(bob.user, { title: 'Bob\'s' });
    await app.catalog.moveArtifactToFolder(bobs.id, old);
    const bobsFolder = await app.catalog.createFolder({ name: 'Bob made', parentId: root, createdBy: bob.user.id });
    const hers = await app.artifact(ada.user, { title: 'Hers' });
    await app.catalog.moveArtifactToFolder(hers.id, root);

    // Now: Old is gone, Drafts renamed, a new subfolder New holds Three, Two moved to the top, the home cleared.
    const second: LinkFolderPut = {
      key: first.key,
      name: 'Notes 2',
      folders: [
        { key: 'fld_local0000000002', name: 'Drafts (renamed)', parent: null },
        { key: 'fld_local0000000004', name: 'New', parent: 'fld_local0000000002' },
      ],
      items: [
        { artifact: one.id, folder: null },
        { artifact: two.id, folder: null },
        { artifact: three.id, folder: 'fld_local0000000004' },
      ],
      home: null,
      access: { general: 'restricted', role: 'viewer' },
    };
    const updated = await put(second);
    assert.equal(updated.created, false);
    const newer = updated.folders['fld_local0000000004']!;
    assert.equal(await app.catalog.getFolder(old), undefined, 'Old is gone');
    assert.equal(await app.catalog.artifactFolderId(bobs.id), drafts, "Bob's artifact moved up from Old");
    assert.deepEqual(await Promise.all([one, two, three].map((row) => app.catalog.artifactFolderId(row.id))), [root, root, newer]);
    const rootRow = (await app.catalog.getFolder(root))!;
    assert.deepEqual([rootRow.name, rootRow.description, rootRow.homeArtifact], ['Notes 2', null, null]);
    assert.equal((await app.catalog.getFolder(drafts))?.name, 'Drafts (renamed)');
    // Untouched: Bob's folder, Ada's own artifact she filed there, and the access (only applied when it made it).
    assert.equal((await app.catalog.getFolder(bobsFolder.id))?.parentId, root);
    assert.equal(await app.catalog.artifactFolderId(hers.id), root);
    assert.equal(rootRow.generalAccess, 'link');
    assert.equal((await app.catalog.listFolderGrants(root)).length, 1);
  });

  it('refuses what is not the person\'s own, a home that is not one of its items, and a key used elsewhere', async () => {
    const bobs = await app.artifact(bob.user, { title: 'Bob\'s' });
    const refused = await post(LINK_FOLDER_ROUTES.folders, { ...first, items: [...first.items, { artifact: bobs.id, folder: null }] });
    assert.equal(refused.status, 404);
    assert.deepEqual(await app.catalog.listFoldersOf(ada.user.id), [], 'nothing made');
    assert.equal((await post(LINK_FOLDER_ROUTES.folders, { ...first, home: two.id })).status, 400);
    await app.catalog.trashArtifact(three.id);
    assert.equal((await post(LINK_FOLDER_ROUTES.folders, first)).status, 404, 'one in the trash');
    await app.catalog.restoreArtifact(three.id);
    await put(first, 201);
    // Another folder of the computer may not take a subfolder key of this one.
    const other = await post(LINK_FOLDER_ROUTES.folders, { key: 'fld_local0000000009', name: 'Other', folders: [{ key: 'fld_local0000000002', name: 'Taken', parent: null }], items: [] });
    assert.equal(other.status, 409);
  });

  it('remove: an artifact it took out goes to the top level and loses the folder; others are left alone', async () => {
    const made = await put(first, 201);
    const root = made.folder.id;
    const drafts = made.folders['fld_local0000000002']!;
    assert.equal((await site('folder.share', ada.cookie, { id: root, members: { [`user:${bob.user.id}`]: 'editor' } })).status, 200);
    assert.equal((await site(`artifact?id=${two.id}`, bob.cookie)).status, 200, 'Bob opens Two through the folder');
    // Bob's own artifact in the folder, Ada's filed there on the site, and one of the computer's she moved elsewhere.
    const bobs = await app.artifact(bob.user, { title: "Bob's" });
    await app.catalog.moveArtifactToFolder(bobs.id, drafts);
    const hers = await app.artifact(ada.user, { title: 'Hers' });
    await app.catalog.moveArtifactToFolder(hers.id, root);
    const elsewhere = await app.catalog.createFolder({ name: 'Elsewhere', createdBy: ada.user.id });
    await app.catalog.moveArtifactToFolder(three.id, elsewhere.id);

    // An id in both lists is refused, and nothing moves.
    const both = await post(LINK_FOLDER_ROUTES.folders, { ...first, remove: [one.id] });
    assert.equal(both.status, 400);
    assert.equal(await app.catalog.artifactFolderId(one.id), root);

    // The computer took Two and Three out (Two was the home now); it names Bob's and an unknown id too.
    const unknown = 'art_' + '0'.repeat(20);
    const updated = await put({ ...first, home: null, items: [{ artifact: one.id, folder: null }], remove: [two.id, three.id, bobs.id, unknown] });
    assert.equal(updated.folder.id, root);
    assert.equal(await app.catalog.artifactFolderId(two.id), null, 'Two at the top level');
    assert.equal((await site(`artifact?id=${two.id}`, bob.cookie)).status, 404, 'Bob no longer opens Two');
    assert.equal(await app.catalog.artifactFolderId(three.id), elsewhere.id, 'Three, moved elsewhere on the site, stays');
    assert.equal(await app.catalog.artifactFolderId(bobs.id), drafts, "Bob's artifact stays");
    assert.equal(await app.catalog.artifactFolderId(hers.id), root, 'what she filed on the site stays');
    const audit = (await app.catalog.listAudit({ actionPrefix: 'link.folders' })).find((row) => row.action === 'link.folders' && (row.detail as { removed?: number }).removed === 1);
    assert.ok(audit, 'the put says how many it took out');
    const moves = (await app.catalog.listAudit({ actionPrefix: 'folder.move' })).filter((row) => (row.detail as { id?: string; to?: string | null }).id === two.id && (row.detail as { to?: string | null }).to === null);
    assert.equal(moves.length, 1, 'the move out is audited');
    assert.ok(app.heard['access-changed'].some((e) => e.id === two.id));
  });

  it('stop: restricted, no shares, links off, the keys forgotten; the folder and its artifacts stay', async () => {
    const made = await put(first, 201);
    const root = made.folder.id;
    assert.equal((await site('folder.share', ada.cookie, { id: root, members: { [`user:${bob.user.id}`]: 'viewer' } })).status, 200);
    assert.equal((await site(`artifact?id=${one.id}`, bob.cookie)).status, 200);
    const stopped = await post(LINK_FOLDER_ROUTES.foldersStop, { key: first.key });
    assert.equal(stopped.status, 200);
    const row = (await app.catalog.getFolder(root))!;
    assert.deepEqual([row.generalAccess, row.linkKey], ['restricted', null]);
    assert.deepEqual(await app.catalog.listFolderGrants(root), []);
    assert.deepEqual((await app.catalog.listFolderLinks(root)).filter((link) => link.enabled), []);
    assert.equal((await app.catalog.getFolder(made.folders['fld_local0000000002']!))?.linkKey, null);
    assert.equal(await app.catalog.artifactFolderId(one.id), root);
    assert.equal((await site(`artifact?id=${one.id}`, bob.cookie)).status, 404);
    assert.equal((await app.catalog.listAudit({ actionPrefix: 'link.folders.stop' })).length, 1);
    assert.equal((await post(LINK_FOLDER_ROUTES.foldersStop, { key: first.key })).status, 404, 'no folder under that key now');
    // Putting it again makes a new folder.
    const fresh = await put(first, 201);
    assert.notEqual(fresh.folder.id, root);
  });

  it('link.folder.share is the site\'s Share panel for the owner, and only on their own folders', async () => {
    const made = await put(first, 201);
    const root = made.folder.id;
    const read = await app.fetch(`${LINK_API_PREFIX}${LINK_FOLDER_ROUTES.folderShare}?id=${root}`, { headers: { authorization: `Bearer ${bearer}` } });
    assert.equal(read.status, 200);
    const fromSite = await (await site(`folder.share?id=${root}`, ada.cookie)).json();
    assert.deepEqual(await read.json(), fromSite);
    const changed = await post(LINK_FOLDER_ROUTES.folderShare, { id: root, members: { 'email:new@example.org': 'commenter' } });
    assert.equal(changed.status, 200);
    const view = (await changed.json()) as { cloud: { members: Array<{ id: string }> } };
    assert.ok(view.cloud.members.some((m) => m.id === 'email:new@example.org'));
    const audit = (await app.catalog.listAudit({ actionPrefix: 'folder.share' })).find((row) => (row.detail as { via?: string }).via === 'link' && row.actorKind === 'agent');
    assert.ok(audit, 'audited as the computer, via the link');
    // Bob's folder is not Ada's computer's to read or change.
    const bobs = await app.catalog.createFolder({ name: 'Bob', createdBy: bob.user.id });
    assert.equal((await app.fetch(`${LINK_API_PREFIX}${LINK_FOLDER_ROUTES.folderShare}?id=${bobs.id}`, { headers: { authorization: `Bearer ${bearer}` } })).status, 404);
    assert.equal((await post(LINK_FOLDER_ROUTES.folderShare, { id: bobs.id, access: 'link' })).status, 404);
    assert.equal((await app.catalog.getFolder(bobs.id))?.generalAccess, 'restricted');
  });
});
