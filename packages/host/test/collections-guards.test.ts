/**
 * What a collection may not be used to get around: a plugin's `share.change` guard (asked once per artifact a
 * collection's sharing comes to reach: a sharing change, artifacts added while shared, a restore from the trash, on
 * the site and from the linked computer), a plugin's `authz.role` (someone who can open none of a collection's
 * artifacts does not see the collection, and only its managers read its sharing), a Link put that is refused or
 * malformed (nothing of it is written), sign-up by invitation (a grant on a collection invites only while it can give
 * something), and the Library's live events (a collection's guest hears the artifacts it holds).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LINK_API_PREFIX, type ArtifactView, type ShareView, type SiteCollection, type SiteCollectionSummary } from '@openartifactsai/protocol';
import { appRouter, type AppCtx } from '../src/core/app/index.ts';
import { signInWith } from '../src/core/auth/accounts.ts';
import { SignInError } from '../src/core/auth/errors.ts';
import { collectionGuestCookie } from '../src/core/auth/session.ts';
import type { Router } from '../src/core/http.ts';
import { linkApiRoutes } from '../src/core/link/routes.ts';
import type { LinkServices } from '../src/core/link/services.ts';
import type { ArtifactRow, UserRecord } from '../src/core/types.ts';
import { makeApp, type FakeOptions, type TestApp } from './app-fixture.ts';
import { makeHost } from './auth-fixture.ts';

const api = (name: string): string => `/api/open-artifacts.${name}`;
const link = (name: string): string => `${LINK_API_PREFIX}${name}`;

type Asked = { action: string; principal: { kind: string }; artifact?: { id: string }; detail: Record<string, unknown> };

/** The app origin with the Link API mounted on its router, as the Node host mounts it. */
async function makeSite(options: FakeOptions = {}): Promise<TestApp> {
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
    share: { connected: (id: string) => app.ctx.connected(id) },
  };
  linkApiRoutes(router, services);
  return app;
}

async function tokenOf(app: TestApp, user: UserRecord): Promise<string> {
  return (await app.catalog.issueAgentToken({ userId: user.id, label: 'Ada laptop', harness: 'claude-code', scopes: ['link', 'share'], accessTtlMs: 3600_000 })).accessToken;
}

/** A Link write (a daemon sends no Origin header). */
const linkPost = (app: TestApp, name: string, token: string, body: unknown): Promise<Response> => app.fetch(link(name), { body, origin: null, headers: { authorization: `Bearer ${token}` } });

async function roleOn(app: TestApp, artifact: ArtifactRow, cookie?: string): Promise<string | number> {
  const response = await app.fetch(`${api('artifact')}?id=${artifact.id}`, cookie ? { cookie } : {});
  if (response.status !== 200) return response.status;
  return ((await response.json()) as ArtifactView).role as string;
}

async function made(app: TestApp, cookie: string, body: Record<string, unknown>): Promise<SiteCollection> {
  const response = await app.fetch(api('site.collections.create'), { cookie, body });
  assert.equal(response.status, 201, await response.clone().text());
  return ((await response.json()) as { collection: SiteCollection }).collection;
}

async function refusal(response: Response): Promise<{ status: number; code: string; message: string; fix?: string }> {
  const body = (await response.json()) as { code: string; message: string; fix?: string };
  return { status: response.status, ...body };
}

const itemsOf = async (app: TestApp, id: string): Promise<string[]> => (await app.catalog.listCollectionItems(id)).map(({ item }) => item.artifactId);

/**
 * A plugin written before collections: it never makes an artifact public, and records what it is asked. Nothing in it
 * knows about collections.
 */
function noPublic(asked: Asked[]) {
  return {
    id: 'no-public',
    apiVersion: 1,
    guard: (input: Asked) => {
      asked.push(input);
      const changes = input.detail.changes as { access?: string } | undefined;
      return input.action === 'share.change' && changes?.access === 'public' ? { deny: 'Nothing is public on this site.' } : undefined;
    },
  };
}

