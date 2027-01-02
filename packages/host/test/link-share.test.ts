/**
 * Sharing from the linked computer (`link.share`): only with a Link token that has the `share` scope (a device
 * approval grants it; an older token gets `scope_missing` and keeps syncing), only on the token user's own artifacts,
 * and through the site's own Share panel code: the same view, checks, limits, `share.change` guard, audit entry and
 * events, with the computer named as who acted.
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, test } from 'node:test';
import { LINK_API_PREFIX, LINK_SHARE_SCOPE, type LinkDeviceStart, type LinkHello, type LinkToken, type ShareView } from '@openartifactsai/protocol';
import { appRouter, type AppCtx } from '../src/core/app/index.ts';
import type { Router } from '../src/core/http.ts';
import { linkApiRoutes } from '../src/core/link/routes.ts';
import type { LinkServices } from '../src/core/link/services.ts';
import { MCP_SCOPES } from '../src/core/mcp/metadata.ts';
import type { ArtifactRow, UserRecord } from '../src/core/types.ts';
import { makeApp, type FakeOptions, type TestApp } from './app-fixture.ts';
import { b64, makeLinkHost, type LinkHost } from './link-fixture.ts';

const LINK_SHARE = `${LINK_API_PREFIX}share`;
const SITE_SHARE = '/api/open-artifacts.artifact.share';

// ---- tokens and scopes (the Link host) -----------------------------------------------------------------------------

/** A device sign-in approved by the person behind `cookie`: the tokens it gives. */
async function deviceSignIn(host: LinkHost, cookie: string, name = 'Ada laptop'): Promise<LinkToken> {
  const started = (await (await host.fetch(`${LINK_API_PREFIX}device`, { body: { client: { name, harness: 'claude-code', version: '2.1' } } })).json()) as LinkDeviceStart;
  const approved = await host.fetch('/link/device', {
    method: 'POST',
    cookie,
    origin: host.config.appOrigin,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ user_code: started.user_code, decision: 'approve' }).toString(),
  });
  assert.equal(approved.status, 200);
  const response = await host.fetch(`${LINK_API_PREFIX}token`, { body: { grant_type: 'device_code', device_code: started.device_code } });
  assert.equal(response.status, 200);
  return (await response.json()) as LinkToken;
}

const helloOf = async (host: LinkHost, token: string): Promise<LinkHello> => (await (await host.fetch(`${LINK_API_PREFIX}hello`, { token })).json()) as LinkHello;

test('a device approval grants the share scope, says so on the page, and hello reports it', async (t) => {
  const host = await makeLinkHost({ share: { connected: () => [] } });
  t.after(() => host.close());
  const { user, cookie } = await host.person('Ada');
  const board = await host.artifact(user);

  // The approval page tells the person, in English and in Chinese.
  const started = (await (await host.fetch(`${LINK_API_PREFIX}device`, { body: { client: { name: 'Laptop' } } })).json()) as LinkDeviceStart;
  const en = await (await host.fetch(`/link/device?user_code=${started.user_code}`, { cookie })).text();
  assert.match(en, /It can also change who may open the artifacts you own here/);
  const zh = await (await host.fetch(`/link/device?user_code=${started.user_code}`, { cookie, headers: { 'accept-language': 'zh-CN' } })).text();
  assert.match(zh, /它还可以更改谁能打开你在这里拥有的 artifact/);

  const token = await deviceSignIn(host, cookie);
  const hello = await helloOf(host, token.access_token);
  assert.deepEqual(hello.scopes, ['link', LINK_SHARE_SCOPE]);
  assert.equal(hello.features?.share, 1);
  await host.catalog.setUserGroups(user.id, 'plugin:teams', ['plugin:teams:design']);
  const view = await host.fetch(`${LINK_SHARE}?id=${board.id}`, { token: token.access_token });
  assert.equal(view.status, 200);
  const cloud = ((await view.json()) as ShareView).cloud;
  assert.equal(cloud?.canManage, true);
  assert.equal(cloud?.groups, undefined);

  // A refresh keeps the scopes.
  const refreshed = await host.fetch(`${LINK_API_PREFIX}token`, { body: { grant_type: 'refresh_token', refresh_token: token.refresh_token } });
  assert.equal(refreshed.status, 200);
  const next = (await refreshed.json()) as LinkToken;
  assert.deepEqual((await helloOf(host, next.access_token)).scopes, ['link', 'share']);
  assert.deepEqual((await host.catalog.listAgentTokens(user.id)).map((row) => row.scopes), [['link', 'share']]);
  assert.equal((await host.fetch(`${LINK_SHARE}?id=${board.id}`, { token: next.access_token })).status, 200);
});

