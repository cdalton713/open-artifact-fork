/**
 * Collections from the linked computer (`link.collections`, `link.collections.delete`, `link.collection.share`): only
 * with a Link token, writes and the sharing only with its `share` scope, only on the token user's own collections and
 * artifacts, and through the site's own collection code (the same views, checks, guards and audit entries).
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { LINK_API_PREFIX, type LinkCollectionPutResult, type LinkHello, type ShareView, type SiteCollection } from '@openartifactsai/protocol';
import { appRouter, type AppCtx } from '../src/core/app/index.ts';
import type { Router } from '../src/core/http.ts';
import { linkApiRoutes } from '../src/core/link/routes.ts';
import type { LinkServices } from '../src/core/link/services.ts';
import { MCP_SCOPES } from '../src/core/mcp/metadata.ts';
import type { ArtifactRow, UserRecord } from '../src/core/types.ts';
import { makeApp, type FakeOptions, type TestApp } from './app-fixture.ts';

type Person = { user: UserRecord; cookie: string };

const link = (name: string): string => `${LINK_API_PREFIX}${name}`;

/** The app origin with the Link API mounted on its router, as the Node host mounts it. */
async function makeSite(options: FakeOptions & { share?: boolean } = {}): Promise<TestApp> {
  const router: Router<AppCtx> = appRouter();
  const app = await makeApp({ ...options, router });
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
    ...(options.share === false ? {} : { share: { connected: (id: string) => app.ctx.connected(id) } }),
  };
  linkApiRoutes(router, services);
  return app;
}

async function issue(app: TestApp, user: UserRecord, scopes = ['link', 'share']): Promise<string> {
  return (await app.catalog.issueAgentToken({ userId: user.id, label: 'Ada laptop', harness: 'claude-code', scopes, accessTtlMs: 3600_000 })).accessToken;
}

const get = (app: TestApp, path: string, bearer: string): Promise<Response> => app.fetch(path, { headers: { authorization: `Bearer ${bearer}` } });
// A daemon sends no Origin header.
const send = (app: TestApp, path: string, bearer: string, body: unknown): Promise<Response> => app.fetch(path, { body, origin: null, headers: { authorization: `Bearer ${bearer}` } });

async function errorOf(response: Response): Promise<[number, string]> {
  return [response.status, ((await response.json()) as { code: string }).code];
}