describe("a plugin's share.change guard holds through collections", () => {
  it('a collection made public is refused as the artifact itself is, naming the artifact, and nothing changes', async () => {
    const asked: Asked[] = [];
    const app = await makeSite({ plugins: [{ plugin: noPublic(asked) }] });
    try {
      const ada = await app.person('Ada');
      const one = await app.artifact(ada.user, { title: 'Secret' });
      const own = await refusal(await app.fetch(api('artifact.share'), { cookie: ada.cookie, body: { id: one.id, access: 'public' } }));
      assert.deepEqual([own.status, own.code, own.message], [403, 'not_granted', 'Nothing is public on this site.']);

      const c = await made(app, ada.cookie, { title: 'Board', items: [{ artifact: one.id }] });
      asked.length = 0;
      const site = await refusal(await app.fetch(api('site.collection.share'), { cookie: ada.cookie, body: { id: c.id, access: 'public' } }));
      assert.deepEqual([site.status, site.code, site.message], [403, 'not_granted', 'Nothing is public on this site.'], 'the same answer the artifact route gives');
      assert.ok(site.fix?.includes(one.id) && site.fix.includes('Secret'), `which artifact: ${site.fix}`);
      assert.equal((await app.catalog.getCollection(c.id))?.generalAccess, 'restricted');
      assert.equal(await roleOn(app, one), 401, 'anonymous still cannot open it');
      // collection.share first, with the artifacts it holds; then share.change for the artifact, as its own change.
      assert.deepEqual(
        asked.map((a) => [a.action, a.artifact?.id ?? null, a.detail.collection, a.detail.via]),
        [
          ['collection.share', null, c.id, 'site'],
          ['share.change', one.id, c.id, 'site'],
        ],
      );
      assert.deepEqual(asked[0]!.detail.artifacts, [one.id]);
      assert.deepEqual(asked[1]!.detail.changes, { access: 'public' });

      // The same from the linked computer.
      const token = await tokenOf(app, ada.user);
      const fromLink = await refusal(await linkPost(app, 'collection.share', token, { id: c.id, access: 'public' }));
      assert.deepEqual([fromLink.status, fromLink.code, fromLink.message], [403, 'not_granted', 'Nothing is public on this site.']);
      assert.equal((await app.catalog.getCollection(c.id))?.generalAccess, 'restricted');

      // What the plugin lets through goes through.
      assert.equal((await app.fetch(api('site.collection.share'), { cookie: ada.cookie, body: { id: c.id, access: 'link' } })).status, 200);
    } finally {
      await app.close();
    }
  });

  it('an artifact added to a public collection is refused, on the site and from the computer, and the list stays', async () => {
    const asked: Asked[] = [];
    const app = await makeSite({ plugins: [{ plugin: noPublic(asked) }] });
    try {
      const ada = await app.person('Ada');
      const one = await app.artifact(ada.user, { title: 'One' });
      const two = await app.artifact(ada.user, { title: 'Two' });
      const c = await made(app, ada.cookie, { title: 'Board' });
      // Made public before the site ran this plugin.
      await app.catalog.setGeneralAccess(c.id, 'public');
      asked.length = 0;
      const site = await refusal(await app.fetch(api('site.collections.items'), { cookie: ada.cookie, body: { id: c.id, items: [{ artifact: one.id }] } }));
      assert.deepEqual([site.status, site.code, site.message], [403, 'not_granted', 'Nothing is public on this site.']);
      assert.deepEqual(await itemsOf(app, c.id), []);
      assert.equal(await roleOn(app, one), 401);
      const share = asked.find((a) => a.action === 'share.change')!;
      assert.equal(share.artifact?.id, one.id);
      assert.deepEqual(share.detail, { changes: { access: 'public' }, via: 'site', collection: c.id }, "the collection's sharing as it stands is the change");
      assert.deepEqual(asked.find((a) => a.action === 'collection.share')!.detail.artifacts, [one.id]);

      const token = await tokenOf(app, ada.user);
      const put = await refusal(await linkPost(app, 'collections', token, { id: c.id, title: 'Board', items: [{ artifact: two.id }] }));
      assert.deepEqual([put.status, put.code], [403, 'not_granted']);
      assert.deepEqual(await itemsOf(app, c.id), []);
    } finally {
      await app.close();
    }
  });

  it('restoring a public collection from the trash is refused (site and Link); one shared with nobody restores without asking', async () => {
    const asked: Asked[] = [];
    const app = await makeSite({ plugins: [{ plugin: noPublic(asked) }] });
    try {
      const ada = await app.person('Ada');
      const one = await app.artifact(ada.user, { title: 'One' });
      const c = await made(app, ada.cookie, { title: 'Board', items: [{ artifact: one.id }] });
      await app.catalog.setGeneralAccess(c.id, 'public');
      assert.equal((await app.fetch(api('site.collections.trash'), { cookie: ada.cookie, body: { id: c.id } })).status, 200);
      asked.length = 0;
      const site = await refusal(await app.fetch(api('site.collections.restore'), { cookie: ada.cookie, body: { id: c.id } }));
      assert.deepEqual([site.status, site.code], [403, 'not_granted']);
      assert.notEqual((await app.catalog.getCollection(c.id))?.trashedAt, null, 'still in the trash');
      assert.equal(await roleOn(app, one), 401);
      const share = asked.find((a) => a.action === 'collection.share')!;
      assert.equal(share.detail.restore, true);
      assert.deepEqual(share.detail.artifacts, [one.id]);

      const token = await tokenOf(app, ada.user);
      const put = await refusal(await linkPost(app, 'collections', token, { id: c.id, title: 'Board', items: [{ artifact: one.id }] }));
      assert.deepEqual([put.status, put.code], [403, 'not_granted']);
      assert.notEqual((await app.catalog.getCollection(c.id))?.trashedAt, null, 'a Link put does not restore it either');

      // Shared with nobody: nothing to ask.
      await app.catalog.setGeneralAccess(c.id, 'restricted');
      asked.length = 0;
      assert.equal((await app.fetch(api('site.collections.restore'), { cookie: ada.cookie, body: { id: c.id } })).status, 200);
      assert.equal((await app.catalog.getCollection(c.id))?.trashedAt, null);
      assert.deepEqual(asked, []);
    } finally {
      await app.close();
    }
  });

  it('collection.share is asked on a restore (restore: true), and its refusal keeps the collection in the trash', async () => {
    let refuse = false;
    const asked: Asked[] = [];
    const policy = {
      id: 'p',
      apiVersion: 1,
      guard: (input: Asked) => {
        asked.push(input);
        return refuse && input.action === 'collection.share' ? { deny: 'Not now.' } : undefined;
      },
    };
    const app = await makeSite({ plugins: [{ plugin: policy }] });
    try {
      const ada = await app.person('Ada');
      const one = await app.artifact(ada.user, { title: 'One' });
      const c = await made(app, ada.cookie, { title: 'Board', items: [{ artifact: one.id }] });
      assert.equal((await app.fetch(api('site.collection.share'), { cookie: ada.cookie, body: { id: c.id, access: 'public' } })).status, 200);
      assert.equal((await app.fetch(api('site.collections.trash'), { cookie: ada.cookie, body: { id: c.id } })).status, 200);
      refuse = true;
      asked.length = 0;
      const site = await refusal(await app.fetch(api('site.collections.restore'), { cookie: ada.cookie, body: { id: c.id } }));
      assert.deepEqual([site.status, site.message], [403, 'Not now.']);
      assert.deepEqual(asked.map((a) => [a.action, a.detail.restore]), [['collection.share', true]]);
      assert.equal(await roleOn(app, one), 401);
      const token = await tokenOf(app, ada.user);
      assert.equal((await linkPost(app, 'collections', token, { id: c.id, title: 'Board', items: [{ artifact: one.id }] })).status, 403);
      assert.notEqual((await app.catalog.getCollection(c.id))?.trashedAt, null);
      refuse = false;
      assert.equal((await app.fetch(api('site.collections.restore'), { cookie: ada.cookie, body: { id: c.id } })).status, 200);
      assert.equal(await roleOn(app, one), 'viewer');
    } finally {
      await app.close();
    }
  });
});

