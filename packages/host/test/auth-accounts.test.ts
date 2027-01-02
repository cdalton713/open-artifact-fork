import assert from 'node:assert/strict';
import { test } from 'node:test';
import { signInWith } from '../src/core/auth/accounts.ts';
import { SignInError } from '../src/core/auth/errors.ts';
import type { ExternalIdentity } from '../src/core/auth/provider.ts';
import { makeHost, type TestHost } from './auth-fixture.ts';

async function withHost(env: Record<string, string>, body: (host: TestHost) => Promise<void>): Promise<void> {
  const host = await makeHost(env);
  try {
    await body(host);
  } finally {
    await host.close();
  }
}

const person = (subject: string, email?: string, verified = true, extra: Partial<ExternalIdentity> = {}): ExternalIdentity => ({
  provider: 'oidc:corp',
  subject,
  ...(email ? { email, emailVerified: verified } : {}),
  name: subject,
  ...extra,
});

async function refused(promise: Promise<unknown>, reason: string): Promise<void> {
  await assert.rejects(promise, (e: unknown) => e instanceof SignInError && e.reason === reason);
}

/** An artifact owned by a fresh user, to hang grants on. */
async function artifact(host: TestHost): Promise<string> {
  const owner = await host.catalog.createUser({ name: 'Owner', email: `owner-${Math.random()}@x.example`, emailVerified: true });
  return (await host.catalog.createArtifact({ type: 'html', title: 'T', ownerUser: owner.id })).id;
}

test('owners-only: only OA_OWNERS emails, and only verified', async () => {
  await withHost({ OA_SIGNUP: 'owners-only', OA_OWNERS: 'boss@x.example' }, async (host) => {
    await refused(signInWith(person('a', 'someone@x.example'), host.ctx), 'not_invited');
    await refused(signInWith(person('b', 'boss@x.example', false), host.ctx), 'not_invited');
    await refused(signInWith(person('c'), host.ctx), 'not_invited');
    const boss = await signInWith(person('d', 'Boss@X.example'), host.ctx);
    assert.equal(boss.siteRole, 'admin');
  });
});

test('invite: owners, a pending email grant, a domain grant, a group grant; nothing else', async () => {
  await withHost({ OA_SIGNUP: 'invite', OA_OWNERS: 'boss@x.example' }, async (host) => {
    await refused(signInWith(person('stranger', 'stranger@y.example'), host.ctx), 'not_invited');
    const id = await artifact(host);
    await host.catalog.upsertGrant({ artifactId: id, subjectKind: 'email', subject: 'Invited@Y.example', role: 'viewer', createdBy: 'x' });
    await refused(signInWith(person('inv-unverified', 'invited@y.example', false), host.ctx), 'not_invited');
    assert.equal((await signInWith(person('inv', 'invited@y.example'), host.ctx)).email, 'invited@y.example');
    await host.catalog.upsertGrant({ artifactId: id, subjectKind: 'domain', subject: 'team.example', role: 'viewer', createdBy: 'x' });
    assert.ok(await signInWith(person('dom', 'anyone@team.example'), host.ctx));
    await refused(signInWith(person('dom2', 'anyone@team.example.evil'), host.ctx), 'not_invited');
    await host.catalog.upsertGrant({ artifactId: id, subjectKind: 'group', subject: 'oidc:corp:eng', role: 'viewer', createdBy: 'x' });
    assert.ok(await signInWith(person('grp', undefined, true, { groups: ['eng'] }), host.ctx));
    await refused(signInWith(person('grp2', undefined, true, { groups: ['sales'] }), host.ctx), 'not_invited');
    // An expired invitation does not count.
    await host.catalog.upsertGrant({ artifactId: id, subjectKind: 'email', subject: 'late@y.example', role: 'viewer', createdBy: 'x', expiresAt: '2020-01-01T00:00:00.000Z' });
    await refused(signInWith(person('late', 'late@y.example'), host.ctx), 'not_invited');
    assert.equal((await signInWith(person('boss', 'boss@x.example'), host.ctx)).siteRole, 'admin');
  });
});

