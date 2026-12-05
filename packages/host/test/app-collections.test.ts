/**
 * Collections on the app origin: the routes (`site.collections*`, `site.collection*`), what goes in a collection and
 * what is refused, and above all who may open an artifact because of a collection it is in: the highest of its own
 * sharing and each collection's, with the site's caps and the plugins' `authz.role` last, taken away at once when the
 * collection's list, trash state or sharing changes.
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { COLLECTION_MAX_ITEMS, type ArtifactView, type ShareView, type SiteCollection, type SiteCollectionSummary } from '@openartifactsai/protocol';
import { collectionGuestCookie } from '../src/core/auth/session.ts';
import type { ArtifactRow, CollectionRow, UserRecord } from '../src/core/types.ts';
import { cookiesSet, makeApp, type FakeOptions, type TestApp } from './app-fixture.ts';

type Person = { user: UserRecord; cookie: string };

const api = (name: string): string => `/api/open-artifacts.${name}`;

/** A role on an artifact as the app's artifact route answers it, or the status it refuses with. */
async function roleOn(app: TestApp, artifact: ArtifactRow, cookie?: string): Promise<string | number> {
  const response = await app.fetch(`${api('artifact')}?id=${artifact.id}`, cookie ? { cookie } : {});
  if (response.status !== 200) return response.status;
  return ((await response.json()) as ArtifactView).role as string;
}

async function created(app: TestApp, cookie: string, body: Record<string, unknown>): Promise<SiteCollection> {
  const response = await app.fetch(api('site.collections.create'), { cookie, body });
  assert.equal(response.status, 201, await response.clone().text());
  return ((await response.json()) as { collection: SiteCollection }).collection;
}

async function post(app: TestApp, cookie: string, name: string, body: Record<string, unknown>, status = 200): Promise<Record<string, unknown>> {
  const response = await app.fetch(api(name), { cookie, body });
  assert.equal(response.status, status, `${name}: ${await response.clone().text()}`);
  return (await response.json()) as Record<string, unknown>;
}

async function errorOf(response: Response): Promise<[number, string]> {
  return [response.status, ((await response.json()) as { code: string }).code];
}

/** The collection as `cookie` reads it (or the status). */
async function read(app: TestApp, id: string, cookie?: string): Promise<SiteCollection | number> {
  const response = await app.fetch(`${api('site.collection')}?id=${id}`, cookie ? { cookie } : {});
  if (response.status !== 200) return response.status;
  return ((await response.json()) as { collection: SiteCollection }).collection;
}

/** The link tokens of a collection, from its owner's Share view. */
async function linkTokens(app: TestApp, owner: string, id: string): Promise<Record<'viewer' | 'commenter' | 'editor', string>> {
  const response = await app.fetch(`${api('site.collection.share')}?id=${id}`, { cookie: owner });
  assert.equal(response.status, 200);
  const view = (await response.json()) as ShareView;
  const out = {} as Record<'viewer' | 'commenter' | 'editor', string>;
  for (const role of ['viewer', 'commenter', 'editor'] as const) out[role] = view.links[role]!.url!.split('/s/')[1]!;
  return out;
}