test('a token from before (link only) is refused with scope_missing, keeps syncing, and refreshing never adds the scope', async (t) => {
  const host = await makeLinkHost({ share: { connected: () => [] } });
  t.after(() => host.close());
  const { user } = await host.person('Ada');
  const board = await host.artifact(user);
  const old = await host.token(user, ['link']);

  const hello = await helloOf(host, old.access);
  assert.deepEqual(hello.scopes, ['link']);
  assert.equal(hello.features?.share, 1, 'the host offers it; this token cannot use it');

  const expectMissing = async (response: Response): Promise<void> => {
    assert.equal(response.status, 403);
    const body = (await response.json()) as { code: string; message: string; fix?: string };
    assert.equal(body.code, 'scope_missing');
    assert.match(body.message, /connected to the site before/);
    assert.match(body.fix ?? '', /Connect this computer to the site again/);
  };
  await expectMissing(await host.fetch(`${LINK_SHARE}?id=${board.id}`, { token: old.access }));
  await expectMissing(await host.call('share', old.access, { id: board.id, access: 'link' }));
  // Refused before the id is even looked at: someone else's or an unknown id gets the same answer.
  await expectMissing(await host.call('share', old.access, { id: 'art_doesnotexist0', access: 'link' }));
  assert.equal((await host.catalog.getArtifact(board.id))!.generalAccess, 'restricted');

  // Everything else still works.
  const pushed = await host.call('files', old.access, { id: board.id, writes: [{ path: 'notes.md', content: b64('hi') }] });
  assert.equal(pushed.status, 200);
  assert.equal((await host.fetch(`${LINK_API_PREFIX}manifest?id=${board.id}`, { token: old.access })).status, 200);

  // A refresh keeps it a link-only token.
  const refreshed = await host.fetch(`${LINK_API_PREFIX}token`, { body: { grant_type: 'refresh_token', refresh_token: old.refresh } });
  assert.equal(refreshed.status, 200);
  const next = (await refreshed.json()) as LinkToken;
  assert.deepEqual((await helloOf(host, next.access_token)).scopes, ['link']);
  await expectMissing(await host.fetch(`${LINK_SHARE}?id=${board.id}`, { token: next.access_token }));
});

test('only a Link token reaches it: an MCP token (even with share.read) or a share scope without link is refused', async (t) => {
  const host = await makeLinkHost({ share: { connected: () => [] } });
  t.after(() => host.close());
  const { user, cookie } = await host.person('Ada');
  const board = await host.artifact(user);
  const mcp = await host.token(user, [...MCP_SCOPES]);
  const shareOnly = await host.token(user, ['share']);
  for (const token of [mcp, shareOnly]) {
    for (const response of [await host.fetch(`${LINK_SHARE}?id=${board.id}`, { token: token.access }), await host.call('share', token.access, { id: board.id, access: 'link' })]) {
      assert.equal(response.status, 403);
      assert.equal(((await response.json()) as { code: string }).code, 'not_granted');
    }
  }
  // A session cookie is not a Link credential.
  assert.equal((await host.fetch(`${LINK_SHARE}?id=${board.id}`, { cookie })).status, 401);
  assert.equal((await host.catalog.getArtifact(board.id))!.generalAccess, 'restricted');
});

test('a host without the sharing services offers no route and says nothing of it in hello', async (t) => {
  const host = await makeLinkHost();
  t.after(() => host.close());
  const { user } = await host.person('Ada');
  const board = await host.artifact(user);
  const token = await host.token(user, ['link', 'share']);
  const hello = await helloOf(host, token.access);
  assert.equal(hello.features?.share, undefined);
  assert.deepEqual(hello.scopes, ['link', 'share']);
  assert.equal((await host.fetch(`${LINK_SHARE}?id=${board.id}`, { token: token.access })).status, 404);
});

// ---- the same Share panel (the app origin with the Link API, as the Node host mounts it) --------------------------------

type Person = { user: UserRecord; cookie: string };

