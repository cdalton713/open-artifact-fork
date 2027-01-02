/**
 * From an external identity to a user of this site.
 *
 * 1. A known `(provider, subject)` is its user.
 * 2. Otherwise link only when both the identity and an active account have
 *    verified the same address. With `OA_ACCOUNT_LINKING=off` only step 1
 *    finds a user and the address goes to whoever last proved it.
 * 3. Otherwise a new user, when the signup policy allows it:
 *    - `owners-only`: only `config.owners` emails;
 *    - `invite`: owners, or an email with an unexpired `email` grant on some
 *      artifact, or one a `domain` grant matches, or (for providers that send
 *      groups) a member of a group with a `group` grant;
 *    - `domain:<d>`: owners, or an email at `<d>`;
 *    - `open`: anyone.
 *    Every email test needs the provider to have verified the address.
 *
 * Site admins: the verified `config.owners` emails (promoted at sign-in);
 * with no owners configured, the first user ever created; and the owner-key
 * user, who may always sign in. A disabled user is refused. Name and avatar
 * follow the provider at each sign-in; groups are stored as
 * `<provider>:<group>` and replaced per provider.
 *
 * With plugins: every identity first goes through their `auth.identity` (they may add groups, rename, or refuse with
 * a sentence: {@link SignInError} `plugin_refused`), before any user is looked up. A new account is announced as
 * `user.created`, every completed sign-in as `user.signed_in`.
 */

import type { BaseCtx } from '../http.ts';
import { emitEvent } from '../plugins/hooks.ts';
import type { HostConfig, UserRecord } from '../types.ts';
import { SignInError } from './errors.ts';
import { validGroupName } from './groups.ts';
import { OWNER_KEY_PROVIDER } from './owner-key.ts';
import type { ExternalIdentity } from './provider.ts';

/** The verified, lower-case email of an identity, or undefined. */
function verifiedEmail(identity: ExternalIdentity): string | undefined {
  return identity.emailVerified === true ? identity.email?.trim().toLowerCase() || undefined : undefined;
}

/** Whether a sign-in may find a user by its verified e-mail address (`OA_ACCOUNT_LINKING`, `email` unless `off`). */
export function linksByEmail(config: Pick<HostConfig, 'accountLinking'>): boolean {
  return config.accountLinking !== 'off';
}

/** `<provider>:<group>` for each group the identity carries. */
export function qualifiedGroups(identity: ExternalIdentity): string[] {
  return (identity.groups ?? []).filter(validGroupName).map((group) => `${identity.provider}:${group}`);
}

/** Whether the signup policy lets this identity create an account. */
async function mayCreate(identity: ExternalIdentity, ctx: BaseCtx): Promise<boolean> {
  if (identity.provider === OWNER_KEY_PROVIDER) return true;
  const { signup, owners } = ctx.config;
  const email = verifiedEmail(identity);
  if (signup === 'open') return true;
  if (email && owners.includes(email)) return true;
  if (signup === 'owners-only') return false;
  if (signup === 'invite') {
    const groups = qualifiedGroups(identity);
    if (!email && groups.length === 0) return false;
    // No user has id '' so only email, domain and group grants match.
    const grants = await ctx.catalog.grantsMatching({ id: '', ...(email ? { email, emailVerified: true } : {}), groups });
    return grants.length > 0;
  }
  const domain = signup.slice('domain:'.length);
  return email !== undefined && email.endsWith(`@${domain}`);
}

/**
 * The user an identity signs in as (found, linked or created), refreshed
 * from the identity. A refusal throws {@link SignInError}.
 */