describe('link.collections', () => {
  let app: TestApp;
  let ada: Person, eve: Person;
  let one: ArtifactRow, two: ArtifactRow;
  let token: string;

  beforeEach(async () => {
    app = await makeSite();
    ada = await app.person('Ada');
    eve = await app.person('Eve');
    one = await app.artifact(ada.user, { title: 'One' });
    two = await app.artifact(ada.user, { title: 'Two' });
    token = await issue(app, ada.user);
  });
  afterEach(() => app.close());

  it('hello says the site has collections', async () => {
    const hello = (await (await get(app, link('hello'), token)).json()) as LinkHello;
    assert.equal(hello.features?.collections, 1);
  });

  it('makes one whole, then brings it up to date whole; the site shows the very same collection', async () => {
    const made = await send(app, link('collections'), token, { title: 'Course', sections: ['Intro'], cover: one.id, items: [{ artifact: one.id, section: 'Intro' }, { artifact: two.id }] });
    assert.equal(made.status, 201);
    const first = (await made.json()) as LinkCollectionPutResult;
    assert.equal(first.created, true);
    assert.deepEqual(first.collection.items.map((i) => [i.artifact, i.section]), [[one.id, 'Intro'], [two.id, null]]);
    const site = (await (await app.fetch(`/api/open-artifacts.site.collection?id=${first.collection.id}`, { cookie: ada.cookie })).json()) as { collection: SiteCollection };
    assert.deepEqual(site.collection, first.collection);

    // The whole of it again, changed: new sections, the list reordered and moved into them, a new cover.
    const updated = await send(app, link('collections'), token, { id: first.collection.id, title: 'Course 2', sections: ['Labs'], cover: two.id, items: [{ artifact: two.id, section: 'Labs' }, { artifact: one.id }] });
    assert.equal(updated.status, 200, await updated.clone().text());
    const second = (await updated.json()) as LinkCollectionPutResult;
    assert.equal(second.created, false);
    assert.equal(second.collection.title, 'Course 2');
    assert.deepEqual(second.collection.sections, ['Labs']);
    assert.equal(second.collection.cover, two.id);
    assert.deepEqual(second.collection.items.map((i) => [i.artifact, i.section]), [[two.id, 'Labs'], [one.id, null]]);

    // With an id of its own choosing (not in use), then the list of the person's own.
    const chosen = (await (await send(app, link('collections'), token, { id: 'col_chosen000001', title: 'Mine', items: [] })).json()) as LinkCollectionPutResult;
    assert.equal(chosen.collection.id, 'col_chosen000001');
    const listed = (await (await get(app, link('collections'), token)).json()) as { collections: SiteCollection[] };
    assert.deepEqual(listed.collections.map((c) => c.id).sort(), [first.collection.id, 'col_chosen000001'].sort());
    assert.ok(listed.collections.every((c) => Array.isArray(c.items)));

    const audit = await app.catalog.listAudit({ actionPrefix: 'collection.' });
    assert.ok(audit.length >= 4);
    for (const row of audit) {
      assert.equal(row.actorKind, 'agent');
      assert.equal((row.detail as { via?: string }).via, 'link');
      assert.equal((row.detail as { user?: string }).user, ada.user.id);
    }
  });

  it("refuses others' artifacts and others' collection ids, checks everything before writing, and moves one to the trash", async () => {
    const hers = await app.artifact(eve.user);
    await app.catalog.upsertGrant({ artifactId: hers.id, subjectKind: 'user', subject: ada.user.id, role: 'editor', createdBy: eve.user.id });
    assert.deepEqual(await errorOf(await send(app, link('collections'), token, { title: 'X', items: [{ artifact: hers.id }] })), [404, 'not_found']);
    const eveToken = await issue(app, eve.user);
    const theirs = (await (await send(app, link('collections'), eveToken, { title: 'Eve', items: [{ artifact: hers.id }] })).json()) as LinkCollectionPutResult;
    assert.deepEqual(await errorOf(await send(app, link('collections'), token, { id: theirs.collection.id, title: 'Taken', items: [] })), [409, 'conflict']);
    assert.equal((await app.catalog.getCollection(theirs.collection.id))?.title, 'Eve');
    assert.deepEqual(await errorOf(await send(app, link('collections.delete'), token, { id: theirs.collection.id })), [404, 'not_found']);
    assert.deepEqual(await errorOf(await get(app, `${link('collection.share')}?id=${theirs.collection.id}`, token)), [404, 'not_found']);
    assert.deepEqual(await errorOf(await send(app, link('collections'), token, { title: 'X' })), [400, 'invalid_argument'], 'items is required');
    assert.deepEqual(await errorOf(await send(app, link('collections'), token, { id: 'art_000000000000', title: 'X', items: [] })), [400, 'invalid_argument']);

    const mine = (await (await send(app, link('collections'), token, { title: 'Mine', items: [{ artifact: one.id }] })).json()) as LinkCollectionPutResult;
    // A bad list leaves title and sections as they were.
    assert.deepEqual(await errorOf(await send(app, link('collections'), token, { id: mine.collection.id, title: 'Changed', sections: ['S'], items: [{ artifact: hers.id }] })), [404, 'not_found']);
    assert.deepEqual(await errorOf(await send(app, link('collections'), token, { id: mine.collection.id, title: 'Changed', items: [{ artifact: one.id }], cover: two.id })), [400, 'invalid_argument']);
    const row = await app.catalog.getCollection(mine.collection.id);
    assert.deepEqual([row?.title, row?.sections], ['Mine', []]);

    assert.equal((await send(app, link('collections.delete'), token, { id: mine.collection.id })).status, 200);
    assert.ok((await app.catalog.getCollection(mine.collection.id))?.trashedAt);
    assert.deepEqual(((await (await get(app, link('collections'), token)).json()) as { collections: unknown[] }).collections, []);
    // Put again: out of the trash.
    const back = await send(app, link('collections'), token, { id: mine.collection.id, title: 'Mine again', items: [{ artifact: two.id }] });
    assert.equal(back.status, 200);
    assert.equal((await app.catalog.getCollection(mine.collection.id))?.trashedAt, null);
  });

  it('reads and changes its sharing as the site does, and the computer is who acted', async () => {
    const mine = (await (await send(app, link('collections'), token, { title: 'Mine', items: [{ artifact: one.id }] })).json()) as LinkCollectionPutResult;
    const view = (await (await get(app, `${link('collection.share')}?id=${mine.collection.id}`, token)).json()) as ShareView;
    assert.equal(view.cloud?.canManage, true);
    const site = (await (await app.fetch(`/api/open-artifacts.site.collection.share?id=${mine.collection.id}`, { cookie: ada.cookie })).json()) as ShareView;
    assert.deepEqual(view, site);
    const changed = await send(app, link('collection.share'), token, { id: mine.collection.id, access: 'link', members: { [`user:${eve.user.id}`]: 'viewer' } });
    assert.equal(changed.status, 200, await changed.clone().text());
    assert.equal(((await changed.json()) as ShareView).cloud?.access, 'link');
    assert.equal(((await (await app.fetch(`/api/open-artifacts.artifact?id=${one.id}`, { cookie: eve.cookie })).json()) as { role: string }).role, 'viewer');
    const [entry] = await app.catalog.listAudit({ actionPrefix: 'collection.share' });
    assert.equal(entry?.actorKind, 'agent');
    assert.equal((entry?.detail as { collection?: string }).collection, mine.collection.id);
  });

  it('OA_SHARE_PEOPLE: a kind that is off is refused with the site\'s sentence', async () => {
    const off = await makeSite({ env: { OA_SHARE_PEOPLE: 'email' } });
    try {
      const amy = await off.person('Amy');
      const doc = await off.artifact(amy.user, { title: 'Doc' });
      const bearer = await issue(off, amy.user);
      const mine = (await (await send(off, link('collections'), bearer, { title: 'Mine', items: [{ artifact: doc.id }] })).json()) as LinkCollectionPutResult;
      const refused = await send(off, link('collection.share'), bearer, { id: mine.collection.id, members: { 'group:github:acme/devs': 'viewer' } });
      assert.equal(refused.status, 403);
      assert.equal(((await refused.json()) as { message: string }).message, 'This site does not let collections be shared with a sign-in group.');
      assert.deepEqual(await off.catalog.listGrants(mine.collection.id), []);
      assert.equal((await send(off, link('collection.share'), bearer, { id: mine.collection.id, members: { 'email:sam@example.org': 'viewer' } })).status, 200);
    } finally {
      await off.close();
    }
  });

  it('a Link token without the share scope may list, not write or read the sharing (scope_missing)', async () => {
    const old = await issue(app, ada.user, ['link']);
    assert.equal((await get(app, link('collections'), old)).status, 200);
    const mine = (await (await send(app, link('collections'), token, { title: 'Mine', items: [] })).json()) as LinkCollectionPutResult;
    for (const response of [
      await send(app, link('collections'), old, { title: 'X', items: [] }),
      await send(app, link('collections.delete'), old, { id: mine.collection.id }),
      await get(app, `${link('collection.share')}?id=${mine.collection.id}`, old),
      await send(app, link('collection.share'), old, { id: mine.collection.id, access: 'link' }),
    ]) {
      assert.deepEqual(await errorOf(response), [403, 'scope_missing']);
    }
    assert.equal((await app.catalog.getCollection(mine.collection.id))?.generalAccess, 'restricted');
  });

  it('an MCP token, a share-only token and a session cookie are refused on every collection route', async () => {
    const mine = (await (await send(app, link('collections'), token, { title: 'Mine', items: [] })).json()) as LinkCollectionPutResult;
    for (const bearer of [await issue(app, ada.user, [...MCP_SCOPES]), await issue(app, ada.user, ['share'])]) {
      for (const response of [
        await get(app, link('collections'), bearer),
        await send(app, link('collections'), bearer, { title: 'X', items: [] }),
        await send(app, link('collections.delete'), bearer, { id: mine.collection.id }),
        await get(app, `${link('collection.share')}?id=${mine.collection.id}`, bearer),
        await send(app, link('collection.share'), bearer, { id: mine.collection.id, access: 'link' }),
      ]) {
        assert.deepEqual(await errorOf(response), [403, 'not_granted']);
      }
      // The app's own collection routes refuse every Bearer token.
      assert.equal((await app.fetch('/api/open-artifacts.site.collections.create', { body: { title: 'X' }, headers: { authorization: `Bearer ${bearer}` } })).status, 401);
    }
    assert.equal((await app.fetch(link('collections'), { cookie: ada.cookie })).status, 401);
    assert.equal((await app.catalog.listAudit({ actionPrefix: 'collection.' })).length, 1, 'only the first put');
  });
});

