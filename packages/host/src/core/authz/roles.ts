/**
 * Who may open an artifact, and as what.
 *
 * `effectiveRole` is pure: it takes the principal, the artifact's row, its
 * grants (and links, for guests), the collections that hold it (each with its
 * own grants and links) and the site configuration, and answers a role or
 * `null` (no access). The caller loads the rows; nothing here reads the
 * database.
 */

import type { ArtifactRole, ArtifactRow, CollectionRow, GrantRecord, GrantSubjectKind, HostConfig, LinkRecord, Principal, SharePeopleKind, ShareRole, UserPrincipal } from '../types.ts';

const RANK: Record<ArtifactRole, number> = { viewer: 1, commenter: 2, editor: 3, owner: 4 };

/** Whether `role` is at least `floor` (owner > editor > commenter > viewer). */
export function roleAtLeast(role: ArtifactRole | null | undefined, floor: ArtifactRole): boolean {
  return !!role && RANK[role] >= RANK[floor];
}

/** The higher of the roles (null when none). */
export function maxRole<R extends ArtifactRole>(...roles: Array<R | null | undefined>): R | null {
  let best: R | null = null;
  for (const role of roles) if (role && (!best || RANK[role] > RANK[best])) best = role;
  return best;
}

/** `role` lowered to at most `cap`. */
export function capRole<R extends ArtifactRole>(role: R, cap: ShareRole): R | ShareRole {
  return RANK[role] > RANK[cap] ? cap : role;
}

/** The kind of people (`OA_SHARE_PEOPLE`) a grant's subject is: a `user` grant names a person, as an `email` one does. */
export function peopleKindOf(subjectKind: GrantSubjectKind): SharePeopleKind {
  return subjectKind === 'user' ? 'email' : subjectKind;
}

/**
 * Whether the site lets artifacts be shared by name with this kind of subject now (`config.sharePeople`, absent: every
 * kind). A grant of a kind that is off stays in the catalog but gives no role.
 */
export function peopleKindOn(config: Pick<HostConfig, 'sharePeople'>, subjectKind: GrantSubjectKind): boolean {
  return !config.sharePeople || config.sharePeople.includes(peopleKindOf(subjectKind));
}

/** A collection that holds the artifact, with what working out a role through it needs (see {@link effectiveRole}). */
export interface CollectionAccess {
  collection: Pick<CollectionRow, 'id' | 'ownerUser' | 'generalAccess' | 'trashedAt' | 'title'>;
  /** The collection's grants (rows of other objects are ignored). */
  grants: readonly GrantRecord[];
  /** The collection's links: a guest of the collection, and a signed-in user's link rows on it, count through them. */
  links?: readonly LinkRecord[];
  /** The ids of the collection's links a signed-in user opened (their guest rows on it). */
  userLinks?: readonly string[];
}

/** What {@link effectiveRole} needs besides the principal, artifact, grants and config. */
export interface EffectiveRoleOptions {
  /** The artifact's links; a guest's role comes from theirs. Without them a guest has no access. */
  links?: readonly LinkRecord[];
  /**
   * Decision 20: the ids of the links a signed-in user opened on this artifact (their guest rows). Each counts like a
   * guest's link: while enabled, while access is not `restricted`, capped at `linkMaxRole`.
   */
  userLinks?: readonly string[];
  /**
   * The collections that hold the artifact (the caller's to load: only ones that hold it), each with its grants,
   * links and the user's link rows on it. A collection in the trash, or one whose owner is not the artifact's, counts
   * for nothing; so does every collection while the site has them off (`config.collections === false`).
   */
  collections?: readonly CollectionAccess[];
  /** The clock for grant expiry (default: now). */
  now?: Date;
}

/** The site configuration a role depends on. */
export type RoleConfig = Pick<HostConfig, 'linkMaxRole' | 'publicAccess' | 'collections' | 'guests' | 'sharePeople'>;

/**
 * The principal's role on the artifact, or `null` for no access.
 *
 * 1. The artifact's owner, or a site admin → `owner`.
 * 2. An agent → its user's role (scopes narrow it later, at the tool).
 * 3. A trashed artifact → nobody else.
 * 4. Otherwise the highest of what the artifact's own sharing gives ({@link sharedRole}) and what each collection
 *    that holds it gives through the collection's own sharing, worked out the same way (a collection in the trash, or
 *    one another person owns, gives nothing; so does every collection while the site has them off). A collection
 *    never lowers what the artifact's own sharing gives.
 */
export function effectiveRole(
  principal: Principal,
  artifact: ArtifactRow,
  grants: readonly GrantRecord[],
  config: RoleConfig,
  options: EffectiveRoleOptions = {},
): ArtifactRole | null {
  return explainedRole(principal, artifact, grants, config, options).role;
}

/**
 * {@link effectiveRole} with what gave the role, in words for an operator: `owner`, `site admin`, `share with
 * email ann@example.com (editor)`, `link (commenter)`, `public access`, the same through a collection, or why there
 * is none.
 */