/** The app origin with the Link API mounted on its router, over Link services that share the app's events. */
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
    share: { connected: (id) => app.ctx.connected(id) },
  };
  linkApiRoutes(router, services);
  return app;
}

describe('link.share is the Share panel, for the owner', () => {
  let app: TestApp;
  let ada: Person, bob: Person, eve: Person;
  let board: ArtifactRow;
  let token: { id: string; access: string };

  const linkView = async (id = board.id, bearer = token.access): Promise<Response> => app.fetch(`${LINK_SHARE}?id=${id}`, { headers: { authorization: `Bearer ${bearer}` } });
  // A daemon sends no Origin header.
  const linkChange = (body: Record<string, unknown>, bearer = token.access): Promise<Response> => app.fetch(LINK_SHARE, { body, origin: null, headers: { authorization: `Bearer ${bearer}` } });
  const siteView = async (as = ada.cookie, id = board.id): Promise<ShareView> => {
    const response = await app.fetch(`${SITE_SHARE}?id=${id}`, { cookie: as });
    assert.equal(response.status, 200);
    return (await response.json()) as ShareView;
  };
  const issue = async (user: UserRecord, scopes = ['link', 'share'], label = 'Ada laptop'): Promise<{ id: string; access: string }> => {
    const issued = await app.catalog.issueAgentToken({ userId: user.id, label, harness: 'claude-code', scopes, accessTtlMs: 3600_000 });
    return { id: issued.token.id, access: issued.accessToken };
  };

  beforeEach(async () => {
    app = await makeSite();
    ada = await app.person('Ada');
    bob = await app.person('Bob');
    eve = await app.person('Eve');
    board = await app.artifact(ada.user, { title: 'Retro' });
    token = await issue(ada.user);
  });
  afterEach(() => app.close());

  it('reads the very view the site gives the owner', async () => {
    const response = await linkView();
    assert.equal(response.status, 200);
    const fromLink = (await response.json()) as ShareView;
    assert.equal(fromLink.cloud?.canManage, true);
    assert.equal(fromLink.cloud?.owner.id, ada.user.id);
    assert.deepEqual(Object.keys(fromLink.links).sort(), ['commenter', 'editor', 'viewer']);
    assert.deepEqual(await siteView(), fromLink);
  });

  it('every field of a ShareRequest goes through and shows in the site\'s own view', async () => {
    // Links made on first look, and a guest who joined through the commenter link.
    const first = (await (await linkView()).json()) as ShareView;
    const commenterUrl = first.links.commenter!.url!;
    const links = await app.catalog.listLinks(board.id);
    const commenterLink = links.find((l) => l.role === 'commenter')!;
    await app.catalog.joinGuest(commenterLink.id, 'Gus');
    await app.catalog.joinGuest(commenterLink.id, 'Gil');
    assert.equal(((await (await linkView()).json()) as ShareView).guests?.length, 2);

    let response = await linkChange({
      id: board.id,
      access: 'link',
      members: {
        [`user:${bob.user.id}`]: 'editor',
        'email:eve@example.com': 'commenter', // a verified account: granted to the person
        'email:new@example.org': 'viewer', // nobody yet: a pending invitation
        'domain:example.org': 'viewer',
        'group:github:acme/devs': 'commenter',
      },
      settings: { viewersCanExport: false, editorsCanAskAgent: true },
      links: { viewer: false },
      reset: ['commenter'],
    });
    assert.equal(response.status, 200, await response.clone().text());
    let after = (await response.json()) as ShareView;
    assert.deepEqual(await siteView(), after, 'the answer is the site\'s own view');
    assert.equal(after.cloud?.access, 'link');
    const members = new Map(after.cloud!.members.map((m) => [m.id, m]));
    assert.equal(members.get(`user:${bob.user.id}`)?.role, 'editor');
    assert.equal(members.get(`user:${eve.user.id}`)?.role, 'commenter');
    assert.equal(members.get('email:new@example.org')?.pending, true);
    assert.equal(members.get('domain:example.org')?.role, 'viewer');
    assert.equal(members.get('group:github:acme/devs')?.role, 'commenter');
    assert.deepEqual(after.cloud?.settings, { viewersCanExport: false, editorsCanAskAgent: true });
    assert.equal(after.links.viewer?.on, false);
    assert.notEqual(after.links.commenter?.url, commenterUrl, 'reset gave the commenter link a new address');
    // The reset put the guests of the old commenter link out.
    assert.equal(after.guests?.length, 0);

    // Guests: one changes role (its link must be on), one is removed; then a member goes.
    const fresh = (await app.catalog.listLinks(board.id)).find((l) => l.role === 'commenter')!;
    const { guest: kept } = await app.catalog.joinGuest(fresh.id, 'Kim');
    const { guest: dropped } = await app.catalog.joinGuest(fresh.id, 'Dan');
    response = await linkChange({ id: board.id, guests: { [kept.id]: 'editor', [dropped.id]: null }, members: { [`user:${bob.user.id}`]: null } });
    assert.equal(response.status, 200, await response.clone().text());
    after = (await response.json()) as ShareView;
    assert.deepEqual(await siteView(), after);
    assert.deepEqual(after.guests?.map((g) => [g.name, g.role]), [['Kim', 'editor']]);
    assert.equal(after.cloud!.members.some((m) => m.id === `user:${bob.user.id}`), false);

    // The change reaches people at once: Bob lost access, Eve has hers.
    assert.equal((await app.fetch(`/api/open-artifacts.artifact?id=${board.id}`, { cookie: bob.cookie })).status, 404);
    assert.equal(((await (await app.fetch(`/api/open-artifacts.artifact?id=${board.id}`, { cookie: eve.cookie })).json()) as { role: string }).role, 'commenter');
    assert.ok(app.refreshed.includes(board.id));
    assert.ok(app.heard['access-changed'].some((e) => e.id === board.id));
  });

  it('a bad change is refused whole, as on the site', async () => {
    for (const [body, status, code] of [
      [{ lan: true }, 400, 'unsupported'],
      [{ access: 'everyone' }, 400, 'invalid_argument'],
      [{ access: 'link', members: { 'nobody:x': 'viewer' } }, 400, 'invalid_argument'],
      [{ access: 'link', guests: { nope: 'viewer' } }, 404, 'not_found'],
      [{ access: 'link', members: { [`user:${ada.user.id}`]: 'viewer' } }, 400, 'invalid_argument'],
    ] as Array<[Record<string, unknown>, number, string]>) {
      const response = await linkChange({ id: board.id, ...body });
      assert.equal(response.status, status, JSON.stringify(body));
      assert.equal(((await response.json()) as { code: string }).code, code, JSON.stringify(body));
    }
    assert.equal((await app.catalog.getArtifact(board.id))!.generalAccess, 'restricted');
    assert.equal((await app.catalog.listGrants(board.id)).length, 0);
    assert.equal((await linkChange({ access: 'link' })).status, 400, 'no id');
  });

  it('only the token user\'s own artifacts: never one shared with them, another person\'s or a trashed one', async () => {
    const bobs = await app.artifact(bob.user, { title: 'Bob\'s' });
    // Shared with Ada as an editor, even: still not hers to manage.
    await app.catalog.upsertGrant({ artifactId: bobs.id, subjectKind: 'user', subject: ada.user.id, role: 'editor', createdBy: bob.user.id });
    const trashed = await app.artifact(ada.user, { title: 'Old' });
    await app.catalog.trashArtifact(trashed.id);
    for (const id of [bobs.id, trashed.id, 'art_doesnotexist0']) {
      const read = await linkView(id);
      assert.equal(read.status, 404, id);
      assert.equal(((await read.json()) as { code: string }).code, 'not_found');
      const change = await linkChange({ id, access: 'public' });
      assert.equal(change.status, 404, id);
    }
    assert.equal((await app.catalog.getArtifact(bobs.id))!.generalAccess, 'restricted');
    assert.equal((await app.catalog.getArtifact(trashed.id))!.generalAccess, 'restricted');
    // A site admin's Link token does not manage others' artifacts either (the site's panel lets an admin, signed in).
    const admin = await app.person('Root', 'root@example.com', { siteRole: 'admin' });
    const adminToken = await issue(admin.user, ['link', 'share'], 'Root laptop');
    assert.equal((await linkChange({ id: board.id, access: 'public' }, adminToken.access)).status, 404);
  });

  it('the site\'s own Share route still refuses the Link token', async () => {
    const response = await app.fetch(SITE_SHARE, { body: { id: board.id, access: 'link' }, origin: null, headers: { authorization: `Bearer ${token.access}` } });
    assert.equal(response.status, 401);
    assert.equal((await app.catalog.getArtifact(board.id))!.generalAccess, 'restricted');
  });

  it('writes the audit entry as the person\'s linked computer, by name', async () => {
    const response = await linkChange({ id: board.id, access: 'link', members: { 'email:new@example.org': 'viewer' } });
    assert.equal(response.status, 200);
    const rows = (await app.catalog.listAudit({ artifactId: board.id })).filter((row) => row.action === 'share.change');
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.actorKind, 'agent');
    assert.equal(rows[0]!.actorId, token.id);
    assert.deepEqual(rows[0]!.detail, { access: 'link', members: { 'email:new@example.org': 'viewer' }, via: 'link', user: ada.user.id, device: 'Ada laptop' });
    // The grant is the person's.
    assert.equal((await app.catalog.listGrants(board.id))[0]!.createdBy, ada.user.id);
    // A change that changes nothing writes nothing.
    assert.equal((await linkChange({ id: board.id })).status, 200);
    assert.equal((await app.catalog.listAudit({ artifactId: board.id })).filter((row) => row.action === 'share.change').length, 1);
  });
});

