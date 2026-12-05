/**
 * `OA_GUESTS=false`: a share link works only for people signed in.
 *
 * - `/s/<token>` (an artifact's link and a collection's) sends someone not signed in to sign in, coming back to the
 *   link; nothing is written (no guest row, no cookie), a posted name form included. A signed-in person joins as before.
 * - Guest cookies from before the switch give nothing anywhere (`authenticate`, a collection's reads, the event
 *   stream, the role worked out for a page token naming a guest); their rows stay, are listed as not able to get in,
 *   can be removed, and cannot be given a role.
 * - With `OA_PUBLIC_ACCESS=false` too, nothing a request without a session asks for gives a role or any content: every
 *   GET route of the app origin is walked.
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, test } from 'node:test';
import type { ShareView, SiteCollection } from '@openartifactsai/protocol';
import { appRouter, siteTypeRoutes } from '../src/core/app/index.ts';
import { currentRole } from '../src/core/authz/access.ts';
import { sharedRole } from '../src/core/authz/roles.ts';
import { collectionGuestCookie, guestCookie } from '../src/core/auth/session.ts';
import type { ArtifactRow, HostConfig, UserRecord } from '../src/core/types.ts';
import { cookiesSet, makeApp, type FakeOptions, type TestApp } from './app-fixture.ts';

type Person = { user: UserRecord; cookie: string };

const api = (name: string): string => `/api/open-artifacts.${name}`;
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

/** The link tokens of an artifact (`kind: 'artifact'`) or a collection, from its owner's Share view, after setting its access. */
async function linksOf(app: TestApp, owner: string, kind: 'artifact' | 'collection', id: string, access: 'link' | 'public' = 'link'): Promise<Record<'viewer' | 'commenter' | 'editor', string>> {
  const route = kind === 'artifact' ? api('artifact.share') : api('site.collection.share');
  const changed = await app.fetch(route, { cookie: owner, body: { id, access } });
  assert.equal(changed.status, 200, await changed.clone().text());
  const view = (await (await app.fetch(`${route}?id=${id}`, { cookie: owner })).json()) as ShareView;
  const out = {} as Record<'viewer' | 'commenter' | 'editor', string>;
  for (const role of ['viewer', 'commenter', 'editor'] as const) out[role] = view.links[role]!.url!.split('/s/')[1]!;
  return out;
}

async function collection(app: TestApp, owner: string, items: ArtifactRow[], title = 'Course'): Promise<SiteCollection> {
  const response = await app.fetch(api('site.collections.create'), { cookie: owner, body: { title, items: items.map((item) => ({ artifact: item.id })) } });
  assert.equal(response.status, 201, await response.clone().text());
  return ((await response.json()) as { collection: SiteCollection }).collection;
}

/** Joins a link as a guest by name (only while guests are on); the guest cookie as `name=value`. */
async function joinAsGuest(app: TestApp, token: string, cookieName: string): Promise<string> {
  const joined = await app.fetch(`/s/${token}`, { body: new URLSearchParams({ name: 'Gus' }).toString(), headers: FORM });
  assert.equal(joined.status, 303);
  const secret = cookiesSet(joined)[cookieName];
  assert.ok(secret, 'the guest cookie is set');
  return `${cookieName}=${secret}`;
}

/** Turns guests off on a running app, as a restart with `OA_GUESTS=false` would (the cached roles are dropped). */
function switchGuestsOff(app: TestApp): void {
  (app.config as HostConfig).guests = false;
  app.ctx.access.invalidate();
}

/** A sign-in redirect that comes back to `path`. */
function assertSignIn(response: Response, path: string): void {
  assert.equal(response.status, 303);
  const location = new URL(response.headers.get('location') ?? '', 'http://x');
  assert.equal(location.pathname, '/auth/sign-in');
  assert.equal(location.searchParams.get('return_to'), path);
}

/** Opens the Library event stream; `quiet` collects what arrives within `ms`. */
async function stream(app: TestApp, cookie?: string): Promise<{ quiet(ms?: number): Promise<string>; close(): void }> {
  const abort = new AbortController();
  const response = await app.fetch(api('events'), { ...(cookie ? { cookie } : {}), signal: abort.signal });
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let pending: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
  return {
    async quiet(ms = 150) {
      let seen = '';
      for (;;) {
        pending ??= reader.read();
        const step = await Promise.race([pending, new Promise<null>((done) => setTimeout(() => done(null), ms))]);
        if (!step) return seen;
        pending = null;
        if (step.done) return seen;
        seen += decoder.decode(step.value, { stream: true });
      }
    },
    close() {
      abort.abort();
      void reader.cancel().catch(() => undefined);
    },
  };
}