export function explainedRole(
  principal: Principal,
  artifact: ArtifactRow,
  grants: readonly GrantRecord[],
  config: RoleConfig,
  options: EffectiveRoleOptions = {},
): { role: ArtifactRole | null; reason: string } {
  if (principal.kind === 'agent') return explainedRole(principal.user, artifact, grants, config, options);
  if (principal.kind === 'user' && principal.id === artifact.ownerUser) return { role: 'owner', reason: 'the artifact\'s owner' };
  if (principal.kind === 'user' && principal.siteRole === 'admin') return { role: 'owner', reason: 'a site admin (owner of every artifact)' };
  if (artifact.trashedAt !== null) return { role: null, reason: 'the artifact is in the trash: only its owner and site admins reach it' };

  const now = options.now ?? new Date();
  let { role: best, reason } = sharedRole(principal, artifact, grants, config, { ...(options.links ? { links: options.links } : {}), ...(options.userLinks ? { userLinks: options.userLinks } : {}), now });
  if (config.collections !== false) {
    for (const held of options.collections ?? []) {
      const collection = held.collection;
      if (collection.trashedAt !== null || collection.ownerUser !== artifact.ownerUser) continue;
      const through = sharedRole(principal, collection, held.grants, config, { ...(held.links ? { links: held.links } : {}), ...(held.userLinks ? { userLinks: held.userLinks } : {}), now });
      if (through.role && (!best || RANK[through.role] > RANK[best])) {
        best = through.role;
        reason = `${through.reason}, of the collection "${collection.title}" (${collection.id})`;
      }
    }
  }
  return { role: best, reason };
}

/**
 * The principal's role on a collection, or `null`: its owner and site admins are `owner`; an agent has its user's;
 * one in the trash reaches nobody else; anyone else has what its sharing gives ({@link sharedRole}). Null for
 * everyone while the site has collections off.
 */
export function collectionRole(
  principal: Principal,
  collection: Pick<CollectionRow, 'id' | 'ownerUser' | 'generalAccess' | 'trashedAt'>,
  grants: readonly GrantRecord[],
  config: RoleConfig,
  options: Pick<EffectiveRoleOptions, 'links' | 'userLinks' | 'now'> = {},
): ArtifactRole | null {
  if (config.collections === false) return null;
  if (principal.kind === 'agent') return collectionRole(principal.user, collection, grants, config, options);
  if (principal.kind === 'user' && (principal.id === collection.ownerUser || principal.siteRole === 'admin')) return 'owner';
  if (collection.trashedAt !== null) return null;
  return sharedRole(principal, collection, grants, config, options).role;
}

/**
 * What an object's own sharing gives a principal who is not its owner (an artifact's, or a collection's: its id is
 * where its grants, links and guests point): the highest of each unexpired grant that matches a user (by id; by email
 * only when verified; by the verified email's domain; by group `<provider>:<group>`) and whose kind the site still
 * lets artifacts be shared with (`config.sharePeople`, `OA_SHARE_PEOPLE`); for a guest of this object,
 * their link's role while the link is enabled and `general_access` is `link` or `public` (`restricted` turns every
 * link off), capped at `config.linkMaxRole`, and only while the site lets guests in (`config.guests`, `OA_GUESTS`);
 * the same for each link a signed-in user opened (`options.userLinks`, decision 20, whatever `config.guests` says);
 * for anyone, `viewer` when `general_access` is `public` and the site allows public access (`public` never gives more
 * than `viewer`).
 */
export function sharedRole(
  principal: Principal,
  object: { id: string; generalAccess: ArtifactRow['generalAccess'] },
  grants: readonly GrantRecord[],
  config: Pick<HostConfig, 'linkMaxRole' | 'publicAccess' | 'guests' | 'sharePeople'>,
  options: Pick<EffectiveRoleOptions, 'links' | 'userLinks' | 'now'> = {},
): { role: ShareRole | null; reason: string } {
  if (principal.kind === 'agent') return sharedRole(principal.user, object, grants, config, options);
  const now = (options.now ?? new Date()).toISOString();
  let best: ShareRole | null = null;
  let reason = 'no share, link or public access gives a role';
  const better = (role: ShareRole | null, why: string): void => {
    if (role && (!best || RANK[role] > RANK[best])) {
      best = role;
      reason = why;
    }
  };

  if (principal.kind === 'user') {
    for (const grant of grants) {
      if (grant.artifactId !== object.id) continue;
      if (grant.expiresAt !== null && grant.expiresAt <= now) continue;
      // A share with a kind of people the site has turned off (`OA_SHARE_PEOPLE`) is kept but gives nothing.
      if (!peopleKindOn(config, grant.subjectKind)) continue;
      if (grantMatches(grant, principal)) better(grant.role, `a share with ${grant.subjectKind} ${grant.subject} (${grant.role}${grant.expiresAt ? `, until ${grant.expiresAt}` : ''})`);
    }
  }

  // A link counts only while it is on and the object is not restricted (decision 16), capped at the site's maximum.
  const linkRole = (id: string): ShareRole | null => {
    if (object.generalAccess === 'restricted') return null;
    const link = options.links?.find((l) => l.id === id);
    return link && link.enabled && link.artifactId === object.id ? capRole(link.role, config.linkMaxRole) : null;
  };

  // A guest's `artifact` is the object their link belongs to: an artifact's guest never matches a collection, nor the reverse.
  // With `OA_GUESTS=false` someone who joined by giving a name (before the switch) gets nothing: links are for people signed in.
  if (principal.kind === 'guest' && principal.artifact === object.id && config.guests !== false) better(linkRole(principal.link), 'the share link they joined through');
  if (principal.kind === 'user') for (const id of options.userLinks ?? []) better(linkRole(id), 'a share link they opened');

  if (object.generalAccess === 'public' && config.publicAccess) better('viewer', 'public access (anyone may view)');

  return { role: best, reason };
}

function grantMatches(grant: GrantRecord, user: UserPrincipal): boolean {
  switch (grant.subjectKind) {
    case 'user':
      return grant.subject === user.id;
    case 'email':
      return !!user.email && user.emailVerified === true && grant.subject === user.email.toLowerCase();
    case 'domain': {
      if (!user.email || user.emailVerified !== true) return false;
      const email = user.email.toLowerCase();
      return grant.subject === email.slice(email.lastIndexOf('@') + 1);
    }
    case 'group':
      return !!user.groups?.includes(grant.subject);
    default:
      return false;
  }
}
