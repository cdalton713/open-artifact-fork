import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeApp } from './app-fixture.ts';

const LOOKUP = '/api/open-artifacts.admin.users.lookup';
const REVOKE = '/api/open-artifacts.admin.sessions.revoke';

test('a site admin can find a member by exact address or id and end their sessions and agent tokens', async () => {
  const app = await makeApp();
  try {
    const admin = await app.person('Ada', 'ada@example.com', { siteRole: 'admin' });
    const member = await app.person('Bo');
    const { id, name, email } = member.user;
    await app.catalog.createSession({ userId: id, ttlMs: 60_000 });
    const link = await app.catalog.issueAgentToken({ userId: id, label: 'Laptop', scopes: ['link'], accessTtlMs: 60_000 });
    const mcp = await app.catalog.issueAgentToken({ userId: id, label: 'Client', harness: 'mcp', scopes: ['artifacts.read'], accessTtlMs: 60_000 });
    const post = (path: string, body: unknown) => app.fetch(path, { cookie: admin.cookie, body });

    for (const user of [' Bo@Example.com ', id]) {
      const found = await post(LOOKUP, { user });
      assert.equal(found.status, 200, await found.clone().text());
      assert.equal(found.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await found.json(), { id, name, email, emailVerified: true });
    }
    assert.equal((await app.catalog.listSessions(id)).length, 2, 'looking someone up does not sign them out');

    // A new person has the same address now. The confirmation must still act on the original member.
    await app.catalog.updateUser(id, { email: null, emailVerified: false });
    const next = await app.person('Cy', email);
    const answer = await post(REVOKE, { userId: id });
    assert.equal(answer.status, 200, await answer.clone().text());
    assert.equal(answer.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await answer.json(), { sessions: 2, tokens: 2 });
    assert.equal((await app.fetch('/api/open-artifacts.auth.sessions', { cookie: member.cookie })).status, 401);
    assert.equal((await app.catalog.listSessions(id)).length, 0);
    for (const { accessToken, refreshToken } of [link, mcp]) {
      assert.equal(await app.catalog.findAgentTokenByAccess(accessToken), undefined);
      assert.equal(await app.catalog.findAgentTokenByRefresh(refreshToken), undefined);
    }
    assert.equal((await app.catalog.getUser(id))?.disabledAt, null);
    assert.equal((await app.catalog.listSessions(next.user.id)).length, 1);
    const audit = await app.catalog.listAudit({ actionPrefix: 'user.sessions_ended' });
    assert.equal(audit.length, 1);
    assert.equal(audit[0]!.actorKind, 'user');
    assert.equal(audit[0]!.actorId, admin.user.id);
    assert.deepEqual(audit[0]!.detail, { user: id, sessions: 2, tokens: 2 });
    assert.deepEqual(await (await post(REVOKE, { userId: id })).json(), { sessions: 0, tokens: 0 });
  } finally {
    await app.close();
  }
});

test('only a signed-in site admin can look up members or end sessions, and neither action accepts a protected account', async () => {
  const app = await makeApp({ env: { OA_OWNERS: 'owner@example.com' } });
  try {
    const admin = await app.person('Ada', 'ada@example.com', { siteRole: 'admin' });
    const owner = await app.person('Owner');
    const member = await app.person('Bo');
    const { accessToken } = await app.catalog.issueAgentToken({ userId: admin.user.id, label: 'Laptop', scopes: ['link'], accessTtlMs: 60_000 });
    const { cookie } = admin;
    const actions = (id: string) => [[LOOKUP, { user: id }], [REVOKE, { userId: id }]] as const;
    for (const [path, body] of actions(member.user.id)) {
      assert.equal((await app.fetch(path, { body })).status, 401);
      assert.equal((await app.fetch(path, { body, cookie: member.cookie })).status, 403);
      assert.equal((await app.fetch(path, { body, cookie, headers: { authorization: 'Bearer ' + accessToken } })).status, 401);
      assert.equal((await app.fetch(path, { body, cookie, origin: 'https://other.example' })).status, 403);
      assert.equal((await app.fetch(path, { cookie })).status, 405);
    }

    const found = await app.fetch(LOOKUP, { body: { user: member.user.id }, cookie });
    assert.equal(found.status, 200);
    await app.catalog.setSiteRole(admin.user.id, 'member');
    assert.equal((await app.fetch(REVOKE, { body: { userId: member.user.id }, cookie })).status, 403);
    await app.catalog.setSiteRole(admin.user.id, 'admin');
    await app.catalog.setSiteRole(member.user.id, 'admin');
    for (const target of [admin, owner, member]) {
      for (const [path, body] of actions(target.user.id)) {
        assert.equal((await app.fetch(path, { body, cookie })).status, 403);
      }
      assert.equal((await app.catalog.listSessions(target.user.id)).length, 1);
    }
    const inactive = await app.person('Cy');
    await app.catalog.disableUser(inactive.user.id);
    for (const [path, body] of actions(inactive.user.id)) assert.equal((await app.fetch(path, { body, cookie })).status, 403);
    assert.equal((await app.catalog.listAudit({ actionPrefix: 'user.sessions_ended' })).length, 0);
  } finally {
    await app.close();
  }
});

test('member lookup and sign-out reject missing or ambiguous input and sign-out requires a user id', async () => {
  const app = await makeApp();
  try {
    const { cookie } = await app.person('Ada', 'ada@example.com', { siteRole: 'admin' });
    const member = await app.person('Bo', null);
    const { id } = member.user;
    const post = (path: string, body: unknown) => app.fetch(path, { cookie, body });
    assert.deepEqual(await (await post(LOOKUP, { user: id })).json(), { id, name: 'Bo', email: null, emailVerified: false });
    for (const path of [LOOKUP, REVOKE]) {
      for (const body of [null, {}, [], { userId: id, user: 'a@example.com' }, { user: 42 }, { userId: false }]) {
        assert.equal((await post(path, body)).status, 400);
      }
    }
    for (const user of ['', 'bo', 'bo@', '@example.com', 'usr_']) assert.equal((await post(LOOKUP, { user })).status, 400);
    for (const userId of ['', 'bo@example.com', 'bo', 'usr_']) assert.equal((await post(REVOKE, { userId })).status, 400);
    assert.equal((await post(LOOKUP, { user: 'missing@example.com' })).status, 404);
    assert.equal((await post(REVOKE, { userId: 'usr_missing' })).status, 404);
    assert.equal((await app.catalog.listSessions(id)).length, 1);
  } finally {
    await app.close();
  }
});