describe('link.share keeps the site\'s limits', () => {
  it('OA_LINK_MAX_ROLE: a link above it is refused, and the view lists no such link', async () => {
    const app = await makeSite({ env: { OA_LINK_MAX_ROLE: 'commenter' } });
    try {
      const ada = await app.person('Ada');
      const board = await app.artifact(ada.user);
      const access = (await app.catalog.issueAgentToken({ userId: ada.user.id, label: 'Laptop', scopes: ['link', 'share'], accessTtlMs: 3600_000 })).accessToken;
      const headers = { authorization: `Bearer ${access}` };
      const view = (await (await app.fetch(`${LINK_SHARE}?id=${board.id}`, { headers })).json()) as ShareView;
      assert.deepEqual(Object.keys(view.links).sort(), ['commenter', 'viewer']);
      const refused = await app.fetch(LINK_SHARE, { body: { id: board.id, access: 'link', links: { editor: true } }, origin: null, headers });
      assert.equal(refused.status, 403);
      assert.equal(((await refused.json()) as { code: string }).code, 'not_granted');
      assert.equal((await app.catalog.getArtifact(board.id))!.generalAccess, 'restricted', 'nothing of the change applied');
      assert.equal((await app.fetch(LINK_SHARE, { body: { id: board.id, links: { commenter: true } }, origin: null, headers })).status, 200);
    } finally {
      await app.close();
    }
  });

  it('OA_SHARE_PEOPLE: a kind that is off is refused with the site\'s sentence, and nothing of the change applies', async () => {
    const app = await makeSite({ env: { OA_SHARE_PEOPLE: 'email,group' } });
    try {
      const ada = await app.person('Ada');
      const board = await app.artifact(ada.user);
      const access = (await app.catalog.issueAgentToken({ userId: ada.user.id, label: 'Laptop', scopes: ['link', 'share'], accessTtlMs: 3600_000 })).accessToken;
      const headers = { authorization: `Bearer ${access}` };
      const refused = await app.fetch(LINK_SHARE, { body: { id: board.id, access: 'link', members: { 'domain:example.org': 'viewer' } }, origin: null, headers });
      assert.equal(refused.status, 403);
      assert.deepEqual(await refused.json().then((body) => ({ code: (body as { code: string }).code, message: (body as { message: string }).message })), {
        code: 'not_granted',
        message: 'This site does not let artifacts be shared with everyone at an email domain.',
      });
      assert.equal((await app.catalog.getArtifact(board.id))!.generalAccess, 'restricted');
      assert.deepEqual(await app.catalog.listGrants(board.id), []);
      const allowed = await app.fetch(LINK_SHARE, { body: { id: board.id, members: { 'email:sam@example.org': 'viewer', 'group:github:acme/devs': 'commenter' } }, origin: null, headers });
      assert.equal(allowed.status, 200);
      assert.equal((await app.catalog.listGrants(board.id)).length, 2);
    } finally {
      await app.close();
    }
  });

  it('OA_PUBLIC_ACCESS=false: public is refused', async () => {
    const app = await makeSite({ env: { OA_PUBLIC_ACCESS: 'false' } });
    try {
      const ada = await app.person('Ada');
      const board = await app.artifact(ada.user);
      const access = (await app.catalog.issueAgentToken({ userId: ada.user.id, label: 'Laptop', scopes: ['link', 'share'], accessTtlMs: 3600_000 })).accessToken;
      const headers = { authorization: `Bearer ${access}` };
      const refused = await app.fetch(LINK_SHARE, { body: { id: board.id, access: 'public' }, origin: null, headers });
      assert.equal(refused.status, 403);
      assert.equal(((await refused.json()) as { code: string }).code, 'not_granted');
      assert.equal((await app.catalog.getArtifact(board.id))!.generalAccess, 'restricted');
      assert.equal((await app.fetch(LINK_SHARE, { body: { id: board.id, access: 'link' }, origin: null, headers })).status, 200);
    } finally {
      await app.close();
    }
  });
});