test('domain:<d>: that domain (verified) and owners', async () => {
  await withHost({ OA_SIGNUP: 'domain:corp.example', OA_OWNERS: 'boss@x.example' }, async (host) => {
    assert.ok(await signInWith(person('a', 'a@corp.example'), host.ctx));
    await refused(signInWith(person('b', 'b@corp.example', false), host.ctx), 'not_invited');
    await refused(signInWith(person('c', 'c@sub.corp.example.org'), host.ctx), 'not_invited');
    await refused(signInWith(person('d', 'd@evilcorp.example'), host.ctx), 'not_invited');
    assert.ok(await signInWith(person('boss', 'boss@x.example'), host.ctx));
  });
});

test('open: anyone, even without an email', async () => {
  await withHost({ OA_SIGNUP: 'open' }, async (host) => {
    assert.ok(await signInWith(person('nobody'), host.ctx));
    assert.ok(await signInWith(person('unverified', 'u@z.example', false), host.ctx));
  });
});

test('with no owners configured the first user ever is the admin; later ones are members', async () => {
  await withHost({ OA_SIGNUP: 'open' }, async (host) => {
    assert.equal((await signInWith(person('first', 'first@x.example'), host.ctx)).siteRole, 'admin');
    assert.equal((await signInWith(person('second', 'second@x.example'), host.ctx)).siteRole, 'member');
  });
});

test('owners are admins, and are promoted when they already had an account; the first user is not admin when owners are configured', async () => {
  await withHost({ OA_SIGNUP: 'open', OA_OWNERS: 'boss@x.example' }, async (host) => {
    assert.equal((await signInWith(person('first', 'first@x.example'), host.ctx)).siteRole, 'member');
    const pre = await host.catalog.createUser({ name: 'Boss', email: 'boss@x.example', emailVerified: true });
    const boss = await signInWith(person('boss-sub', 'boss@x.example'), host.ctx);
    assert.equal(boss.id, pre.id);
    assert.equal(boss.siteRole, 'admin');
  });
});

test('accounts link only on a verified email; known identities come back to the same user; name and avatar follow', async () => {
  await withHost({ OA_SIGNUP: 'open' }, async (host) => {
    const ada = await signInWith(person('ada-oidc', 'ada@x.example'), host.ctx);
    const viaGithub = await signInWith({ provider: 'github', subject: '1', email: 'ada@x.example', emailVerified: true, name: 'Ada GH', avatar: 'https://a/1.png' }, host.ctx);
    assert.equal(viaGithub.id, ada.id, 'linked by verified email');
    assert.equal(viaGithub.name, 'Ada GH');
    assert.equal(viaGithub.avatar, 'https://a/1.png');
    assert.equal((await host.catalog.listIdentities(ada.id)).length, 2);

    const impostor = await signInWith({ provider: 'github', subject: '2', email: 'ada@x.example', emailVerified: false, name: 'Not Ada' }, host.ctx);
    assert.notEqual(impostor.id, ada.id, 'an unverified email never links');
    assert.equal(impostor.email, null);

    const again = await signInWith(person('ada-oidc', 'ada@x.example', true, { name: 'Ada L.' }), host.ctx);
    assert.equal(again.id, ada.id);
    assert.equal(again.name, 'Ada L.');
  });
});

test('a verified owner gets a separate account when another identity has the address unverified', async () => {
  await withHost({ OA_SIGNUP: 'open', OA_OWNERS: 'boss@x.example' }, async (host) => {
    const member = person('member', 'Boss@X.example', false);
    const owner = person('42', 'boss@x.example', true, { provider: 'github' });
    const first = await signInWith(member, host.ctx);
    assert.equal(first.email, 'boss@x.example');
    assert.equal(first.emailVerified, false);

    const boss = await signInWith(owner, host.ctx);
    assert.notEqual(boss.id, first.id);
    assert.equal(boss.email, 'boss@x.example');
    assert.equal(boss.emailVerified, true);
    assert.equal(boss.siteRole, 'admin');

    const again = await signInWith(member, host.ctx);
    assert.equal(again.id, first.id);
    assert.equal(again.email, null);
    assert.equal(again.emailVerified, false);
    assert.equal(again.siteRole, 'member');
    assert.equal((await signInWith(owner, host.ctx)).id, boss.id);
  });
});