/** An anonymous visitor joins through a collection link with a name: the collection guest cookie. */
async function guestJoin(app: TestApp, token: string, collection: string): Promise<string> {
  const joined = await app.fetch(`/s/${token}`, { body: new URLSearchParams({ name: 'Gus' }).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(joined.status, 303);
  assert.equal(joined.headers.get('location'), `/c/${collection}`);
  const name = collectionGuestCookie(app.config, collection).name;
  const secret = cookiesSet(joined)[name];
  assert.ok(secret, 'the collection guest cookie is set');
  return `${name}=${secret}`;
}

describe('collections: what they hold, and their routes', () => {
  let app: TestApp;
  let ada: Person, eve: Person;
  let one: ArtifactRow, two: ArtifactRow, three: ArtifactRow;

  beforeEach(async () => {
    app = await makeApp();
    ada = await app.person('Ada');
    eve = await app.person('Eve');
    one = await app.artifact(ada.user, { title: 'One' });
    two = await app.artifact(ada.user, { title: 'Two', type: 'docs' });
    three = await app.artifact(ada.user, { title: 'Three' });
  });
  afterEach(() => app.close());

  it('makes one with its items, sections and cover, in order, and lists it', async () => {
    const made = await created(app, ada.cookie, {
      title: '  Course\u0000 notes\n ',
      description: '  Week one.\r\nWeek two.\u0007  ',
      sections: ['Intro', 'Labs'],
      cover: two.id,
      items: [{ artifact: two.id, section: 'Labs' }, { artifact: one.id }, { artifact: three.id, section: 'Intro' }],
    });
    assert.match(made.id, /^col_[a-z0-9]{12}$/);
    assert.equal(made.url, `${app.config.appOrigin}/c/${made.id}`);
    assert.equal(made.title, 'Course notes');
    assert.equal(made.description, 'Week one.\nWeek two.');
    assert.deepEqual(made.sections, ['Intro', 'Labs']);
    assert.equal(made.cover, two.id);
    assert.equal(made.role, 'owner');
    assert.deepEqual(made.owner, { id: ada.user.id, name: 'Ada' });
    assert.deepEqual(made.items.map((item) => [item.artifact, item.section, item.role, item.type]), [
      [two.id, 'Labs', 'owner', 'docs'],
      [one.id, null, 'owner', 'whiteboard'],
      [three.id, 'Intro', 'owner', 'whiteboard'],
    ]);
    assert.equal(made.items[0]!.url, `${made.url}/${two.id}`);

    const listed = (await (await app.fetch(api('site.collections'), { cookie: ada.cookie })).json()) as { collections: SiteCollectionSummary[] };
    assert.deepEqual(listed.collections.map((c) => [c.id, c.count, c.role]), [[made.id, 3, 'owner']]);
    // Eve has none: nothing is shared with her.
    assert.deepEqual(((await (await app.fetch(api('site.collections'), { cookie: eve.cookie })).json()) as { collections: unknown[] }).collections, []);
    assert.equal((await app.fetch(api('site.collections'))).status, 401);
  });

  it('updates its fields, replaces its list whole (idempotent), and keeps the cover a member', async () => {
    const c = await created(app, ada.cookie, { title: 'Set', sections: ['A', 'B'], cover: one.id, items: [{ artifact: one.id, section: 'A' }, { artifact: two.id, section: 'B' }] });
    let after = (await post(app, ada.cookie, 'site.collections.update', { id: c.id, title: 'x'.repeat(300), sections: ['A'] })).collection as SiteCollection;
    assert.equal(after.title.length, 200, 'a title is cut, as an artifact title is');
    assert.deepEqual(after.items.map((item) => item.section), ['A', null], 'an item whose section is gone moves before the first section');
    after = (await post(app, ada.cookie, 'site.collections.items', { id: c.id, items: [{ artifact: three.id }, { artifact: two.id, section: 'A' }] })).collection as SiteCollection;
    assert.deepEqual(after.items.map((item) => item.artifact), [three.id, two.id]);
    assert.equal(after.cover, null, 'the cover left with its artifact');
    const again = (await post(app, ada.cookie, 'site.collections.items', { id: c.id, items: [{ artifact: three.id }, { artifact: two.id, section: 'A' }] })).collection as SiteCollection;
    assert.deepEqual(again.items, after.items, 'the same list twice changes nothing');
    assert.deepEqual(await errorOf(await app.fetch(api('site.collections.update'), { cookie: ada.cookie, body: { id: c.id, cover: one.id } })), [400, 'invalid_argument']);
    after = (await post(app, ada.cookie, 'site.collections.update', { id: c.id, cover: two.id, description: null })).collection as SiteCollection;
    assert.equal(after.cover, two.id);
  });

  it('refuses what does not fit: limits, sections, ids, and artifacts that are not the owner\'s own', async () => {
    const c = await created(app, ada.cookie, { title: 'Set' });
    const items = (list: unknown[]) => app.fetch(api('site.collections.items'), { cookie: ada.cookie, body: { id: c.id, items: list } });
    assert.deepEqual(await errorOf(await items(Array.from({ length: COLLECTION_MAX_ITEMS + 1 }, (_, i) => ({ artifact: `art_${String(i).padStart(12, '0')}` })))), [413, 'too_large']);
    assert.deepEqual(await errorOf(await items([{ artifact: one.id }, { artifact: one.id }])), [400, 'invalid_argument']);
    assert.deepEqual(await errorOf(await items([{ artifact: 'nope' }])), [400, 'invalid_argument']);
    assert.deepEqual(await errorOf(await items([{ artifact: one.id, section: 'Missing' }])), [400, 'invalid_argument']);
    // Eve's artifact, even one she shared with Ada as an editor, is not Ada's to put in a collection.
    const hers = await app.artifact(eve.user);
    await app.catalog.upsertGrant({ artifactId: hers.id, subjectKind: 'user', subject: ada.user.id, role: 'editor', createdBy: eve.user.id });
    assert.equal(await roleOn(app, hers, ada.cookie), 'editor');
    assert.deepEqual(await errorOf(await items([{ artifact: one.id }, { artifact: hers.id }])), [404, 'not_found']);
    assert.deepEqual(await errorOf(await items([{ artifact: 'art_000000000000' }])), [404, 'not_found']);
    assert.deepEqual((await app.catalog.listCollectionItems(c.id)).length, 0, 'a refused list changes nothing');

    const update = (body: Record<string, unknown>) => app.fetch(api('site.collections.update'), { cookie: ada.cookie, body: { id: c.id, ...body } });
    assert.deepEqual(await errorOf(await update({ sections: Array.from({ length: 51 }, (_, i) => `S${i}`) })), [413, 'too_large']);
    assert.deepEqual(await errorOf(await update({ sections: ['x'.repeat(201)] })), [400, 'invalid_argument']);
    assert.deepEqual(await errorOf(await update({ sections: ['A', ' A '] })), [400, 'invalid_argument']);
    assert.deepEqual(await errorOf(await update({ sections: [''] })), [400, 'invalid_argument']);
    assert.deepEqual(await errorOf(await update({ title: '  \n ' })), [400, 'invalid_argument']);
    const long = (await post(app, ada.cookie, 'site.collections.update', { id: c.id, description: 'd'.repeat(2500), sections: ['y'.repeat(200)] })).collection as SiteCollection;
    assert.equal(long.description.length, 2000);
    assert.deepEqual(long.sections, ['y'.repeat(200)]);
    assert.deepEqual(await errorOf(await app.fetch(api('site.collections.create'), { cookie: ada.cookie, body: { title: 'Other', items: [{ artifact: hers.id }] } })), [404, 'not_found']);
  });

  it('only its owner changes it; others who can read it get 403, others 404, anonymous 401', async () => {
    const c = await created(app, ada.cookie, { title: 'Set', items: [{ artifact: one.id }] });
    for (const name of ['site.collections.update', 'site.collections.items', 'site.collections.trash', 'site.collections.delete', 'site.collection.share']) {
      assert.deepEqual(await errorOf(await app.fetch(api(name), { cookie: eve.cookie, body: { id: c.id, title: 'Mine', items: [] } })), [404, 'not_found'], name);
    }
    await app.catalog.upsertGrant({ artifactId: c.id, subjectKind: 'user', subject: eve.user.id, role: 'editor', createdBy: ada.user.id });
    for (const name of ['site.collections.update', 'site.collections.items', 'site.collections.trash', 'site.collections.delete', 'site.collection.share']) {
      assert.deepEqual(await errorOf(await app.fetch(api(name), { cookie: eve.cookie, body: { id: c.id, title: 'Mine', items: [] } })), [403, 'not_granted'], name);
    }
    assert.equal((await app.fetch(api('site.collections.update'), { body: { id: c.id, title: 'Mine' } })).status, 401);
    // A site admin manages it, as they do an artifact.
    const root = await app.person('Root', 'root@example.com', { siteRole: 'admin' });
    await post(app, root.cookie, 'site.collections.update', { id: c.id, title: 'Tidied' });
    // An agent's token is refused on every app route.
    assert.equal((await app.fetch(api('site.collections.update'), { headers: { authorization: 'Bearer nope' }, body: { id: c.id, title: 'x' } })).status, 401);
    // A write from another origin is refused.
    assert.equal((await app.fetch(api('site.collections.update'), { cookie: ada.cookie, origin: 'https://evil.example', body: { id: c.id, title: 'x' } })).status, 403);
    assert.equal((await app.catalog.getCollection(c.id))?.title, 'Tidied');
  });

  it('trash, restore and delete; the audit names each change', async () => {
    const c = await created(app, ada.cookie, { title: 'Set', items: [{ artifact: one.id }] });
    await post(app, ada.cookie, 'site.collections.trash', { id: c.id });
    assert.deepEqual(((await (await app.fetch(api('site.collections'), { cookie: ada.cookie })).json()) as { collections: unknown[] }).collections, []);
    const trashed = ((await (await app.fetch(`${api('site.collections')}?trashed=1`, { cookie: ada.cookie })).json()) as { collections: SiteCollectionSummary[] }).collections;
    assert.deepEqual(trashed.map((t) => t.id), [c.id]);
    assert.ok(trashed[0]!.trashedAt);
    assert.equal(((await read(app, c.id, ada.cookie)) as SiteCollection).trashedAt !== undefined, true, 'its owner still opens it');
    await post(app, ada.cookie, 'site.collections.restore', { id: c.id });
    await post(app, ada.cookie, 'site.collections.items', { id: c.id, items: [{ artifact: two.id }] });
    await post(app, ada.cookie, 'site.collections.update', { id: c.id, title: 'Renamed' });
    await post(app, ada.cookie, 'site.collection.share', { id: c.id, access: 'link' });
    await post(app, ada.cookie, 'site.collections.delete', { id: c.id });
    assert.equal(await app.catalog.getCollection(c.id), undefined);
    assert.equal(await read(app, c.id, ada.cookie), 404);
    assert.equal(await roleOn(app, two, ada.cookie), 'owner', 'its artifacts stay');
    const audit = (await app.catalog.listAudit({ actionPrefix: 'collection.' })).map((row) => [row.action, row.actorId, (row.detail as { collection?: string }).collection]).reverse();
    assert.deepEqual(audit, [
      ['collection.create', ada.user.id, c.id],
      ['collection.trash', ada.user.id, c.id],
      ['collection.restore', ada.user.id, c.id],
      ['collection.items', ada.user.id, c.id],
      ['collection.update', ada.user.id, c.id],
      ['collection.share', ada.user.id, c.id],
      ['collection.delete', ada.user.id, c.id],
    ]);
  });

  it('an artifact in the trash leaves the list it is in, keeps its place, and comes back when restored', async () => {
    const c = await created(app, ada.cookie, { title: 'Set', items: [{ artifact: one.id }, { artifact: two.id }, { artifact: three.id }] });
    await post(app, ada.cookie, 'artifacts.delete', { id: two.id });
    assert.deepEqual(((await read(app, c.id, ada.cookie)) as SiteCollection).items.map((i) => i.artifact), [one.id, three.id]);
    assert.equal(((await (await app.fetch(api('site.collections'), { cookie: ada.cookie })).json()) as { collections: SiteCollectionSummary[] }).collections[0]!.count, 2);
    await post(app, ada.cookie, 'artifacts.restore', { id: two.id });
    assert.deepEqual(((await read(app, c.id, ada.cookie)) as SiteCollection).items.map((i) => i.artifact), [one.id, two.id, three.id]);
    // Deleted for good: its row goes.
    await app.catalog.deleteArtifact(two.id);
    assert.deepEqual((await app.catalog.listCollectionItems(c.id)).map(({ item }) => item.artifactId), [one.id, three.id]);
  });

  it('collection sharing refuses settings and LAN, and public where the site allows none', async () => {
    const c = await created(app, ada.cookie, { title: 'Set' });
    assert.deepEqual(await errorOf(await app.fetch(api('site.collection.share'), { cookie: ada.cookie, body: { id: c.id, settings: { allowDownload: false } } })), [400, 'invalid_argument']);
    assert.deepEqual(await errorOf(await app.fetch(api('site.collection.share'), { cookie: ada.cookie, body: { id: c.id, lan: true } })), [400, 'unsupported']);
    const closed = await makeApp({ env: { OA_PUBLIC_ACCESS: 'false' } });
    try {
      const amy = await closed.person('Amy');
      const made = await created(closed, amy.cookie, { title: 'Set' });
      assert.deepEqual(await errorOf(await closed.fetch(api('site.collection.share'), { cookie: amy.cookie, body: { id: made.id, access: 'public' } })), [403, 'not_granted'], 'as for an artifact');
    } finally {
      await closed.close();
    }
  });
});

describe('collections: who may open what is in one', () => {
  let app: TestApp;
  let ada: Person, bob: Person, sam: Person;
  let member: ArtifactRow, outside: ArtifactRow;
  let col: SiteCollection;

  const setUp = async (options: FakeOptions = {}): Promise<void> => {
    app = await makeApp(options);
    ada = await app.person('Ada');
    bob = await app.person('Bob');
    sam = await app.person('Sam');
    member = await app.artifact(ada.user, { title: 'In it' });
    outside = await app.artifact(ada.user, { title: 'Not in it' });
    col = await created(app, ada.cookie, { title: 'Set', items: [{ artifact: member.id }] });
  };
  afterEach(() => app.close());

  it('OA_SHARE_PEOPLE: a kind that is off is refused for a collection; a share of it made before gives nothing through it', async () => {
    await setUp({ env: { OA_SHARE_PEOPLE: 'domain' } });
    const refused = await app.fetch(api('site.collection.share'), { cookie: ada.cookie, body: { id: col.id, access: 'link', members: { [`user:${bob.user.id}`]: 'viewer' } } });
    assert.equal(refused.status, 403);
    assert.equal(((await refused.json()) as { message: string }).message, 'This site does not let collections be shared with a person by name or email address.');
    assert.equal((await app.catalog.getCollection(col.id))?.generalAccess, 'restricted', 'nothing of the change applied');
    // A share with Bob made while people could be named: listed, gives him nothing, removable.
    await app.catalog.upsertGrant({ artifactId: col.id, subjectKind: 'user', subject: bob.user.id, role: 'editor', createdBy: ada.user.id });
    assert.equal(await roleOn(app, member, bob.cookie), 404);
    assert.equal(await read(app, col.id, bob.cookie), 404);
    const view = (await (await app.fetch(`${api('site.collection.share')}?id=${col.id}`, { cookie: ada.cookie })).json()) as ShareView;
    assert.deepEqual(view.cloud?.members.map((m) => m.id), [`user:${bob.user.id}`]);
    await post(app, ada.cookie, 'site.collection.share', { id: col.id, members: { [`user:${bob.user.id}`]: null, 'domain:example.com': 'commenter' } });
    // Bob's address is at example.com: the domain share (allowed) gives him the role.
    assert.equal(await roleOn(app, member, bob.cookie), 'commenter');
  });

  it('a person it is shared with by name gets that role on each artifact in it, and nothing on others', async () => {
    await setUp();
    assert.equal(await roleOn(app, member, bob.cookie), 404);
    await post(app, ada.cookie, 'site.collection.share', { id: col.id, members: { [`user:${bob.user.id}`]: 'commenter' } });
    assert.equal(await roleOn(app, member, bob.cookie), 'commenter');
    assert.equal(await roleOn(app, outside, bob.cookie), 404);
    const seen = (await read(app, col.id, bob.cookie)) as SiteCollection;
    assert.equal(seen.role, 'commenter');
    assert.deepEqual(seen.items.map((i) => [i.artifact, i.role]), [[member.id, 'commenter']]);
    assert.equal(await read(app, col.id, sam.cookie), 404);
    assert.equal(await read(app, col.id), 401);
    // Bob lists it among the collections shared with him; the member shows in his artifact list with that role.
    const listed = ((await (await app.fetch(api('site.collections'), { cookie: bob.cookie })).json()) as { collections: SiteCollectionSummary[] }).collections;
    assert.deepEqual(listed.map((c) => [c.id, c.role]), [[col.id, 'commenter']]);
    // Restricted: its links give nothing.
    const tokens = await linkTokens(app, ada.cookie, col.id);
    assert.equal((await app.fetch(`/s/${tokens.viewer}`)).status, 404);
  });

  it('each link role, for a signed-in person who opened it and for a guest; a later member is theirs too, a removed one is not', async () => {
    await setUp();
    await post(app, ada.cookie, 'site.collection.share', { id: col.id, access: 'link' });
    const tokens = await linkTokens(app, ada.cookie, col.id);
    for (const role of ['viewer', 'commenter', 'editor'] as const) {
      const guest = await guestJoin(app, tokens[role], col.id);
      assert.equal(await roleOn(app, member, guest), role, `a guest of the ${role} link`);
      assert.equal(await roleOn(app, outside, guest), 401, 'a collection guest is nobody elsewhere');
      assert.equal(((await read(app, col.id, guest)) as SiteCollection).role, role);
      const person = await app.person(`P${role}`);
      assert.equal((await app.fetch(`/s/${tokens[role]}`, { cookie: person.cookie, body: '' , headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 303);
      assert.equal(await roleOn(app, member, person.cookie), role, `a person through the ${role} link`);
      assert.equal(await roleOn(app, outside, person.cookie), 404);
    }
    const guest = await guestJoin(app, tokens.commenter, col.id);
    assert.equal(await roleOn(app, outside, guest), 401);
    app.refreshed.length = 0;
    await post(app, ada.cookie, 'site.collections.items', { id: col.id, items: [{ artifact: member.id }, { artifact: outside.id }] });
    assert.equal(await roleOn(app, outside, guest), 'commenter', 'an artifact added later is opened through the same link');
    assert.ok(app.refreshed.includes(outside.id));
    app.refreshed.length = 0;
    const heardBefore = app.heard['access-changed'].length;
    await post(app, ada.cookie, 'site.collections.items', { id: col.id, items: [{ artifact: outside.id }] });
    assert.equal(await roleOn(app, member, guest), 401, 'one taken out is closed at once');
    assert.ok(app.refreshed.includes(member.id), 'its open pages are re-checked');
    assert.ok(app.heard['access-changed'].slice(heardBefore).some((e) => e.id === member.id));
  });

  it('public: anyone views; with OA_PUBLIC_ACCESS off a public collection gives the public nothing', async () => {
    await setUp();
    await post(app, ada.cookie, 'site.collection.share', { id: col.id, access: 'public' });
    assert.equal(await roleOn(app, member), 'viewer');
    assert.equal(await roleOn(app, member, sam.cookie), 'viewer');
    assert.equal(await roleOn(app, outside), 401);
    assert.equal(((await read(app, col.id)) as SiteCollection).role, 'viewer');
    const id = col.id;
    await app.close();
    await setUp({ env: { OA_PUBLIC_ACCESS: 'false' } });
    await app.catalog.setGeneralAccess(col.id, 'public');
    assert.notEqual(col.id, id);
    assert.equal(await roleOn(app, member), 401);
    assert.equal(await roleOn(app, member, sam.cookie), 404);
    assert.equal(await read(app, col.id), 401);
  });

  it('the higher of the artifact\'s own role and the collection\'s wins; a collection never lowers one', async () => {
    await setUp();
    await app.catalog.upsertGrant({ artifactId: member.id, subjectKind: 'user', subject: bob.user.id, role: 'editor', createdBy: ada.user.id });
    await post(app, ada.cookie, 'site.collection.share', { id: col.id, members: { [`user:${bob.user.id}`]: 'viewer' } });
    assert.equal(await roleOn(app, member, bob.cookie), 'editor');
    await app.catalog.upsertGrant({ artifactId: member.id, subjectKind: 'user', subject: sam.user.id, role: 'viewer', createdBy: ada.user.id });
    await post(app, ada.cookie, 'site.collection.share', { id: col.id, members: { [`user:${sam.user.id}`]: 'editor' } });
    assert.equal(await roleOn(app, member, sam.cookie), 'editor');
    // A public artifact in a restricted collection stays public; trashing the collection lowers no one's own role.
    await app.catalog.setGeneralAccess(member.id, 'public');
    assert.equal(await roleOn(app, member), 'viewer');
    await post(app, ada.cookie, 'site.collections.trash', { id: col.id });
    assert.equal(await roleOn(app, member, bob.cookie), 'editor');
    assert.equal(await roleOn(app, member, sam.cookie), 'viewer');
    assert.equal(await roleOn(app, member), 'viewer');
  });

  it('OA_LINK_MAX_ROLE caps a collection link as it caps an artifact link', async () => {
    await setUp({ env: { OA_LINK_MAX_ROLE: 'viewer' } });
    await post(app, ada.cookie, 'site.collection.share', { id: col.id, access: 'link' });
    // Its editor link is dead (as an artifact's is); a guest who joined it before the cap views.
    const { link, token } = await app.catalog.createLink(col.id, 'editor', { enabled: true });
    assert.equal((await app.fetch(`/s/${token}`)).status, 404);
    const { secret } = await app.catalog.joinGuest(link.id, 'Gus');
    const guest = `${collectionGuestCookie(app.config, col.id).name}=${secret}`;
    assert.equal(await roleOn(app, member, guest), 'viewer');
    // A person named on the collection is not capped (as on an artifact).
    await post(app, ada.cookie, 'site.collection.share', { id: col.id, members: { [`user:${bob.user.id}`]: 'editor' } });
    assert.equal(await roleOn(app, member, bob.cookie), 'editor');
  });

  it('revoked at once: trash the collection, turn its links off, reset a link, remove a person', async () => {
    await setUp();
    await post(app, ada.cookie, 'site.collection.share', { id: col.id, access: 'link', members: { [`user:${bob.user.id}`]: 'viewer' } });
    const tokens = await linkTokens(app, ada.cookie, col.id);
    const guest = await guestJoin(app, tokens.viewer, col.id);
    assert.equal(await roleOn(app, member, guest), 'viewer');
    assert.equal(await roleOn(app, member, bob.cookie), 'viewer');

    app.refreshed.length = 0;
    await post(app, ada.cookie, 'site.collections.trash', { id: col.id });
    assert.equal(await roleOn(app, member, guest), 401);
    assert.equal(await roleOn(app, member, bob.cookie), 404);
    assert.equal(await read(app, col.id, bob.cookie), 404, 'only its owner sees a collection in the trash');
    assert.ok(app.refreshed.includes(member.id));
    await post(app, ada.cookie, 'site.collections.restore', { id: col.id });
    assert.equal(await roleOn(app, member, guest), 'viewer');

    app.refreshed.length = 0;
    await post(app, ada.cookie, 'site.collection.share', { id: col.id, access: 'restricted' });
    assert.equal(await roleOn(app, member, guest), 404, 'links off: the guest is still who they were, and reaches nothing');
    assert.equal(await roleOn(app, member, bob.cookie), 'viewer', 'a person named keeps their role');
    assert.ok(app.refreshed.includes(member.id));
    await post(app, ada.cookie, 'site.collection.share', { id: col.id, access: 'link' });
    assert.equal(await roleOn(app, member, guest), 'viewer');

    await post(app, ada.cookie, 'site.collection.share', { id: col.id, reset: 'viewer' });
    assert.equal(await roleOn(app, member, guest), 401, 'a reset link drops its guests');
    assert.equal((await app.fetch(`/s/${tokens.viewer}`)).status, 404);

    app.refreshed.length = 0;
    await post(app, ada.cookie, 'site.collection.share', { id: col.id, members: { [`user:${bob.user.id}`]: null } });
    assert.equal(await roleOn(app, member, bob.cookie), 404);
    assert.ok(app.refreshed.includes(member.id));
    const share = (await app.catalog.listAudit({ actionPrefix: 'collection.share' })).length;
    assert.equal(share, 5);
  });

  it("a plugin's authz.role is asked last, and can close one artifact of a collection", async () => {
    let closed = '';
    await setUp({
      plugins: [
        {
          plugin: {
            id: 'policy',
            apiVersion: 1,
            authz: { cacheSeconds: 0, role: ({ artifact, role }: { artifact: { id: string }; role: string | null }) => (artifact.id === closed ? null : role) },
          },
        },
      ],
    });
    const other = await app.artifact(ada.user, { title: 'Other' });
    await post(app, ada.cookie, 'site.collections.items', { id: col.id, items: [{ artifact: member.id }, { artifact: other.id }] });
    await post(app, ada.cookie, 'site.collection.share', { id: col.id, members: { [`user:${bob.user.id}`]: 'editor' } });
    assert.equal(await roleOn(app, member, bob.cookie), 'editor');
    closed = member.id;
    assert.equal(await roleOn(app, member, bob.cookie), 404);
    assert.equal(await roleOn(app, other, bob.cookie), 'editor');
    assert.deepEqual(((await read(app, col.id, bob.cookie)) as SiteCollection).items.map((i) => i.artifact), [other.id]);
  });

  it('the collection.create and collection.share guards refuse with the plugin sentence, before anything changes', async () => {
    await setUp({
      plugins: [
        {
          plugin: {
            id: 'policy',
            apiVersion: 1,
            guard: ({ action, detail }: { action: string; detail: { title?: string } }) =>
              action === 'collection.share' || (action === 'collection.create' && detail.title === 'Nope') ? { deny: `No ${action}.` } : undefined,
          },
        },
      ],
    });
    const refused = async (response: Response, action: string): Promise<void> => {
      assert.equal(response.status, 403);
      assert.deepEqual(Object.values((await response.json()) as { code: string; message: string }).slice(0, 2), ['not_granted', `No ${action}.`]);
    };
    await refused(await app.fetch(api('site.collections.create'), { cookie: ada.cookie, body: { title: 'Nope', items: [{ artifact: member.id }] } }), 'collection.create');
    await refused(await app.fetch(api('site.collection.share'), { cookie: ada.cookie, body: { id: col.id, access: 'link' } }), 'collection.share');
    assert.equal((await app.catalog.getCollection(col.id))?.generalAccess, 'restricted');
    // Adding to a collection nobody else may open asks nothing; to a shared one, collection.share with `added`.
    await post(app, ada.cookie, 'site.collections.items', { id: col.id, items: [{ artifact: member.id }, { artifact: outside.id }] });
    await app.catalog.setGeneralAccess(col.id, 'link');
    const extra = await app.artifact(ada.user);
    await refused(await app.fetch(api('site.collections.items'), { cookie: ada.cookie, body: { id: col.id, items: [{ artifact: extra.id }] } }), 'collection.share');
    assert.deepEqual((await app.catalog.listCollectionItems(col.id)).map(({ item }) => item.artifactId), [member.id, outside.id]);
    // Removing alone asks nothing.
    await post(app, ada.cookie, 'site.collections.items', { id: col.id, items: [{ artifact: member.id }] });
  });

  it("an artifact that changed owner stops counting in its old owner's collection", async () => {
    await setUp();
    await post(app, ada.cookie, 'site.collection.share', { id: col.id, members: { [`user:${bob.user.id}`]: 'viewer' } });
    assert.equal(await roleOn(app, member, bob.cookie), 'viewer');
    await app.catalog.driver.run('UPDATE artifacts SET owner_user = ? WHERE id = ?', [sam.user.id, member.id]);
    await app.catalog.bumpGrantsVersion(member.id);
    assert.equal(await roleOn(app, member, bob.cookie), 404);
    assert.deepEqual(((await read(app, col.id, bob.cookie)) as SiteCollection).items, []);
  });
});

describe('collections off (OA_COLLECTIONS=false)', () => {
  it('every route refuses with unsupported, and a collection already there gives nobody anything', async () => {
    const app = await makeApp({ env: { OA_COLLECTIONS: 'false' } });
    try {
      const ada = await app.person('Ada');
      const bob = await app.person('Bob');
      const board = await app.artifact(ada.user);
      const row: CollectionRow = await app.catalog.createCollection({ id: 'col_aaaaaaaaaaaa', ownerUser: ada.user.id, title: 'Old', description: '', sections: [], coverArtifactId: null, items: [{ artifactId: board.id, section: null }] });
      await app.catalog.upsertGrant({ artifactId: row.id, subjectKind: 'user', subject: bob.user.id, role: 'editor', createdBy: ada.user.id });
      await app.catalog.setGeneralAccess(row.id, 'public');
      for (const [name, body] of [
        ['site.collections', undefined],
        [`site.collection?id=${row.id}`, undefined],
        ['site.collections.create', { title: 'New' }],
        ['site.collections.update', { id: row.id, title: 'x' }],
        ['site.collections.items', { id: row.id, items: [] }],
        ['site.collections.trash', { id: row.id }],
        ['site.collections.restore', { id: row.id }],
        ['site.collections.delete', { id: row.id }],
        [`site.collection.share?id=${row.id}`, undefined],
        ['site.collection.share', { id: row.id, access: 'link' }],
      ] as const) {
        assert.deepEqual(await errorOf(await app.fetch(api(name), { cookie: ada.cookie, ...(body ? { body } : {}) })), [400, 'unsupported'], name);
      }
      assert.equal(await roleOn(app, board, bob.cookie), 404);
      assert.equal(await roleOn(app, board), 401);
      const link = await app.catalog.createLink(row.id, 'viewer', { enabled: true });
      assert.equal((await app.fetch(`/s/${link.token}`)).status, 404, 'its links are dead');
    } finally {
      await app.close();
    }
  });
});
