/**
 * Sharing on the app origin: the Share panel's view per role, every kind of change and its validation (a change is
 * checked whole before any of it applies), and role links at `/s/<token>` for guests and signed-in people
 * (decisions 16, 18, 20).
 */

import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import type { ArtifactView, ShareView } from '@openartifactsai/protocol';
import { cleanGuestName } from '../src/core/app/share.ts';
import { signInWith } from '../src/core/auth/accounts.ts';
import { guestCookie } from '../src/core/auth/session.ts';
import type { ArtifactRow, UserRecord } from '../src/core/types.ts';
import { cookiesSet, makeApp, type TestApp } from './app-fixture.ts';

type Person = { user: UserRecord; cookie: string };

const SHARE = '/api/open-artifacts.artifact.share';

describe('share view and changes', () => {
  let app: TestApp;
  let ada: Person, eve: Person, vic: Person;
  let board: ArtifactRow;

  beforeEach(async () => {
    app = await makeApp();
    ada = await app.person('Ada');
    eve = await app.person('Eve');
    vic = await app.person('Vic');
    board = await app.artifact(ada.user, { title: 'Retro' });
    await app.catalog.upsertGrant({ artifactId: board.id, subjectKind: 'user', subject: eve.user.id, role: 'editor', createdBy: ada.user.id });
    await app.catalog.upsertGrant({ artifactId: board.id, subjectKind: 'user', subject: vic.user.id, role: 'viewer', createdBy: ada.user.id });
  });
  afterEach(() => app.close());

  const view = async (as: string): Promise<ShareView> => {
    const response = await app.fetch(`${SHARE}?id=${board.id}`, { cookie: as });
    assert.equal(response.status, 200);
    return (await response.json()) as ShareView;
  };
  const change = (as: string, body: Record<string, unknown>): Promise<Response> => app.fetch(SHARE, { cookie: as, body: { id: board.id, ...body } });

  it('sharing an artifact with an OIDC group keeps the provider id when changing and removing the role', async () => {
    const artist = await app.person('Artist');
    const member = 'group:oidc:corp_sso:Design Team';
    await app.catalog.setUserGroups(artist.user.id, 'oidc:corp_sso', ['oidc:corp_sso:Design Team']);
    const read = () => app.fetch(`/api/open-artifacts.artifact?id=${board.id}`, { cookie: artist.cookie });
    for (const role of ['viewer', 'editor'] as const) {
      const changed = await change(ada.cookie, { members: { [member]: role } });
      assert.equal(changed.status, 200, await changed.clone().text());
      assert.equal((await view(ada.cookie)).cloud?.members.find((m) => m.id === member)?.role, role);
      assert.equal(((await (await read()).json()) as ArtifactView).role, role);
    }
    assert.equal((await change(ada.cookie, { members: { [member]: null } })).status, 200);
    assert.equal((await read()).status, 404);
  });

  it('offers the signed-in manager’s own groups and keeps the full name separate from the provider', async () => {
    const names = ['/design', 'role:admin', '设计团队'];
    for (const provider of ['plugin:teams', 'oidc:corp']) {
      const user = await signInWith({ provider, subject: 'ada', email: ada.user.email!, emailVerified: true, groups: names }, app.ctx);
      assert.equal(user.id, ada.user.id);
    }
    await app.catalog.setUserGroups(eve.user.id, 'plugin:teams', ['plugin:teams:other']);
    const choices = (await view(ada.cookie)).cloud?.groups;
    assert.deepEqual(choices, ['oidc:corp', 'plugin:teams'].flatMap(provider => names.map(label => ({ id: `group:${provider}:${label}`, label, provider }))));
    assert.equal((await view(eve.cookie)).cloud?.groups, undefined);
    const artist = await app.person('Artist');
    await signInWith({ provider: 'plugin:teams', subject: 'artist', email: artist.user.email!, emailVerified: true, groups: ['role:admin'] }, app.ctx);
    for (const { id, label, provider } of choices!) {
      const response = await change(ada.cookie, { members: { [id]: 'viewer' } });
      assert.equal(response.status, 200);
      const member = ((await response.json()) as ShareView).cloud?.members.find(m => m.id === id);
      assert.equal(member?.label, label);
      assert.equal(member?.provider, provider);
      const read = await app.fetch(`/api/open-artifacts.artifact?id=${board.id}`, { cookie: artist.cookie });
      assert.equal(read.status, id === 'group:plugin:teams:role:admin' ? 200 : 404);
      assert.equal((await change(ada.cookie, { members: { [id]: null } })).status, 200);
    }
    await signInWith({ provider: 'plugin:teams', subject: 'ada', groups: [] }, app.ctx);
    assert.deepEqual((await view(ada.cookie)).cloud?.groups, choices!.filter(group => group.provider === 'oidc:corp'), 'the next sign-in updates choices even when the role is cached');
  });

  it('also accepts a colon in a group name from a single-part provider', async () => {
    const member = 'group:cloudflare-access:role:admin';
    const response = await change(ada.cookie, { members: { [member]: 'viewer' } });
    assert.equal(response.status, 200);
    assert.equal(((await response.json()) as ShareView).cloud?.members.find(m => m.id === member)?.label, 'role:admin');
  });

  it("the owner's first look makes the three links, on (the access level is the switch), with their addresses", async () => {
    const v = await view(ada.cookie);
    assert.equal(v.lan, false);
    assert.deepEqual(Object.keys(v.links).sort(), ['commenter', 'editor', 'viewer']);
    for (const link of Object.values(v.links)) {
      assert.equal(link?.on, true);
      assert.match(link?.url ?? '', new RegExp(`^${app.config.appOrigin}/s/[A-Za-z0-9_-]{16,64}$`));
    }
    assert.equal(v.cloud?.canManage, true);
    assert.equal(v.cloud?.access, 'restricted');
    assert.deepEqual(v.cloud?.owner, { id: ada.user.id, name: 'Ada', email: 'ada@example.com' });
    assert.deepEqual(
      v.cloud?.members.map((m) => [m.id, m.role, m.email]).sort((a, b) => String(a[1]).localeCompare(String(b[1]))),
      [
        [`user:${eve.user.id}`, 'editor', 'eve@example.com'],
        [`user:${vic.user.id}`, 'viewer', 'vic@example.com'],
      ],
    );
    // A second look finds them, not new ones.
    assert.deepEqual((await view(ada.cookie)).links, v.links);
  });

  it('others see only working links up to their own role, and no member emails', async () => {
    await view(ada.cookie);
    assert.equal((await change(ada.cookie, { links: { commenter: false } })).status, 200);
    // Restricted: links do not work, so nobody else sees an address.
    let e = await view(eve.cookie);
    assert.equal(e.cloud?.canManage, false);
    assert.equal(e.links.editor?.on, true);
    assert.equal(e.links.editor?.url, undefined);
    assert.ok(e.cloud?.members.every((m) => m.email === undefined));
    assert.equal((await change(ada.cookie, { access: 'link' })).status, 200);
    e = await view(eve.cookie);
    assert.ok(e.links.editor?.url);
    assert.ok(e.links.viewer?.url);
    assert.equal(e.links.commenter?.url, undefined, 'an off link has no address');
    const v = await view(vic.cookie);
    assert.equal(v.links.editor?.url, undefined, 'a viewer cannot hand out editing');
    assert.ok(v.links.viewer?.url);
  });

  it('access: restricted, link, public; public only where the host allows it', async () => {
    for (const access of ['link', 'public', 'restricted'] as const) {
      const response = await change(ada.cookie, { access });
      assert.equal(response.status, 200);
      assert.equal(((await response.json()) as ShareView).cloud?.access, access);
    }
    assert.equal((await change(ada.cookie, { access: 'everyone' })).status, 400);
    const strict = await makeApp({ env: { OA_PUBLIC_ACCESS: 'false' } });
    try {
      const owner = await strict.person('Ann');
      const art = await strict.artifact(owner.user);
      const refused = await strict.fetch(SHARE, { cookie: owner.cookie, body: { id: art.id, access: 'public' } });
      assert.equal(refused.status, 403);
      assert.equal((await strict.catalog.getArtifact(art.id))?.generalAccess, 'restricted');
    } finally {
      await strict.close();
    }
  });

  it('members: a verified address becomes the person, others stay pending; domains, groups, removal', async () => {
    const sam = await app.catalog.createUser({ name: 'Sam', email: 'sam@example.com', emailVerified: true });
    await app.catalog.createUser({ name: 'Unverified', email: 'u@example.com', emailVerified: false });
    const response = await change(ada.cookie, {
      members: {
        'email:Sam@Example.com': 'commenter',
        'email:u@example.com': 'viewer',
        'email:new@example.org': 'editor',
        'domain:@Example.org': 'viewer',
        'group:github:acme/devs': 'commenter',
        [`user:${vic.user.id}`]: null,
      },
    });
    assert.equal(response.status, 200);
    const members = ((await response.json()) as ShareView).cloud!.members;
    const byId = new Map(members.map((m) => [m.id, m]));
    assert.equal(byId.get(`user:${sam.id}`)?.role, 'commenter');
    assert.equal(byId.get('email:u@example.com')?.pending, true);
    assert.equal(byId.get('email:new@example.org')?.role, 'editor');
    assert.equal(byId.get('domain:example.org')?.label, '@example.org');
    assert.equal(byId.get('group:github:acme/devs')?.label, 'acme/devs');
    assert.equal(byId.has(`user:${vic.user.id}`), false);
    assert.ok(app.refreshed.includes(board.id));
    assert.ok(app.heard['access-changed'].some((e) => e.id === board.id));
    const audit = await app.catalog.listAudit({ artifactId: board.id });
    assert.ok(audit.some((a) => a.action === 'share.change' && a.actorId === ada.user.id));
    // Vic lost access at once (the change bumped the grants version).
    assert.equal((await app.fetch(`/api/open-artifacts.artifact?id=${board.id}`, { cookie: vic.cookie })).status, 404);
  });

  it('an address invited before someone proved it: the row names them, and a new role changes that grant, not a second one', async () => {
    const invited = await change(ada.cookie, { members: { 'email:ann@example.com': 'commenter' } });
    assert.equal(invited.status, 200);
    // Ann signs in proving the address: she reaches the artifact through the address's grant.
    const ann = await app.person('Ann', 'ann@example.com');
    const read = async () => ((await (await app.fetch(`/api/open-artifacts.artifact?id=${board.id}`, { cookie: ann.cookie })).json()) as ArtifactView).role;
    assert.equal(await read(), 'commenter');
    const row = (await view(ada.cookie)).cloud!.members.find((m) => m.id === 'email:ann@example.com');
    assert.equal(row?.label, 'Ann');
    assert.equal(row?.email, 'ann@example.com');
    assert.equal(row?.pending, undefined, 'not "has not signed in yet"');
    // The owner makes her a viewer through that row: the same grant changes.
    assert.equal((await change(ada.cookie, { members: { 'email:Ann@Example.com': 'viewer' } })).status, 200);
    const grants = (await app.catalog.listGrants(board.id)).filter((g) => g.subject === 'ann@example.com' || g.subject === ann.user.id);
    assert.deepEqual(grants.map((g) => [g.subjectKind, g.role]), [['email', 'viewer']]);
    assert.equal(await read(), 'viewer');
    // Someone else's list does not show the address at all.
    assert.equal((await view(eve.cookie)).cloud!.members.some((m) => m.id === 'email:ann@example.com'), false);
    // Removed through the row: she has no access.
    assert.equal((await change(ada.cookie, { members: { 'email:ann@example.com': null } })).status, 200);
    assert.equal((await app.fetch(`/api/open-artifacts.artifact?id=${board.id}`, { cookie: ann.cookie })).status, 404);
  });

  it('a person with a grant of their own, added again by address: that grant changes', async () => {
    assert.equal((await change(ada.cookie, { members: { 'email:vic@example.com': 'commenter' } })).status, 200);
    const grants = (await app.catalog.listGrants(board.id)).filter((g) => g.subject === 'vic@example.com' || g.subject === vic.user.id);
    assert.deepEqual(grants.map((g) => [g.subjectKind, g.role]), [['user', 'commenter']]);
  });

  it('OA_SHARE_PEOPLE: a kind that is off is refused with a sentence; a share of it made before is listed and removable but gives nothing', async () => {
    const site = await makeApp({ env: { OA_SHARE_PEOPLE: 'email' } });
    try {
      const owner = await site.person('Ann', 'ann@example.com');
      const kim = await site.person('Kim', 'kim@acme.org');
      const art = await site.artifact(owner.user);
      await site.catalog.setUserGroups(owner.user.id, 'oidc:corp', ['oidc:corp:ops']);
      const restricted = await site.fetch(`${SHARE}?id=${art.id}`, { cookie: owner.cookie });
      assert.equal(((await restricted.json()) as ShareView).cloud?.groups, undefined);
      // Made while domains were allowed.
      await site.catalog.upsertGrant({ artifactId: art.id, subjectKind: 'domain', subject: 'acme.org', role: 'editor', createdBy: owner.user.id });
      const send = (body: Record<string, unknown>) => site.fetch(SHARE, { cookie: owner.cookie, body: { id: art.id, ...body } });
      for (const [member, sentence] of [
        ['domain:acme.org', 'This site does not let artifacts be shared with everyone at an email domain.'],
        ['group:github:acme/devs', 'This site does not let artifacts be shared with a sign-in group.'],
      ] as const) {
        const refused = await send({ members: { [member]: 'viewer', 'email:bob@example.org': 'viewer' } });
        assert.equal(refused.status, 403);
        const error = (await refused.json()) as { code: string; message: string };
        assert.equal(error.code, 'not_granted');
        assert.equal(error.message, sentence);
      }
      // Nothing of a refused change applied; the old domain share is still listed, but gives Kim nothing.
      let members = (((await (await site.fetch(`${SHARE}?id=${art.id}`, { cookie: owner.cookie })).json()) as ShareView).cloud!.members).map((m) => m.id);
      assert.deepEqual(members, ['domain:acme.org']);
      assert.equal((await site.fetch(`/api/open-artifacts.artifact?id=${art.id}`, { cookie: kim.cookie })).status, 404);
      // Nor can it be given another role; it can be removed, and an email share still works.
      assert.equal((await send({ members: { 'domain:acme.org': 'viewer' } })).status, 403);
      const done = await send({ members: { 'domain:acme.org': null, 'email:kim@acme.org': 'commenter' } });
      assert.equal(done.status, 200);
      members = ((await done.json()) as ShareView).cloud!.members.map((m) => m.id);
      assert.deepEqual(members, [`user:${kim.user.id}`]);
      assert.equal((await site.fetch(`/api/open-artifacts.artifact?id=${art.id}`, { cookie: kim.cookie })).status, 200);
    } finally {
      await site.close();
    }
    // With the same domain share, a site that allows domains gives Kim the role.
    const open = await makeApp();
    try {
      const owner = await open.person('Ann', 'ann@example.com');
      const kim = await open.person('Kim', 'kim@acme.org');
      const art = await open.artifact(owner.user);
      await open.catalog.upsertGrant({ artifactId: art.id, subjectKind: 'domain', subject: 'acme.org', role: 'editor', createdBy: owner.user.id });
      assert.equal((await open.fetch(`/api/open-artifacts.artifact?id=${art.id}`, { cookie: kim.cookie })).status, 200);
    } finally {
      await open.close();
    }
    // `none`: nobody by name, a person with an account here included.
    const closed = await makeApp({ env: { OA_SHARE_PEOPLE: 'none' } });
    try {
      const owner = await closed.person('Ann', 'ann@example.com');
      const kim = await closed.person('Kim', 'kim@acme.org');
      const art = await closed.artifact(owner.user);
      for (const member of ['email:kim@acme.org', `user:${kim.user.id}`, 'email:new@example.org']) {
        const refused = await closed.fetch(SHARE, { cookie: owner.cookie, body: { id: art.id, members: { [member]: 'viewer' } } });
        assert.equal(refused.status, 403);
        assert.equal(((await refused.json()) as { message: string }).message, 'This site does not let artifacts be shared with a person by name or email address.');
      }
      assert.deepEqual(await closed.catalog.listGrants(art.id), []);
    } finally {
      await closed.close();
    }
  });

  it('refuses a bad change whole: nothing of it applies', async () => {
    const bad: Array<[Record<string, unknown>, number]> = [
      [{ lan: true }, 400],
      [{ lan: 'yes' }, 400],
      [{ members: { 'email:not-an-address': 'viewer' } }, 400],
      [{ members: { 'phone:123': 'viewer' } }, 400],
      [{ members: { [`user:${ada.user.id}`]: 'viewer' } }, 400],
      [{ members: { 'email:ada@example.com': 'viewer' } }, 400],
      [{ members: { 'user:usr_nobody': 'viewer' } }, 400],
      [{ members: { 'email:x@example.com': 'owner' } }, 400],
      [{ members: { 'group:nogroup': 'viewer' } }, 400],
      [{ members: { 'group:plugin::team': 'viewer' } }, 400],
      [{ members: { 'group:plugin:bad id:team': 'viewer' } }, 400],
      [{ members: { 'group:oidc:corp:': 'viewer' } }, 400],
      [{ members: { 'group:oidc:corp:  ': 'viewer' } }, 400],
      [{ members: { 'group:oidc:corp:de\u0000vs': 'viewer' } }, 400],
      [{ members: { 'group:github:acme\nteam': 'viewer' } }, 400],
      [{ members: { [`group:plugin:teams:${'a'.repeat(201)}`]: 'viewer' } }, 400],
      [{ members: 'eve' }, 400],
      [{ members: Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`email:p${i}@example.com`, 'viewer'])) }, 400],
      [{ settings: { viewersCanExport: 'no' } }, 400],
      [{ settings: { somethingElse: true } }, 400],
      [{ links: { owner: true } }, 400],
      [{ links: { editor: 'on' } }, 400],
      [{ reset: 'owner' }, 400],
      [{ guests: { gst_nobody: null } }, 404],
      [{ guests: [] }, 400],
    ];
    for (const [body, code] of bad) {
      const response = await change(ada.cookie, { access: 'link', ...body });
      assert.equal(response.status, code, JSON.stringify(body));
      assert.equal((await app.catalog.getArtifact(board.id))?.generalAccess, 'restricted', `applied part of ${JSON.stringify(body)}`);
    }
    assert.equal((await app.fetch(SHARE, { cookie: ada.cookie, body: ['not', 'an', 'object'] })).status, 400);
    assert.equal((await app.fetch(SHARE, { cookie: ada.cookie, body: '{', headers: { 'content-type': 'application/json' } })).status, 400);
    assert.equal(app.refreshed.length, 0);
  });

  it('settings, links, reset and guests, and the link cap of the host', async () => {
    let response = await change(ada.cookie, { settings: { viewersCanExport: false, editorsCanAskAgent: true } });
    assert.deepEqual(((await response.json()) as ShareView).cloud?.settings, { viewersCanExport: false, editorsCanAskAgent: true });
    response = await change(ada.cookie, { access: 'link', links: { commenter: true } });
    const before = (await response.json()) as ShareView;
    assert.equal(before.links.commenter?.on, true);
    const { link } = { link: (await app.catalog.listLinks(board.id)).find((l) => l.role === 'commenter')! };
    const { guest } = await app.catalog.joinGuest(link.id, 'Gus');
    response = await change(ada.cookie, { reset: ['commenter'] });
    const afterReset = (await response.json()) as ShareView;
    assert.notEqual(afterReset.links.commenter?.url, before.links.commenter?.url);
    assert.equal(afterReset.guests?.length, 0, 'a reset removes the guests of the link');
    assert.equal(await app.catalog.getGuest(guest.id), undefined);

    const { guest: gia } = await app.catalog.joinGuest(link.id, 'Gia');
    assert.equal((await change(ada.cookie, { links: { editor: false } })).status, 200);
    assert.equal((await change(ada.cookie, { guests: { [gia.id]: 'editor' } })).status, 409, 'the editor link is off');
    response = await change(ada.cookie, { links: { editor: true }, guests: { [gia.id]: 'editor' } });
    assert.equal(response.status, 200);
    assert.equal(((await response.json()) as ShareView).guests?.find((g) => g.id === gia.id)?.role, 'editor');
    app.online.set(board.id, [{ kind: 'guest', id: gia.id }]);
    assert.equal((await view(ada.cookie)).guests?.find((g) => g.id === gia.id)?.online, true);
    response = await change(ada.cookie, { guests: { [gia.id]: null } });
    assert.equal(((await response.json()) as ShareView).guests?.length, 0);

    const capped = await makeApp({ env: { OA_LINK_MAX_ROLE: 'commenter' } });
    try {
      const owner = await capped.person('Ann');
      const art = await capped.artifact(owner.user);
      const v = (await (await capped.fetch(`${SHARE}?id=${art.id}`, { cookie: owner.cookie })).json()) as ShareView;
      assert.deepEqual(Object.keys(v.links).sort(), ['commenter', 'viewer']);
      assert.equal((await capped.fetch(SHARE, { cookie: owner.cookie, body: { id: art.id, links: { editor: true } } })).status, 403);
      assert.equal((await capped.fetch(SHARE, { cookie: owner.cookie, body: { id: art.id, links: { editor: false } } })).status, 200);
    } finally {
      await capped.close();
    }
  });

  it('an empty change answers the view without bumping anything', async () => {
    const response = await change(ada.cookie, {});
    assert.equal(response.status, 200);
    assert.equal(app.refreshed.length, 0);
  });
});