describe('link.collections: guards, and a site without collections', () => {
  it('the guards are asked with the computer as principal, via link, and can refuse', async () => {
    const asked: Array<{ action: string; principal: { kind: string }; detail: Record<string, unknown> }> = [];
    const app = await makeSite({
      plugins: [{ plugin: { id: 'policy', apiVersion: 1, guard: (input: (typeof asked)[number]) => (asked.push(input), input.detail.title === 'Nope' || input.action === 'collection.share' ? { deny: 'Not here.' } : undefined) } }],
    });
    try {
      const ada = await app.person('Ada');
      const one = await app.artifact(ada.user);
      const token = await issue(app, ada.user);
      assert.deepEqual(await errorOf(await send(app, link('collections'), token, { title: 'Nope', items: [{ artifact: one.id }] })), [403, 'not_granted']);
      assert.deepEqual((await app.catalog.listCollectionsFor({ id: ada.user.id, email: null, emailVerified: false })).length, 0);
      const made = (await (await send(app, link('collections'), token, { title: 'Fine', items: [] })).json()) as LinkCollectionPutResult;
      assert.deepEqual(await errorOf(await send(app, link('collection.share'), token, { id: made.collection.id, access: 'link' })), [403, 'not_granted']);
      await app.catalog.setGeneralAccess(made.collection.id, 'link');
      assert.deepEqual(await errorOf(await send(app, link('collections'), token, { id: made.collection.id, title: 'Fine', items: [{ artifact: one.id }] })), [403, 'not_granted']);
      assert.deepEqual((await app.catalog.listCollectionItems(made.collection.id)).length, 0);
      assert.deepEqual(
        asked.map((a) => [a.action, a.principal.kind, a.detail.via]),
        [
          ['collection.create', 'agent', 'link'],
          ['collection.create', 'agent', 'link'],
          ['collection.share', 'agent', 'link'],
          ['collection.share', 'agent', 'link'],
        ],
      );
      assert.deepEqual(asked[3]!.detail.added, [one.id]);
    } finally {
      await app.close();
    }
  });

  it('with OA_COLLECTIONS=false, or no sharing services, hello says nothing of collections; the routes refuse', async () => {
    const off = await makeSite({ env: { OA_COLLECTIONS: 'false' } });
    const bare = await makeSite({ share: false });
    try {
      for (const app of [off, bare]) {
        const ada = await app.person('Ada');
        const token = await issue(app, ada.user);
        assert.equal(((await (await get(app, link('hello'), token)).json()) as LinkHello).features?.collections, undefined);
      }
      const ada = await off.person('Ada2');
      const token = await issue(off, ada.user);
      assert.deepEqual(await errorOf(await get(off, link('collections'), token)), [400, 'unsupported']);
      assert.deepEqual(await errorOf(await send(off, link('collections'), token, { title: 'X', items: [] })), [400, 'unsupported']);
      assert.deepEqual(await errorOf(await send(off, link('collections.delete'), token, { id: 'col_aaaaaaaaaaaa' })), [400, 'unsupported']);
      assert.deepEqual(await errorOf(await get(off, `${link('collection.share')}?id=col_aaaaaaaaaaaa`, token)), [400, 'unsupported']);
      const bob = await bare.person('Bob');
      assert.equal((await get(bare, link('collections'), await issue(bare, bob.user))).status, 404, 'no route without the sharing services');
    } finally {
      await off.close();
      await bare.close();
    }
  });
});