test('the share.change guard is asked with the linked computer as the principal, via link, and can refuse', async () => {
  const asked: Array<{ principal: Record<string, unknown> & { user?: { id: string } }; artifact?: { id: string }; detail: Record<string, unknown> }> = [];
  const events: Array<{ event: string; by: { kind: string; id: string | null; name?: string } }> = [];
  const guard = {
    id: 'no-public-from-computers',
    apiVersion: 1,
    guard: (input: { action: string; principal: Record<string, unknown> & { user?: { id: string } }; artifact?: { id: string }; detail: Record<string, unknown> }) => {
      if (input.action !== 'share.change') return undefined;
      asked.push(input);
      const changes = input.detail.changes as { access?: string };
      if (input.detail.via === 'link' && changes.access === 'public') return { deny: 'Make it public on the site, not from a computer.' };
      return undefined;
    },
    on: { 'share.changed': (event: { event: string; by: { kind: string; id: string | null; name?: string } }) => void events.push(event) },
  };
  const app = await makeSite({ plugins: [{ plugin: guard }] });
  try {
    const ada = await app.person('Ada');
    const board = await app.artifact(ada.user);
    const issued = await app.catalog.issueAgentToken({ userId: ada.user.id, label: 'Ada laptop', harness: 'claude-code', scopes: ['link', 'share'], accessTtlMs: 3600_000 });
    const headers = { authorization: `Bearer ${issued.accessToken}` };

    const refused = await app.fetch(LINK_SHARE, { body: { id: board.id, access: 'public' }, origin: null, headers });
    assert.equal(refused.status, 403);
    const body = (await refused.json()) as { code: string; message: string };
    assert.deepEqual([body.code, body.message], ['not_granted', 'Make it public on the site, not from a computer.']);
    assert.equal((await app.catalog.getArtifact(board.id))!.generalAccess, 'restricted');
    assert.equal((await app.catalog.listAudit({ artifactId: board.id })).filter((row) => row.action === 'share.change').length, 0);

    assert.equal(asked.length, 1);
    const [first] = asked;
    assert.equal(first!.principal.kind, 'agent');
    assert.equal(first!.principal.id, issued.token.id);
    assert.equal(first!.principal.label, 'Ada laptop');
    assert.equal(first!.principal.harness, 'claude-code');
    assert.equal(first!.principal.user?.id, ada.user.id);
    assert.equal(first!.artifact?.id, board.id);
    assert.deepEqual(first!.detail, { changes: { access: 'public' }, via: 'link' });

    // Allowed: applied, and the event names the computer.
    assert.equal((await app.fetch(LINK_SHARE, { body: { id: board.id, access: 'link' }, origin: null, headers })).status, 200);
    await app.plugins?.idle();
    assert.equal(events.length, 1);
    assert.equal(events[0]!.by.kind, 'agent');
    assert.equal(events[0]!.by.id, issued.token.id);
    assert.equal(events[0]!.by.name, 'Ada laptop (Ada)');

    // The site's own panel: the person, via site; the same guard lets it through.
    assert.equal((await app.fetch(SITE_SHARE, { cookie: ada.cookie, body: { id: board.id, access: 'public' } })).status, 200);
    assert.equal(asked.at(-1)!.principal.kind, 'user');
    assert.equal(asked.at(-1)!.detail.via, 'site');
  } finally {
    await app.close();
  }
});