test('an unverified address grants no invitation and stays in place on refusal', async () => {
  await withHost({ OA_SIGNUP: 'invite' }, async (host) => {
    const id = await artifact(host);
    await host.catalog.upsertGrant({ artifactId: id, subjectKind: 'group', subject: 'oidc:corp:eng', role: 'viewer', createdBy: 'x' });
    const member = await signInWith(person('member', 'ada@x.example', false, { groups: ['eng'] }), host.ctx);
    const other = person('ada', 'ada@x.example');
    await refused(signInWith(other, host.ctx), 'not_invited');
    assert.equal(await host.catalog.findIdentity(other.provider, other.subject), undefined);
    assert.deepEqual(await host.catalog.getUser(member.id), member);
  });
});

test('the same identity can verify its own address on a later sign-in', async () => {
  await withHost({ OA_SIGNUP: 'open' }, async (host) => {
    const first = await signInWith(person('ada', 'ada@x.example', false), host.ctx);
    const verified = await signInWith(person('ada', 'ada@x.example'), host.ctx);
    assert.equal(verified.id, first.id);
    assert.equal(verified.email, 'ada@x.example');
    assert.equal(verified.emailVerified, true);
  });
});

test('an existing user without an email can claim an unverified address without merging identities', async () => {
  await withHost({ OA_SIGNUP: 'open' }, async (host) => {
    const { catalog, ctx } = host;
    const email = 'ada@x.example';
    const ada = await signInWith(person('ada'), ctx);
    const other = await signInWith(person('other', email, false), ctx);
    const moves: unknown[] = [];
    catalog.onAudit = (event) => moves.push(event.detail);
    const verified = await signInWith(person('ada', email), ctx);
    assert.equal(verified.id, ada.id);
    assert.equal(verified.email, email);
    assert.equal(verified.emailVerified, true);
    assert.equal((await catalog.getUser(other.id))?.email, null);
    assert.deepEqual(moves, [{ email, from: other.id, to: ada.id }]);
  });
});

test('groups are stored per provider as <provider>:<group>', async () => {
  await withHost({ OA_SIGNUP: 'open' }, async (host) => {
    const u = await signInWith(person('g', 'g@x.example', true, { groups: ['eng'] }), host.ctx);
    await signInWith({ provider: 'oidc:other', subject: 'g2', email: 'g@x.example', emailVerified: true, groups: ['ops'] }, host.ctx);
    assert.deepEqual(await host.catalog.userGroups(u.id), ['oidc:corp:eng', 'oidc:other:ops']);
    await signInWith(person('g', 'g@x.example', true, { groups: ['design'] }), host.ctx);
    assert.deepEqual(await host.catalog.userGroups(u.id), ['oidc:corp:design', 'oidc:other:ops']);
    await signInWith(person('g', 'g@x.example'), host.ctx);
    assert.deepEqual(await host.catalog.userGroups(u.id), ['oidc:other:ops'], 'a sign-in without groups clears that provider’s');
  });
});

test('sign-in remembers exact group names, ignoring invalid claims without shortening them into other groups', async () => {
  await withHost({ OA_SIGNUP: 'open' }, async (host) => {
    const names = ['/design', 'role:admin', '国际 设计', 'x'.repeat(200)];
    const groups = [...names, ' ', 'ops\n', 'x'.repeat(201), 'x\u0000y'];
    const user = await signInWith(person('g', 'g@x.example', true, { groups }), host.ctx);
    assert.deepEqual(await host.catalog.userGroups(user.id), names.map((name) => `oidc:corp:${name}`).sort());
  });
});