describe('a Link put on an existing collection is whole or nothing', () => {
  it('a bad title, description or cover leaves the list, the fields and the trash state as they were', async () => {
    const app = await makeSite();
    try {
      const ada = await app.person('Ada');
      const one = await app.artifact(ada.user, { title: 'One' });
      const two = await app.artifact(ada.user, { title: 'Two' });
      const token = await tokenOf(app, ada.user);
      const first = await linkPost(app, 'collections', token, { title: 'C', description: 'Kept', items: [{ artifact: one.id }] });
      assert.equal(first.status, 201);
      const id = ((await first.json()) as { collection: SiteCollection }).collection.id;
      await app.catalog.setCollectionTrashed(id, true);
      const before = await app.catalog.getCollection(id);
      for (const bad of [{ title: 42 }, { title: '   ' }, { title: 'New', description: 7 }, { title: 'New', cover: 'art_nothere' }, { title: 'New', sections: 'x' }]) {
        const response = await linkPost(app, 'collections', token, { id, items: [{ artifact: two.id }], ...bad });
        assert.equal(response.status, 400, JSON.stringify(bad));
        assert.deepEqual(await itemsOf(app, id), [one.id], `the list stays: ${JSON.stringify(bad)}`);
        assert.deepEqual(await app.catalog.getCollection(id), before, `the row stays, in the trash: ${JSON.stringify(bad)}`);
      }
      assert.deepEqual((await app.catalog.listAudit({ actionPrefix: 'collection.' })).map((entry) => entry.action), ['collection.create']);
      // A good one is applied whole.
      const good = await linkPost(app, 'collections', token, { id, title: 'New', items: [{ artifact: two.id }], cover: two.id });
      assert.equal(good.status, 200);
      const after = await app.catalog.getCollection(id);
      assert.deepEqual([after?.title, after?.coverArtifactId, after?.trashedAt, await itemsOf(app, id)], ['New', two.id, null, [two.id]]);
    } finally {
      await app.close();
    }
  });
});