describe('share links', () => {
  let app: TestApp;
  let ada: Person, eve: Person, sam: Person;
  let board: ArtifactRow;
  let tokens: Record<'editor' | 'commenter' | 'viewer', string>;

  before(async () => {
    app = await makeApp();
    ada = await app.person('Ada');
    eve = await app.person('Eve');
    sam = await app.person('Sam');
  });
  after(() => app.close());

  beforeEach(async () => {
    board = await app.artifact(ada.user, { title: 'Retro', generalAccess: 'link' });
    await app.catalog.upsertGrant({ artifactId: board.id, subjectKind: 'user', subject: eve.user.id, role: 'editor', createdBy: ada.user.id });
    tokens = {} as typeof tokens;
    for (const role of ['editor', 'commenter', 'viewer'] as const) tokens[role] = (await app.catalog.createLink(board.id, role, { enabled: role !== 'editor' })).token;
  });

  const join = async (token: string, name: string, origin?: string | null): Promise<Response> =>
    app.fetch(`/s/${token}`, { body: new URLSearchParams({ name }).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' }, ...(origin === undefined ? {} : { origin }) });

  it('a guest: the name form, then a cookie for this artifact only and the Shell as a commenter', async () => {
    const form = await app.fetch(`/s/${tokens.commenter}`);
    assert.equal(form.status, 200);
    const html = await form.text();
    assert.ok(html.includes('comment on'));
    assert.ok(html.includes('Retro'));
    assert.ok(html.includes('/auth/sign-in?return_to='));
    assert.equal(form.headers.get('x-frame-options'), 'DENY');

    const joined = await join(tokens.commenter, '  <b>Gus</b>\n the guest ');
    assert.equal(joined.status, 303);
    assert.equal(joined.headers.get('location'), `/a/${board.id}`);
    const name = guestCookie(app.config, board.id).name;
    const secret = cookiesSet(joined)[name];
    assert.ok(secret);
    const line = joined.headers.getSetCookie()[0]!;
    assert.match(line, /HttpOnly/);
    assert.match(line, /SameSite=Lax/);
    assert.match(line, /Path=\//);
    const cookie = `${name}=${secret}`;
    const guests = await app.catalog.listGuests(board.id);
    assert.equal(guests.length, 1);
    assert.equal(guests[0]!.name, 'bGus/b the guest');
    assert.equal((await (await app.fetch(`/api/open-artifacts.artifact?id=${board.id}`, { cookie })).json() as ArtifactView).role, 'commenter');
    // Back through the link: straight in.
    const again = await app.fetch(`/s/${tokens.commenter}`, { cookie });
    assert.equal(again.status, 303);
    // Through another link: the form (a different role is a different join).
    assert.equal((await app.fetch(`/s/${tokens.viewer}`, { cookie })).status, 200);
    const other = await app.artifact(ada.user, { generalAccess: 'link' });
    assert.equal((await app.fetch(`/api/open-artifacts.artifact?id=${other.id}`, { cookie })).status, 401);
  });

  // #212: kept on a phone's home screen from the name form, a design's preview opens as an app of its own. The script
  // runs only at `#preview-…`; its manifest is a `data:` address, which no other of these pages may load.
  it('a design’s name form can make its preview a home-screen app; another type’s cannot', async () => {
    const canvas = await app.artifact(ada.user, { type: 'design', title: 'Checkout', generalAccess: 'link' });
    const { token } = await app.catalog.createLink(canvas.id, 'viewer', { enabled: true });
    const form = await app.fetch(`/s/${token}`);
    const html = await form.text();
    const csp = form.headers.get('content-security-policy') ?? '';
    assert.match(html, /<script>[^<]*#preview-[^<]*<\/script>/);
    assert.match(html, /viewport-fit=cover/);
    assert.doesNotMatch(html.slice(0, html.indexOf('<script>')), /viewport-fit|manifest|apple-mobile/, 'nothing in the page itself');
    assert.match(csp, /script-src( 'sha256-[^']+')+;/);
    assert.match(csp, /manifest-src data:;/);
    const plain = await app.fetch(`/s/${tokens.commenter}`);
    assert.doesNotMatch(await plain.text(), /<script>[^<]*#preview-/);
    assert.doesNotMatch(plain.headers.get('content-security-policy') ?? '', /manifest-src/);
  });

  it('a signed-in person joins without a form or cookie, once, and the artifact is in their list', async () => {
    const response = await app.fetch(`/s/${tokens.commenter}`, { cookie: sam.cookie });
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), `/a/${board.id}`);
    assert.deepEqual(response.headers.getSetCookie(), []);
    assert.equal((await app.fetch(`/s/${tokens.commenter}`, { cookie: sam.cookie })).status, 303);
    assert.equal((await app.catalog.listUserGuests(sam.user.id, board.id)).length, 1);
    const list = ((await (await app.fetch('/api/open-artifacts.artifacts', { cookie: sam.cookie })).json()) as { artifacts: ArtifactView[] }).artifacts;
    assert.equal(list.find((a) => a.id === board.id)?.role, 'commenter');
    assert.ok(app.heard['access-changed'].some((e) => e.id === board.id));
    // The share panel shows them as a guest with their user ref.
    app.online.set(board.id, [{ kind: 'user', id: sam.user.id }]);
    const v = (await (await app.fetch(`${SHARE}?id=${board.id}`, { cookie: ada.cookie })).json()) as ShareView;
    assert.equal(v.guests?.find((g) => g.name === 'Sam')?.online, true);
    // A higher link raises them; a POST from a signed-in person also joins as them, not as a cookie guest.
    await app.catalog.setLinkEnabled((await app.catalog.listLinks(board.id)).find((l) => l.role === 'editor')!.id, true);
    const up = await join(tokens.editor, 'ignored');
    assert.equal(up.status, 303);
  });

  it('someone who already has the role gets no guest row', async () => {
    assert.equal((await app.fetch(`/s/${tokens.commenter}`, { cookie: eve.cookie })).status, 303);
    assert.equal((await app.catalog.listUserGuests(eve.user.id, board.id)).length, 0);
    assert.equal((await app.fetch(`/s/${tokens.commenter}`, { cookie: ada.cookie })).status, 303);
    assert.equal((await app.catalog.listGuests(board.id)).length, 0);
  });

  it('dead links: off, made up, malformed, over the host maximum, restricted, trashed — all the same page', async () => {
    const dead = async (path: string, as?: string): Promise<void> => {
      const response = await app.fetch(path, as ? { cookie: as } : {});
      assert.equal(response.status, 404, path);
      assert.ok((await response.text()).includes('This link does not work'));
    };
    await dead(`/s/${tokens.editor}`);
    await dead(`/s/${tokens.editor}`, sam.cookie);
    await dead('/s/AAAAAAAAAAAAAAAAAAAAAAAA');
    await dead('/s/short');
    await dead('/s/%3Cscript%3E');
    assert.equal((await join(tokens.editor, 'Gus')).status, 404);
    assert.equal((await app.catalog.listGuests(board.id)).length, 0);

    await app.catalog.setGeneralAccess(board.id, 'restricted');
    await dead(`/s/${tokens.commenter}`);
    await dead(`/s/${tokens.commenter}`, sam.cookie);
    await app.catalog.setGeneralAccess(board.id, 'link');
    await app.catalog.trashArtifact(board.id);
    await dead(`/s/${tokens.commenter}`);
    await app.catalog.restoreArtifact(board.id);

    const capped = await makeApp({ env: { OA_LINK_MAX_ROLE: 'viewer' } });
    try {
      const owner = await capped.person('Ann');
      const art = await capped.artifact(owner.user, { generalAccess: 'link' });
      const { token } = await capped.catalog.createLink(art.id, 'commenter');
      assert.equal((await capped.fetch(`/s/${token}`)).status, 404);
    } finally {
      await capped.close();
    }
  });

  it('restricting the artifact turns off what link guests and link members had', async () => {
    const joined = await join(tokens.commenter, 'Gus');
    const cookie = Object.entries(cookiesSet(joined)).map(([k, v]) => `${k}=${v}`).join('; ');
    await app.fetch(`/s/${tokens.commenter}`, { cookie: sam.cookie });
    assert.equal((await app.fetch(`/api/open-artifacts.artifact?id=${board.id}`, { cookie })).status, 200);
    assert.equal((await app.fetch(SHARE, { cookie: ada.cookie, body: { id: board.id, access: 'restricted' } })).status, 200);
    // The guest still is who they were (their row stays), but they reach nothing.
    assert.equal((await app.fetch(`/api/open-artifacts.artifact?id=${board.id}`, { cookie })).status, 404);
    assert.equal((await app.fetch(`/a/${board.id}`, { cookie })).status, 403);
    assert.equal((await app.fetch(`/api/open-artifacts.artifact?id=${board.id}`, { cookie: sam.cookie })).status, 404);
    const list = ((await (await app.fetch('/api/open-artifacts.artifacts', { cookie: sam.cookie })).json()) as { artifacts: ArtifactView[] }).artifacts;
    assert.ok(!list.some((a) => a.id === board.id));
    assert.equal((await app.fetch(SHARE, { cookie: ada.cookie, body: { id: board.id, access: 'link' } })).status, 200);
    assert.equal((await app.fetch(`/api/open-artifacts.artifact?id=${board.id}`, { cookie: sam.cookie })).status, 200);
  });

  it('a reset drops both kinds of guest at once', async () => {
    const joined = await join(tokens.commenter, 'Gus');
    const cookie = Object.entries(cookiesSet(joined)).map(([k, v]) => `${k}=${v}`).join('; ');
    await app.fetch(`/s/${tokens.commenter}`, { cookie: sam.cookie });
    assert.equal((await app.fetch(SHARE, { cookie: ada.cookie, body: { id: board.id, reset: 'commenter' } })).status, 200);
    assert.equal((await app.fetch(`/api/open-artifacts.artifact?id=${board.id}`, { cookie })).status, 401);
    assert.equal((await app.fetch(`/a/${board.id}`, { cookie })).status, 303);
    assert.equal((await app.fetch(`/api/open-artifacts.artifact?id=${board.id}`, { cookie: sam.cookie })).status, 404);
    assert.equal((await app.fetch(`/s/${tokens.commenter}`)).status, 404, 'the old address is dead');
  });

  it('a join from another site is refused and joins nobody', async () => {
    assert.equal((await join(tokens.commenter, 'Mallory', 'https://evil.example')).status, 403);
    const crossSite = await app.fetch(`/s/${tokens.commenter}`, {
      body: 'name=Mallory',
      origin: null,
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'cross-site' },
    });
    assert.equal(crossSite.status, 403);
    assert.equal((await app.catalog.listGuests(board.id)).length, 0);
  });

  it('joins from the form exactly as a browser posts it, and refuses a cross-site one with a page', async () => {
    // The join page is `Referrer-Policy: same-origin`; under the old `no-referrer` Chromium sent `Origin: null`.
    const form = await app.fetch(`/s/${tokens.commenter}`);
    assert.equal(form.headers.get('referrer-policy'), 'same-origin');
    const browser = { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', accept: 'text/html,application/xhtml+xml' };
    const fromNullOrigin = await app.fetch(`/s/${tokens.commenter}`, { body: 'name=Gus', origin: 'null', headers: { ...browser, 'sec-fetch-site': 'same-origin' } });
    assert.equal(fromNullOrigin.status, 303);
    assert.equal(fromNullOrigin.headers.get('location'), `/a/${board.id}`);
    const evil = await app.fetch(`/s/${tokens.commenter}`, { body: 'name=Mallory', origin: 'https://evil.example', headers: { ...browser, 'sec-fetch-site': 'cross-site', 'accept-language': 'zh-CN' } });
    assert.equal(evil.status, 403);
    assert.match(evil.headers.get('content-type') ?? '', /^text\/html/);
    const page = await evil.text();
    assert.ok(page.includes('不允许这样做'), page);
    assert.ok(!page.trimStart().startsWith('{'));
    assert.deepEqual((await app.catalog.listGuests(board.id)).map((g) => g.name), ['Gus']);
  });

  it('a Docs link passes its tab and comment on, and nothing else', async () => {
    const docs = await app.artifact(ada.user, { type: 'docs', generalAccess: 'link' });
    const { token } = await app.catalog.createLink(docs.id, 'viewer');
    const response = await app.fetch(`/s/${token}?tab=t_1&comment=c-2&evil=1`, { cookie: sam.cookie });
    assert.equal(response.headers.get('location'), `/a/${docs.id}?tab=t_1&comment=c-2`);
    const odd = await app.fetch(`/s/${token}?tab=${encodeURIComponent('//evil.example')}`, { cookie: sam.cookie });
    assert.equal(odd.headers.get('location'), `/a/${docs.id}`);
    const board2 = await app.fetch(`/s/${tokens.viewer}?tab=t_1`, { cookie: sam.cookie });
    assert.equal(board2.headers.get('location'), `/a/${board.id}`);
  });
});

it('guest names are cleaned', () => {
  assert.equal(cleanGuestName('  Ada \n Lovelace '), 'Ada Lovelace');
  assert.equal(cleanGuestName('<script>"x"</script>'), 'scriptx/script');
  assert.equal(cleanGuestName('x'.repeat(100)).length, 40);
  assert.equal(cleanGuestName(7), '');
});