test('a disabled user is refused, whether found by identity or by email', async () => {
  await withHost({ OA_SIGNUP: 'open' }, async (host) => {
    const u = await signInWith(person('d', 'd@x.example'), host.ctx);
    await host.catalog.disableUser(u.id);
    await refused(signInWith(person('d', 'd@x.example'), host.ctx), 'disabled');
    await refused(signInWith({ provider: 'github', subject: 'd', email: 'd@x.example', emailVerified: true }, host.ctx), 'disabled');
    assert.equal(await host.catalog.findIdentity('github', 'd'), undefined);
  });
});

test('a disabled account cannot reserve an unverified address for itself', async () => {
  await withHost({ OA_SIGNUP: 'open' }, async (host) => {
    const original = person('first', 'ada@x.example', false);
    const first = await signInWith(original, host.ctx);
    await host.catalog.disableUser(first.id);
    const ada = await signInWith(person('ada', 'ada@x.example'), host.ctx);
    assert.notEqual(ada.id, first.id);
    assert.equal(ada.email, 'ada@x.example');
    assert.equal(ada.emailVerified, true);
    assert.equal((await host.catalog.getUser(first.id))!.email, null);
    await refused(signInWith(original, host.ctx), 'disabled');
  });
});

test('OA_ACCOUNT_LINKING=off: only provider and subject find a user; a new identity is a new user and the verified address moves to it', async () => {
  await withHost({ OA_SIGNUP: 'invite', OA_OWNERS: 'boss@x.example', OA_ACCOUNT_LINKING: 'off' }, async (host) => {
    const id = await artifact(host);
    await host.catalog.upsertGrant({ artifactId: id, subjectKind: 'email', subject: 'reused@x.example', role: 'viewer', createdBy: 'x' });
    // The first holder of the address (invited by it).
    const first = await signInWith(person('old-account', 'reused@x.example'), host.ctx);
    // The provider later gives the address to someone else (another subject): a new user, not the first one.
    const second = await signInWith(person('new-account', 'reused@x.example'), host.ctx);
    assert.notEqual(second.id, first.id);
    assert.equal(second.email, 'reused@x.example');
    assert.equal(second.emailVerified, true);
    // The address (and what follows it: the email grant) is the new person's now; the first keeps their account.
    const before = (await host.catalog.getUser(first.id))!;
    assert.equal(before.email, null);
    assert.equal(before.emailVerified, false);
    assert.deepEqual((await host.catalog.grantsMatching({ id: second.id, email: 'reused@x.example', emailVerified: true })).map((g) => g.artifactId), [id]);
    const moved = await host.catalog.listAudit({ actionPrefix: 'user.email_moved' });
    assert.deepEqual(moved[0]!.detail, { email: 'reused@x.example', from: first.id });
    // Each identity keeps coming back to its own user; the one signing in proving the address takes it back.
    assert.equal((await signInWith(person('old-account', 'reused@x.example'), host.ctx)).id, first.id);
    assert.equal((await host.catalog.getUser(first.id))!.email, 'reused@x.example');
    assert.equal((await host.catalog.getUser(second.id))!.email, null);
    // Another provider with the same verified address is another user too.
    const github = await signInWith({ provider: 'github', subject: '42', email: 'reused@x.example', emailVerified: true }, host.ctx);
    assert.ok(![first.id, second.id].includes(github.id));
    // OA_OWNERS still makes whoever proves the address an admin.
    const boss = await signInWith(person('boss-1', 'boss@x.example'), host.ctx);
    const boss2 = await signInWith(person('boss-2', 'boss@x.example'), host.ctx);
    assert.notEqual(boss2.id, boss.id);
    assert.equal(boss2.siteRole, 'admin');
  });
});

test('OA_ACCOUNT_LINKING=email (the default) links a new identity to the user with its verified address, as before', async () => {
  await withHost({ OA_SIGNUP: 'open' }, async (host) => {
    const first = await signInWith(person('a', 'same@x.example'), host.ctx);
    assert.equal((await signInWith(person('b', 'same@x.example'), host.ctx)).id, first.id);
  });
});