export async function signInWith(identity: ExternalIdentity, ctx: BaseCtx): Promise<UserRecord> {
  const { catalog, config } = ctx;
  if (ctx.plugins?.hasIdentityHook) identity = await pluginIdentity(identity, ctx);
  const email = verifiedEmail(identity);
  const isOwnerKey = identity.provider === OWNER_KEY_PROVIDER;

  const known = await catalog.findIdentity(identity.provider, identity.subject);
  let user = known ? await catalog.getUser(known.userId) : undefined;
  const linking = linksByEmail(config);
  const holder = !user && email ? await catalog.findUserByEmail(email) : undefined;
  if (linking && email && holder?.emailVerified === true) {
    if (holder.disabledAt !== null) throw new SignInError('disabled', holder.id);
    if (!(await catalog.linkIdentityByEmail(identity.provider, identity.subject, holder.id, email))) {
      throw new SignInError('bad_state', 'The account changed during sign-in.');
    }
    user = holder;
  }

  if (!user) {
    if (!(await mayCreate(identity, ctx))) throw new SignInError('not_invited', `${identity.provider} ${identity.subject}`);
    const firstEver = (await catalog.countUsers()) === 0;
    const admin = isOwnerKey || (email !== undefined && config.owners.includes(email)) || (config.owners.length === 0 && firstEver);
    // An unverified address is kept only when nobody else has it (emails are unique).
    const rawEmail = identity.email?.trim().toLowerCase();
    const storeEmail = email ?? (rawEmail && !(await catalog.findUserByEmail(rawEmail)) ? rawEmail : undefined);
    // Only after admission may this account take an unverified address (or any matching address with linking off).
    user = await catalog.createUser(
      {
        name: identity.name || (isOwnerKey ? (config.ownerName ?? 'Owner') : (email ?? rawEmail ?? 'User')),
        email: storeEmail ?? null,
        emailVerified: email !== undefined,
        avatar: identity.avatar ?? null,
        siteRole: admin ? 'admin' : 'member',
      },
      { identity, moveEmailFrom: holder },
    );
    emitEvent(ctx, 'user.created', { user: { id: user.id, name: user.name, email: user.email }, provider: identity.provider });
  } else {
    if (user.disabledAt !== null) throw new SignInError('disabled', user.id);
    const patch: { name?: string; avatar?: string | null; email?: string; emailVerified?: boolean } = {};
    if (identity.name && identity.name !== user.name) patch.name = identity.name;
    if (identity.avatar !== undefined && identity.avatar !== user.avatar) patch.avatar = identity.avatar;
    let moveEmailFrom: UserRecord | undefined;
    if (email && user.email === email && !user.emailVerified) {
      Object.assign(patch, { email, emailVerified: true });
    } else if (email && user.email !== email && (!linking || user.email === null)) {
      const other = await catalog.findUserByEmail(email);
      if (!linking || !other?.emailVerified) {
        moveEmailFrom = other;
        Object.assign(patch, { email, emailVerified: true });
      }
    }
    if (Object.keys(patch).length > 0) user = (await catalog.updateUser(user.id, patch, moveEmailFrom))!;
    const promote = isOwnerKey || (email !== undefined && config.owners.includes(email));
    if (promote && user.siteRole !== 'admin') {
      await catalog.setSiteRole(user.id, 'admin');
      user = (await catalog.getUser(user.id))!;
    }
  }

  if (user.disabledAt !== null) throw new SignInError('disabled', user.id);
  if (identity.groups !== undefined || (await catalog.userGroups(user.id)).some((g) => g.startsWith(`${identity.provider}:`))) {
    await catalog.setUserGroups(user.id, identity.provider, qualifiedGroups(identity));
  }
  emitEvent(ctx, 'user.signed_in', { user: { id: user.id, name: user.name, email: user.email }, provider: identity.provider });
  return user;
}

/** The identity after the plugins' `auth.identity` chain (the provider stays); throws `plugin_refused` on a refusal. */
async function pluginIdentity(identity: ExternalIdentity, ctx: BaseCtx): Promise<ExternalIdentity> {
  const { provider, ...rest } = identity;
  const answer = await ctx.plugins!.identity(rest, provider);
  if ('reject' in answer) throw new SignInError('plugin_refused', `plugin ${answer.plugin}: ${answer.reject}`, { plugin: { id: answer.plugin, sentence: answer.reject } });
  const next = answer.identity;
  return {
    provider,
    subject: next.subject,
    ...(next.email !== undefined ? { email: next.email } : {}),
    ...(next.emailVerified !== undefined ? { emailVerified: next.emailVerified } : {}),
    ...(next.name !== undefined ? { name: next.name } : {}),
    ...(next.avatar !== undefined ? { avatar: next.avatar } : {}),
    ...(next.groups !== undefined ? { groups: [...next.groups] } : {}),
  };
}