describe('OA_GUESTS=false', () => {
  let app: TestApp;
  let ada: Person, bea: Person;
  let board: ArtifactRow, notes: ArtifactRow;

  const start = async (options: FakeOptions = {}): Promise<void> => {
    app = await makeApp(options);
    ada = await app.person('Ada');
    bea = await app.person('Bea');
    board = await app.artifact(ada.user, { title: 'Secret board' });
    notes = await app.artifact(ada.user, { title: 'Secret notes', type: 'docs' });
  };
  afterEach(() => app.close());

  describe('a link sends someone not signed in to sign in', () => {
    beforeEach(() => start({ env: { OA_GUESTS: 'false' } }));

    it("on an artifact's link: no name form, and a posted name writes nothing", async () => {
      const { commenter } = await linksOf(app, ada.cookie, 'artifact', board.id);
      const page = await app.fetch(`/s/${commenter}?tab=t1`);
      assertSignIn(page, `/s/${commenter}?tab=t1`);
      assert.equal(page.headers.get('set-cookie'), null);
      assert.equal(page.headers.get('cache-control'), 'no-store');
      const posted = await app.fetch(`/s/${commenter}`, { body: new URLSearchParams({ name: 'Gus' }).toString(), headers: FORM });
      assertSignIn(posted, `/s/${commenter}`);
      assert.equal(posted.headers.get('set-cookie'), null);
      assert.deepEqual(await app.catalog.listGuests(board.id), [], 'no guest row');
      // A link that does not work still says so (as before; nothing about the artifact).
      assert.equal((await app.fetch('/s/AAAAAAAAAAAAAAAAAAAAAA')).status, 404);
    });

    it("on a collection's link the same; a signed-in person joins and lands on the collection", async () => {
      const c = await collection(app, ada.cookie, [board, notes]);
      const { viewer } = await linksOf(app, ada.cookie, 'collection', c.id);
      assertSignIn(await app.fetch(`/s/${viewer}`), `/s/${viewer}`);
      const posted = await app.fetch(`/s/${viewer}`, { body: new URLSearchParams({ name: 'Gus' }).toString(), headers: FORM });
      assertSignIn(posted, `/s/${viewer}`);
      assert.equal(posted.headers.get('set-cookie'), null);
      assert.deepEqual(await app.catalog.listGuests(c.id), []);

      // After signing in (the sign-in page sends them back to the link): Bea joins as herself, no cookie.
      const joined = await app.fetch(`/s/${viewer}`, { cookie: bea.cookie });
      assert.equal(joined.status, 303);
      assert.equal(joined.headers.get('location'), `/c/${c.id}`);
      assert.equal(joined.headers.get('set-cookie'), null);
      const rows = await app.catalog.listGuests(c.id);
      assert.deepEqual(rows.map((row) => row.userId), [bea.user.id]);
      const read = await app.fetch(`${api('site.collection')}?id=${c.id}`, { cookie: bea.cookie });
      assert.equal(read.status, 200);
      assert.equal(((await read.json()) as { collection: SiteCollection }).collection.role, 'viewer');
    });

    it("a signed-in person who opens an artifact's link keeps what it gives", async () => {
      const { editor } = await linksOf(app, ada.cookie, 'artifact', board.id);
      const joined = await app.fetch(`/s/${editor}`, { cookie: bea.cookie });
      assert.equal(joined.status, 303);
      assert.equal(joined.headers.get('location'), `/a/${board.id}`);
      const role = await app.fetch(`${api('artifact')}?id=${board.id}`, { cookie: bea.cookie });
      assert.equal(role.status, 200);
      assert.equal(((await role.json()) as { role: string }).role, 'editor');
      // Her row is listed as able to get in: she is a person, not a guest by name.
      const view = (await (await app.fetch(`${api('artifact.share')}?id=${board.id}`, { cookie: ada.cookie })).json()) as ShareView;
      assert.deepEqual(view.guests?.map((guest) => [guest.name, guest.active]), [['Bea', true]]);
    });
  });

  describe('guests who joined before the switch', () => {
    let artifactGuest: string, collectionGuest: string, col: SiteCollection;

    beforeEach(async () => {
      await start();
      const { commenter } = await linksOf(app, ada.cookie, 'artifact', board.id);
      artifactGuest = await joinAsGuest(app, commenter, guestCookie(app.config, board.id).name);
      col = await collection(app, ada.cookie, [notes]);
      const { viewer } = await linksOf(app, ada.cookie, 'collection', col.id);
      collectionGuest = await joinAsGuest(app, viewer, collectionGuestCookie(app.config, col.id).name);
      // While guests are on, both get in.
      assert.equal((await app.fetch(`${api('artifact')}?id=${board.id}`, { cookie: artifactGuest })).status, 200);
      assert.equal((await app.fetch(`${api('artifact')}?id=${notes.id}`, { cookie: collectionGuest })).status, 200);
      switchGuestsOff(app);
    });

    it('get nothing from their cookies: the Library API, the Shell, the collection, the link itself', async () => {
      assert.equal((await app.fetch(`${api('artifact')}?id=${board.id}`, { cookie: artifactGuest })).status, 401);
      assert.equal((await app.fetch(`${api('artifact')}?id=${notes.id}`, { cookie: collectionGuest })).status, 401);
      assert.equal((await app.fetch(`${api('site.collection')}?id=${col.id}`, { cookie: collectionGuest })).status, 401);
      assertSignIn(await app.fetch(`/a/${board.id}`, { cookie: artifactGuest }), `/a/${board.id}`);
      assertSignIn(await app.fetch(`/c/${col.id}`, { cookie: collectionGuest }), `/c/${col.id}`);
      const { commenter } = await linksOf(app, ada.cookie, 'artifact', board.id);
      assertSignIn(await app.fetch(`/s/${commenter}`, { cookie: artifactGuest }), `/s/${commenter}`);
      // Their rows stay (the owner removes them).
      assert.equal((await app.catalog.listGuests(board.id)).length, 1);
      assert.equal((await app.catalog.listGuests(col.id)).length, 1);
    });

    it('get no role for a page token naming them, on the next check', async () => {
      const [guest] = await app.catalog.listGuests(board.id);
      const [colGuest] = await app.catalog.listGuests(col.id);
      assert.equal(await app.ctx.access.role(board.id, { kind: 'guest', id: guest!.id }), null);
      assert.equal(await app.ctx.access.role(notes.id, { kind: 'guest', id: colGuest!.id }), null);
      assert.equal(await currentRole(app.catalog, app.config, board.id, { kind: 'guest', id: guest!.id }, new Date()), null);
    });

    it('are not principals of the event stream', async () => {
      const events = await stream(app, `${artifactGuest}; ${collectionGuest}`);
      try {
        await events.quiet(50);
        app.events.emit('artifact-changed', { id: board.id });
        app.events.emit('artifact-changed', { id: notes.id });
        assert.doesNotMatch(await events.quiet(), /artifacts\/changed/);
      } finally {
        events.close();
      }
    });

    it('are listed as not able to get in, can be removed, and cannot be given a role', async () => {
      const view = (await (await app.fetch(`${api('artifact.share')}?id=${board.id}`, { cookie: ada.cookie })).json()) as ShareView;
      assert.deepEqual(view.guests?.map((guest) => [guest.name, guest.active]), [['Gus', false]]);
      const id = view.guests![0]!.id;
      const refused = await app.fetch(api('artifact.share'), { cookie: ada.cookie, body: { id: board.id, guests: { [id]: 'editor' } } });
      assert.equal(refused.status, 400);
      const error = (await refused.json()) as { code: string; message: string };
      assert.equal(error.code, 'unsupported');
      assert.match(error.message, /signed in/);
      const colView = (await (await app.fetch(`${api('site.collection.share')}?id=${col.id}`, { cookie: ada.cookie })).json()) as ShareView;
      assert.deepEqual(colView.guests?.map((guest) => guest.active), [false]);
      const colRefused = await app.fetch(api('site.collection.share'), { cookie: ada.cookie, body: { id: col.id, guests: { [colView.guests![0]!.id]: 'viewer' } } });
      assert.equal(colRefused.status, 400);
      // Removing works.
      const removed = await app.fetch(api('artifact.share'), { cookie: ada.cookie, body: { id: board.id, guests: { [id]: null } } });
      assert.equal(removed.status, 200);
      assert.deepEqual(await app.catalog.listGuests(board.id), []);
    });
  });
});