describe("a plugin's authz.role holds for the collection itself", () => {
  const anonymousOut = {
    id: 'p',
    apiVersion: 1,
    authz: { cacheSeconds: 0, role: ({ principal, role }: { principal: { kind: string; id?: string }; role: string | null }) => (principal.kind === 'anonymous' || principal.id === hidden ? null : role) },
  };
  let hidden = '';

  it('someone who can open none of its artifacts does not see it (title, cover, count) nor its sharing', async () => {
    const app = await makeApp({ plugins: [{ plugin: anonymousOut }] });
    try {
      const ada = await app.person('Ada');
      const bob = await app.person('Bob');
      const cat = await app.person('Cat');
      hidden = cat.user.id;
      const one = await app.artifact(ada.user, { title: 'Hidden title' });
      const c = await made(app, ada.cookie, { title: 'Board minutes', description: 'secret', cover: one.id, items: [{ artifact: one.id }] });
      const share = await app.fetch(api('site.collection.share'), {
        cookie: ada.cookie,
        body: { id: c.id, access: 'public', members: { 'email:carol@corp.example': 'editor', [`user:${bob.user.id}`]: 'viewer', [`user:${cat.user.id}`]: 'viewer' } },
      });
      assert.equal(share.status, 200);
      assert.equal(await roleOn(app, one), 401, 'the plugin keeps anonymous out of the artifact');

      // Anonymous: as for a collection that is not there.
      assert.equal((await app.fetch(`${api('site.collection')}?id=${c.id}`)).status, 401);
      assert.equal((await app.fetch(`${api('site.collection.share')}?id=${c.id}`)).status, 401);
      // Cat, invited by name but kept out of every artifact by the plugin: 404, and not in her list.
      assert.equal((await app.fetch(`${api('site.collection')}?id=${c.id}`, { cookie: cat.cookie })).status, 404);
      const catList = (await (await app.fetch(api('site.collections'), { cookie: cat.cookie })).json()) as { collections: SiteCollectionSummary[] };
      assert.deepEqual(catList.collections, []);
      // Bob can open the artifact: he sees the collection, but not its sharing (addresses, guests): only managers do.
      const bobView = (await (await app.fetch(`${api('site.collection')}?id=${c.id}`, { cookie: bob.cookie })).json()) as { collection: SiteCollection };
      assert.deepEqual(bobView.collection.items.map((item) => item.artifact), [one.id]);
      const bobList = (await (await app.fetch(api('site.collections'), { cookie: bob.cookie })).json()) as { collections: SiteCollectionSummary[] };
      assert.deepEqual(bobList.collections.map((row) => [row.id, row.count]), [[c.id, 1]]);
      const bobShare = await app.fetch(`${api('site.collection.share')}?id=${c.id}`, { cookie: bob.cookie });
      assert.equal(bobShare.status, 404);
      assert.ok(!(await bobShare.text()).includes('carol@corp.example'));
      // Its owner reads it all.
      const owner = (await (await app.fetch(`${api('site.collection.share')}?id=${c.id}`, { cookie: ada.cookie })).json()) as ShareView;
      assert.ok(owner.cloud!.members.some((member) => member.email === 'carol@corp.example'));
    } finally {
      await app.close();
    }
  });

  it('an empty collection still shows as its sharing says', async () => {
    const app = await makeApp({ plugins: [{ plugin: anonymousOut }] });
    try {
      const ada = await app.person('Ada');
      const c = await made(app, ada.cookie, { title: 'Empty' });
      assert.equal((await app.fetch(api('site.collection.share'), { cookie: ada.cookie, body: { id: c.id, access: 'public' } })).status, 200);
      const view = await app.fetch(`${api('site.collection')}?id=${c.id}`);
      assert.equal(view.status, 200);
      assert.deepEqual(((await view.json()) as { collection: SiteCollection }).collection.items, []);
    } finally {
      await app.close();
    }
  });
});

describe('sign-up by invitation and grants on collections', () => {
  it('a grant on a collection invites only while collections are on and it is not in the trash', async () => {
    const identity = (subject: string, email: string) => ({ provider: 'oidc:corp', subject, email, emailVerified: true, name: subject });
    const refused = (promise: Promise<unknown>) => assert.rejects(promise, (e: unknown) => e instanceof SignInError && e.reason === 'not_invited');
    for (const collections of ['true', 'false']) {
      const host = await makeHost({ OA_SIGNUP: 'invite', OA_OWNERS: 'boss@x.example', OA_COLLECTIONS: collections });
      try {
        const owner = await host.catalog.createUser({ name: 'Owner', email: 'owner@x.example', emailVerified: true });
        const row = await host.catalog.createCollection({ id: 'col_aaaaaaaaaaaa', ownerUser: owner.id, title: 'C', description: '', sections: [], coverArtifactId: null, items: [] });
        await host.catalog.upsertGrant({ artifactId: row.id, subjectKind: 'email', subject: 'one@y.example', role: 'viewer', createdBy: owner.id });
        await host.catalog.upsertGrant({ artifactId: row.id, subjectKind: 'email', subject: 'two@y.example', role: 'viewer', createdBy: owner.id });
        if (collections === 'false') {
          await refused(signInWith(identity('one', 'one@y.example'), host.ctx));
          continue;
        }
        assert.equal((await signInWith(identity('one', 'one@y.example'), host.ctx)).email, 'one@y.example');
        await host.catalog.setCollectionTrashed(row.id, true);
        await refused(signInWith(identity('two', 'two@y.example'), host.ctx));
      } finally {
        await host.close();
      }
    }
  });
});

describe("the Library's live events reach a collection's guest", () => {
  it("a guest of a collection's link hears the artifacts it holds, and nothing else", async () => {
    const app = await makeApp();
    const abort = new AbortController();
    try {
      const ada = await app.person('Ada');
      const inside = await app.artifact(ada.user, { title: 'Inside' });
      const outside = await app.artifact(ada.user, { title: 'Outside' });
      const c = await made(app, ada.cookie, { title: 'Board', items: [{ artifact: inside.id }] });
      await app.catalog.setGeneralAccess(c.id, 'link');
      const { link: viewer } = await app.catalog.createLink(c.id, 'viewer');
      const { secret } = await app.catalog.joinGuest(viewer.id, 'Gus');
      const response = await app.fetch(api('events'), { cookie: `${collectionGuestCookie(app.config, c.id).name}=${secret}`, signal: abort.signal });
      assert.equal(response.status, 200);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const until = async (needle: string): Promise<string> => {
        const end = Date.now() + 2000;
        while (!buffer.includes(needle)) {
          if (Date.now() > end) throw new Error(`no ${needle} in ${JSON.stringify(buffer)}`);
          const step = await Promise.race([reader.read(), new Promise<null>((done) => setTimeout(() => done(null), 200))]);
          if (step && !step.done) buffer += decoder.decode(step.value, { stream: true });
        }
        return buffer;
      };
      await until(': hello');
      app.events.emit('artifact-changed', { id: outside.id });
      app.events.emit('artifact-changed', { id: inside.id });
      const heard = await until(`"id":"${inside.id}"`);
      assert.ok(!heard.includes(outside.id), 'nothing about an artifact the collection does not hold');
      // Taken out of the collection: the guest hears it is gone.
      await app.fetch(api('site.collections.items'), { cookie: ada.cookie, body: { id: c.id, items: [] } });
      await until('"removed":true');
      abort.abort();
      void reader.cancel().catch(() => undefined);
    } finally {
      abort.abort();
      await app.close();
    }
  });
});