describe('OA_GUESTS=false and OA_PUBLIC_ACCESS=false: nothing without a session', () => {
  let app: TestApp;

  afterEach(() => app.close());

  it('no route gives a role, content, a page token, an event or a title to a request without a session', async () => {
    const router = appRouter();
    siteTypeRoutes(router);
    // Made while both were on: links, guests by name, public artifacts and collections; then both are switched off.
    app = await makeApp({ router });
    const ada = await app.person('Ada');
    const SECRET = 'Zq-secret-title';
    const open = await app.artifact(ada.user, { title: `${SECRET} public`, generalAccess: 'public' });
    const linked = await app.artifact(ada.user, { title: `${SECRET} linked`, type: 'docs' });
    const held = await app.artifact(ada.user, { title: `${SECRET} held` });
    const { editor } = await linksOf(app, ada.cookie, 'artifact', linked.id);
    const guest = await joinAsGuest(app, editor, guestCookie(app.config, linked.id).name);
    const col = await collection(app, ada.cookie, [held, open], `${SECRET} collection`);
    const colLinks = await linksOf(app, ada.cookie, 'collection', col.id, 'public');
    const colGuest = await joinAsGuest(app, colLinks.viewer, collectionGuestCookie(app.config, col.id).name);
    // While on, an anonymous visitor sees the public collection: the check below is not empty by construction.
    assert.equal((await app.fetch(`/c/${col.id}`)).status, 200);
    (app.config as HostConfig).publicAccess = false;
    switchGuestsOff(app);

    const ids = { id: linked.id, item: held.id, token: editor };
    const askers: Array<[string, string | undefined]> = [
      ['nobody', undefined],
      ['old guest cookies', `${guest}; ${colGuest}`],
    ];
    const pathsOf = (pattern: string): string[] => {
      const path = pattern.replace(':id', pattern.startsWith('/c/') ? col.id : ids.id).replace(':item', ids.item).replace(':token', ids.token).replace(':provider', 'owner-key');
      if (pattern === '/s/:token') return [`/s/${editor}`, `/s/${colLinks.viewer}`];
      if (pattern.endsWith('/*')) return [path.replace('*', 'shell/index.html')];
      if (!pattern.startsWith('/api/')) return [path];
      // An API read: by every id it might take.
      return [linked.id, open.id, held.id, col.id].map((id) => `${path}?${new URLSearchParams({ id, artifact: id })}`);
    };
    const gets = router.routes().filter((route) => route.method === 'GET');
    // The collection page is among them, and the event stream is checked on its own below.
    assert.ok(gets.some((route) => route.pattern === '/c/:id/:item'));
    let walked = 0;
    for (const route of gets) {
      if (route.pattern === api('events')) continue;
      for (const path of pathsOf(route.pattern)) {
        for (const [who, cookie] of askers) {
          const response = await app.fetch(path, cookie ? { cookie } : {});
          walked++;
          const body = await response.text();
          const what = `${who} GET ${path} → ${response.status}`;
          assert.ok(response.status !== 200 || !body.includes(SECRET), `${what} shows a title`);
          assert.ok(!body.includes(linked.id) || path.includes(linked.id), `${what} names an artifact`);
          assert.doesNotMatch(body, /tok\d+\./, `${what} carries a page token`);
          assert.doesNotMatch(body, /"role"\s*:/, `${what} gives a role`);
          assert.equal(response.headers.getSetCookie().some((line) => /oa_c?guest_/.test(line)), false, `${what} sets a guest cookie`);
          if (/^\/(a|c|s)\//.test(path)) assert.equal(response.status, 303, `${what}: sent to sign in`);
        }
      }
    }
    assert.ok(walked > 40, `walked ${walked} requests`);

    // The event stream hears nothing about any of them.
    for (const [, cookie] of askers) {
      const events = await stream(app, cookie);
      try {
        await events.quiet(50);
        for (const id of [open.id, linked.id, held.id]) app.events.emit('artifact-changed', { id });
        assert.doesNotMatch(await events.quiet(), /artifacts\/changed/);
      } finally {
        events.close();
      }
    }

    // A page token minted earlier for a guest or for anyone (anonymous) gives no role on its next check.
    const [linkGuest] = await app.catalog.listGuests(linked.id);
    const [collectionGuest] = await app.catalog.listGuests(col.id);
    for (const [artifact, ref] of [
      [linked.id, { kind: 'guest', id: linkGuest!.id }],
      [held.id, { kind: 'guest', id: collectionGuest!.id }],
      [open.id, { kind: 'anonymous', id: 'anonymous' }],
      [held.id, { kind: 'anonymous', id: 'anonymous' }],
    ] as const) {
      assert.equal(await app.ctx.access.role(artifact, ref), null, `${ref.kind} on ${artifact}`);
    }
  });
});

test("sharedRole: a guest's link gives nothing while guests are off; a person's opened link still counts", () => {
  const link = { id: 'lnk_1', artifactId: 'art_1', role: 'editor', enabled: true } as never;
  const object = { id: 'art_1', generalAccess: 'link' as const };
  const guest = { kind: 'guest' as const, id: 'gst_1', name: 'Gus', link: 'lnk_1', artifact: 'art_1' };
  const person = { kind: 'user' as const, id: 'usr_1', name: 'Bea', siteRole: 'member' as const };
  const on = { linkMaxRole: 'editor' as const, publicAccess: true };
  assert.equal(sharedRole(guest, object, [], on, { links: [link] }).role, 'editor');
  assert.equal(sharedRole(guest, object, [], { ...on, guests: false }, { links: [link] }).role, null);
  assert.equal(sharedRole(person, object, [], { ...on, guests: false }, { links: [link], userLinks: ['lnk_1'] }).role, 'editor');
  // Public access is OA_PUBLIC_ACCESS's alone.
  assert.equal(sharedRole({ kind: 'anonymous' }, { ...object, generalAccess: 'public' }, [], { ...on, guests: false }).role, 'viewer');
});
