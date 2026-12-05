/**
 * Collections on the site: several artifacts of one owner under one name and one address (`/c/<id>`), shared
 * together. The wire shapes and route names are the protocol's (`SITE_COLLECTION_ROUTES`, `SiteCollection`, in
 * `collections.ts`).
 *
 * - Only the owner's own artifacts can be in a collection (one merely shared with them is refused as unknown); an
 *   artifact can be in several. At most {@link COLLECTION_MAX_ITEMS} artifacts and {@link COLLECTION_MAX_SECTIONS}
 *   sections; a title is cut at {@link COLLECTION_TITLE_MAX} characters and a description at
 *   {@link COLLECTION_DESCRIPTION_MAX}, as an artifact's title is; a section name longer than
 *   {@link COLLECTION_SECTION_MAX} is refused (items name their section by it).
 * - A collection has its own sharing (general access, people, one link per role and its guests: `share.ts` over the
 *   collection's row), and every artifact in it inherits it: `effectiveRole` (`authz/roles.ts`) gives the highest of
 *   the artifact's own sharing and each collection's. A change to the collection's sharing, its list, or its trash
 *   state raises the `grants_version` of every artifact it holds or held in the same transaction (the catalog does),
 *   then re-checks their open pages ({@link refreshArtifacts}).
 * - Reading needs a role on the collection: its owner and the site's admins, a person it is shared with by name or
 *   through a link they opened, a guest of its link (its cookie), anyone when it is public. A reader sees the artifacts
 *   in it they can open: every one not in the trash, unless a plugin's `authz.role` says otherwise for one; someone
 *   who does not manage it and can open none of the artifacts it holds is answered as if it were not there. Its
 *   sharing (who it is shared with) is read by those who manage it only.
 * - Every write is the owner's (or a site admin's), signed in as a person, from the app origin; the owner's linked
 *   computer makes the same writes through the Link API (`link/routes.ts`), with the same functions here. The plugins'
 *   `collection.create` guard is asked for a new collection, and `collection.share` for a sharing change, for
 *   artifacts added to a collection that is already shared, and for a shared collection restored from the trash; each
 *   of these then asks `share.change` once for every artifact it lets the collection's sharing reach
 *   ({@link guardCollectionSharing}). A change is checked and asked about whole before any of it is written. Each
 *   write has an audit entry (`collection.*`).
 * - With `OA_COLLECTIONS=false` every route here answers 400 `unsupported` ({@link collectionsOn}).
 */

import {
  ARTIFACT_ID,
  COLLECTION_DESCRIPTION_MAX,
  COLLECTION_ID,
  COLLECTION_MAX_ITEMS,
  COLLECTION_MAX_SECTIONS,
  COLLECTION_SECTION_MAX,
  COLLECTION_TITLE_MAX,
  SITE_COLLECTION_LIST_MAX,
  SITE_COLLECTION_ROUTES,
  type ArtifactRole,
  type SiteCollection,
  type SiteCollectionItem,
  type SiteCollectionSummary,
} from '@openartifactsai/protocol';
import { OpenArtifactsError } from '@openartifactsai/protocol';
import type { ShareChanges } from '@openartifactsai/host-plugin';
import { guestPrincipal } from '../authz/access.ts';
import { collectionRole, effectiveRole, peopleKindOn, roleAtLeast, type CollectionAccess } from '../authz/roles.ts';
import { authenticate, collectionGuestCookie, guestsOn, SESSION_TOUCH_MS } from '../auth/session.ts';
import type { CollectionPatch, GrantSubjectQuery } from '../catalog/catalog.ts';
import { randomBytes } from '../crypto.ts';
import { httpError, json, parseCookies, readJson, type Router } from '../http.ts';
import { guards } from '../plugins/hooks.ts';
import type { AgentPrincipal, ArtifactRow, CollectionRow, HostConfig, Principal, UserPrincipal } from '../types.ts';
import type { AppCtx, AppServices } from './services.ts';
import { changeCollectionShare, collectionPath, collectionShareViewOf, memberIds, refreshArtifacts, type ShareCtx } from './share.ts';
import { SHARE_BODY_BYTES } from './share.ts';
import { personOf } from './views.ts';

/** Cap on a collection write's JSON body (500 items with their sections fit). */
export const COLLECTION_BODY_BYTES = 512 * 1024;

const invalid = (message: string): Error => httpError('invalid_argument', message, { status: 400 });
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** What the collection code reads and changes through: the Share panel's context, and the access cache when there is one. */
export type CollectionCtx = ShareCtx & Partial<Pick<AppServices, 'access'>>;

/** Who makes a collection change: the person on the site, or their linked computer (its Link token's agent principal). */
export type CollectionActor = { via: 'site'; principal: UserPrincipal } | { via: 'link'; principal: AgentPrincipal };

/** Refuses every collection route while the site has collections off (`OA_COLLECTIONS=false`). */
export function collectionsOn(config: Pick<HostConfig, 'collections'>): void {
  if (config.collections === false) {
    throw httpError('unsupported', 'This site does not offer collections.', { status: 400, fix: "The site's operator turns them on with OA_COLLECTIONS=true." });
  }
}

/** A new collection id: `col_` and 12 characters of `[a-z0-9]`. */
export function newCollectionId(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  while (out.length < 12) {
    for (const byte of randomBytes(16)) {
      // Rejection sampling keeps every character equally likely.
      if (byte >= 252 || out.length >= 12) continue;
      out += alphabet[byte % alphabet.length];
    }
  }
  return `col_${out}`;
}

// ---- text ----------------------------------------------------------------------------------------------------------

/** One line: no control characters, spaces folded, trimmed, at most `max` characters. */
function line(raw: string, max: number): string {
  return [...raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, max).join('');
}

/** A collection's title, cleaned and cut as an artifact's title is; an empty one is refused. */
export function cleanCollectionTitle(raw: unknown): string {
  if (typeof raw !== 'string') throw invalid('title is a string.');
  const title = line(raw, COLLECTION_TITLE_MAX);
  if (!title) throw invalid('The title is empty.');
  return title;
}

/** A description: control characters but line breaks and tabs removed, trimmed, at most {@link COLLECTION_DESCRIPTION_MAX} characters. */
export function cleanCollectionDescription(raw: unknown): string {
  if (typeof raw !== 'string') throw invalid('description is a string.');
  return [...raw.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim()].slice(0, COLLECTION_DESCRIPTION_MAX).join('');
}

/** Section names, cleaned: each one line, not empty, at most {@link COLLECTION_SECTION_MAX} characters, each once; at most {@link COLLECTION_MAX_SECTIONS}. */
export function cleanSections(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw invalid('sections is an array of names.');
  if (raw.length > COLLECTION_MAX_SECTIONS) throw httpError('too_large', `A collection has at most ${COLLECTION_MAX_SECTIONS} sections.`, { status: 413 });
  const out: string[] = [];
  for (const value of raw) {
    if (typeof value !== 'string') throw invalid('Each section is a name.');
    const name = line(value, COLLECTION_SECTION_MAX + 1);
    if (!name) throw invalid('A section name is empty.');
    if ([...name].length > COLLECTION_SECTION_MAX) throw invalid(`A section name is at most ${COLLECTION_SECTION_MAX} characters.`);
    if (out.includes(name)) throw invalid(`The section "${name}" is listed twice.`);
    out.push(name);
  }
  return out;
}

/**
 * A complete item list, checked: at most {@link COLLECTION_MAX_ITEMS} artifacts, each once, each the owner's own (in
 * the trash or not: its place is kept), each section one of `sections`. An artifact that is not on the site or is
 * someone else's (one merely shared with the owner included) is 404 `not_found`, named.
 */
export async function checkItems(ctx: Pick<CollectionCtx, 'catalog'>, ownerUser: string, raw: unknown, sections: readonly string[]): Promise<Array<{ artifactId: string; section: string | null }>> {
  if (!Array.isArray(raw)) throw invalid('items is an array of {artifact, section?}.');
  if (raw.length > COLLECTION_MAX_ITEMS) throw httpError('too_large', `A collection holds at most ${COLLECTION_MAX_ITEMS} artifacts.`, { status: 413 });
  const items: Array<{ artifactId: string; section: string | null }> = [];
  const seen = new Set<string>();
  for (const [index, value] of raw.entries()) {
    if (!isRecord(value) || typeof value.artifact !== 'string' || !ARTIFACT_ID.test(value.artifact)) throw invalid(`items[${index}].artifact is an artifact id.`);
    if (seen.has(value.artifact)) throw invalid(`${value.artifact} is listed twice.`);
    seen.add(value.artifact);
    let section: string | null = null;
    if (value.section !== undefined && value.section !== null) {
      if (typeof value.section !== 'string') throw invalid(`items[${index}].section is a section name or null.`);
      section = line(value.section, COLLECTION_SECTION_MAX + 1);
      if (!sections.includes(section)) throw invalid(`items[${index}].section "${section}" is not one of the collection's sections.`);
    }
    items.push({ artifactId: value.artifact, section });
  }
  const rows = await ctx.catalog.getArtifacts(items.map((item) => item.artifactId));
  for (const item of items) {
    const row = rows.get(item.artifactId);
    if (!row || row.ownerUser !== ownerUser) throw httpError('not_found', `No artifact ${item.artifactId} of the collection's owner on this site: only their own artifacts can be in it.`, { status: 404 });
  }
  return items;
}

/** A cover: one of the artifacts `members` names, or null. */
function checkCover(raw: unknown, members: ReadonlySet<string>): string | null {
  if (raw === null) return null;
  if (typeof raw !== 'string' || !members.has(raw)) throw invalid('cover is one of the collection\'s artifacts, or null.');
  return raw;
}

// ---- roles ---------------------------------------------------------------------------------------------------------

/** Who a person is matched against in grants. */
function queryOf(person: UserPrincipal): GrantSubjectQuery {
  return { id: person.id, email: person.email ?? null, emailVerified: person.emailVerified === true, ...(person.groups ? { groups: person.groups } : {}) };
}

/** The person behind a principal (an agent's user), or the principal itself (a guest, anonymous). */
function holderOf(principal: Principal): Exclude<Principal, AgentPrincipal> {
  return principal.kind === 'agent' ? principal.user : principal;
}

/**
 * Principals' roles on collections, in four reads however many collections: their grants that match the person,
 * the person's link rows on them, and those links ({@link collectionRole}).
 */
async function rolesOnCollections(ctx: CollectionCtx, principal: Principal, collections: readonly CollectionRow[]): Promise<Map<string, ArtifactRole>> {
  const out = new Map<string, ArtifactRole>();
  if (collections.length === 0) return out;
  const holder = holderOf(principal);
  const ids = collections.map((collection) => collection.id);
  const user = holder.kind === 'user' ? holder : null;
  const [grants, mine] = user ? await Promise.all([ctx.catalog.grantsMatching(queryOf(user), { objects: ids }), ctx.catalog.listUserGuests(user.id, ids)]) : [[], []];
  const linkObjects = [...mine.map((row) => row.artifactId), ...(holder.kind === 'guest' && holder.collection ? [holder.collection] : [])];
  const links = linkObjects.length > 0 ? await ctx.catalog.listLinksOn(linkObjects) : [];
  const now = ctx.now();
  for (const collection of collections) {
    const role = collectionRole(principal, collection, grants, ctx.config, {
      links: links.filter((link) => link.artifactId === collection.id),
      userLinks: mine.filter((row) => row.artifactId === collection.id).map((row) => row.linkId),
      now,
    });
    if (role) out.set(collection.id, role);
  }
  return out;
}

/** A principal's role on one collection now, or null. */
export async function roleOnCollection(ctx: CollectionCtx, principal: Principal, collection: CollectionRow): Promise<ArtifactRole | null> {
  return (await rolesOnCollections(ctx, principal, [collection])).get(collection.id) ?? null;
}

/**
 * A principal's role on each of these artifacts (all of one collection), worked out as `AccessCache.role` would (the
 * same `effectiveRole`, then the plugins' `authz.role` when one has it) from a fixed number of reads however many
 * there are: the artifacts' grants that match the person, the person's link rows on them and those links, and every
 * collection that holds any of them with its grants, links and the person's rows ({@link Catalog.collectionAccessRows}).
 * An artifact the principal cannot open is left out.
 */
async function memberRoles(ctx: CollectionCtx, principal: Principal, collection: CollectionRow, rows: readonly ArtifactRow[]): Promise<Map<string, ArtifactRole>> {
  const out = new Map<string, ArtifactRole>();
  if (rows.length === 0) return out;
  const holder = holderOf(principal);
  const plugins = ctx.access?.hasPluginRoles ? ctx.access : undefined;
  // The owner (who owns every artifact in it) and the site's admins own each one: nothing to read unless a plugin decides.
  if (!plugins && holder.kind === 'user' && (holder.id === collection.ownerUser || holder.siteRole === 'admin')) {
    for (const row of rows) out.set(row.id, 'owner');
    return out;
  }
  const ids = rows.map((row) => row.id);
  const user = holder.kind === 'user' ? holder : null;
  const query = user ? queryOf(user) : null;
  const [grants, mine, held] = await Promise.all([
    query ? ctx.catalog.grantsMatching(query, { objects: ids }) : Promise.resolve([]),
    user ? ctx.catalog.listUserGuests(user.id, ids) : Promise.resolve([]),
    ctx.config.collections === false
      ? Promise.resolve({ holders: [], grants: [], links: [], guests: [] })
      : ctx.catalog.collectionAccessRows({ sql: 'SELECT value FROM json_each(?)', params: [JSON.stringify(ids)] }, query),
  ]);
  // A guest of one of these artifacts (not of a collection) counts through that artifact's links.
  const ownLinkObjects = [...mine.map((row) => row.artifactId), ...(holder.kind === 'guest' && !holder.collection ? [holder.artifact] : [])];
  const links = ownLinkObjects.length > 0 ? await ctx.catalog.listLinksOn(ownLinkObjects) : [];
  const through = new Map<string, CollectionAccess[]>();
  for (const { artifactId, collection: holding } of held.holders) {
    const list = through.get(artifactId) ?? [];
    list.push({
      collection: holding,
      grants: held.grants.filter((grant) => grant.artifactId === holding.id),
      links: held.links.filter((link) => link.artifactId === holding.id),
      userLinks: held.guests.filter((row) => row.artifactId === holding.id).map((row) => row.linkId),
    });
    through.set(artifactId, list);
  }
  const generation = plugins ? (await ctx.catalog.accessStamp()).generation : 1;
  const now = ctx.now();
  for (const row of rows) {
    const hostRole = effectiveRole(principal, row, grants, ctx.config, {
      links: links.filter((link) => link.artifactId === row.id),
      userLinks: mine.filter((guest) => guest.artifactId === row.id).map((guest) => guest.linkId),
      collections: through.get(row.id) ?? [],
      now,
    });
    const role = plugins ? await plugins.pluginRole(principal, row, hostRole, generation) : hostRole;
    if (role) out.set(row.id, role);
  }
  return out;
}

// ---- views ---------------------------------------------------------------------------------------------------------

/** The collection's address on the site. */
export function collectionUrl(ctx: Pick<CollectionCtx, 'config'>, id: string): string {
  return ctx.config.appOrigin + collectionPath(id);
}

function summaryOf(ctx: CollectionCtx, collection: CollectionRow, role: ArtifactRole, ownerName: string, count: number): SiteCollectionSummary {
  return {
    id: collection.id,
    url: collectionUrl(ctx, collection.id),
    title: collection.title,
    description: collection.description,
    sections: [...collection.sections],
    cover: collection.coverArtifactId,
    owner: { id: collection.ownerUser, name: ownerName },
    role,
    createdAt: collection.createdAt,
    updatedAt: collection.updatedAt,
    ...(collection.trashedAt !== null ? { trashedAt: collection.trashedAt } : {}),
    count,
  };
}

/**
 * The collection as `principal` (whose role on it is `role`) sees it: in order, the artifacts in it they can open (one
 * in the trash never, nor one another person owns now).
 */
export async function collectionView(ctx: CollectionCtx, collection: CollectionRow, principal: Principal, role: ArtifactRole): Promise<SiteCollection> {
  return (await viewOf(ctx, collection, principal, role)).view;
}

/** {@link collectionView}, with how many artifacts it holds that anyone could open (not in the trash, its owner's). */
async function viewOf(ctx: CollectionCtx, collection: CollectionRow, principal: Principal, role: ArtifactRole): Promise<{ view: SiteCollection; held: number }> {
  const [members, owners] = await Promise.all([ctx.catalog.listCollectionItems(collection.id), ctx.catalog.getUsers([collection.ownerUser])]);
  const live = members.filter(({ artifact }) => artifact.trashedAt === null && artifact.ownerUser === collection.ownerUser);
  const roles = await memberRoles(ctx, principal, collection, live.map(({ artifact }) => artifact));
  const sections = new Set(collection.sections);
  const items: SiteCollectionItem[] = [];
  for (const { item, artifact } of live) {
    const itemRole = roles.get(artifact.id);
    if (!itemRole) continue;
    items.push({
      artifact: artifact.id,
      title: artifact.title,
      type: artifact.type,
      section: item.section !== null && sections.has(item.section) ? item.section : null,
      url: `${collectionUrl(ctx, collection.id)}/${artifact.id}`,
      updatedAt: artifact.updatedAt,
      role: itemRole,
    });
  }
  const { count: _count, ...summary } = summaryOf(ctx, collection, role, owners.get(collection.ownerUser)?.name ?? 'Owner', live.length);
  return { view: { ...summary, items }, held: live.length };
}

/**
 * Whether someone who does not manage a collection may see it at all: an empty one (nothing in it anyone could open)
 * as its sharing says; otherwise only while they can open at least one artifact in it once the plugins' `authz.role`
 * had its say (`held`: how many it holds anyone could open; `visible`: how many of those they can).
 */
function seesCollection(role: ArtifactRole, held: number, visible: number): boolean {
  return role === 'owner' || held === 0 || visible > 0;
}

/**
 * The collections a person lists: their own (or their own in the trash) and those shared with them by name or through
 * a link they opened, while that still gives them a role (and only while the site offers collections). While a plugin
 * decides roles (`authz.role`), one of someone else's is listed only when they can open one of its artifacts (or it
 * is empty), and its count is of the artifacts they can open.
 */
export async function collectionsListOf(ctx: CollectionCtx, person: UserPrincipal, principal: Principal, options: { trashed?: boolean } = {}): Promise<SiteCollectionSummary[]> {
  const rows = await ctx.catalog.listCollectionsFor(queryOf(person), { ...(options.trashed ? { trashed: true } : {}), limit: SITE_COLLECTION_LIST_MAX });
  const roles = await rolesOnCollections(ctx, principal, rows);
  const owners = await ctx.catalog.getUsers(rows.map((row) => row.ownerUser));
  const out: SiteCollectionSummary[] = [];
  for (const row of rows) {
    const role = roles.get(row.id);
    if (!role) continue;
    let count = row.count;
    if (role !== 'owner' && row.count > 0 && ctx.access?.hasPluginRoles) {
      const { view, held } = await viewOf(ctx, row, principal, role);
      if (!seesCollection(role, held, view.items.length)) continue;
      count = view.items.length;
    }
    out.push(summaryOf(ctx, row, role, owners.get(row.ownerUser)?.name ?? 'Owner', count));
  }
  return out;
}

// ---- changes -------------------------------------------------------------------------------------------------------

function actorOf(by: CollectionActor): { person: UserPrincipal; audit: { actorKind: 'user' | 'agent'; actorId: string; via: Record<string, unknown> } } {
  if (by.via === 'link') return { person: by.principal.user, audit: { actorKind: 'agent', actorId: by.principal.id, via: { via: 'link', user: by.principal.user.id, device: by.principal.label } } };
  return { person: by.principal, audit: { actorKind: 'user', actorId: by.principal.id, via: {} } };
}

/**
 * A collection's sharing as it stands, as the share change that would set it: its general access, its people (unexpired
 * grants of a kind the site still lets collections be shared with), and its links that let anyone in (on, within the site's link role, while the access is not `restricted`).
 * `shared`: whether anyone but its owner may open it now (its access past `restricted`, or anyone named).
 */
async function sharingOf(ctx: Pick<CollectionCtx, 'catalog' | 'config' | 'now'>, collection: CollectionRow): Promise<{ shared: boolean; changes: ShareChanges }> {
  const open = collection.generalAccess !== 'restricted';
  const [grants, links] = await Promise.all([ctx.catalog.listGrants(collection.id), open ? ctx.catalog.listLinks(collection.id) : Promise.resolve([])]);
  const now = ctx.now().getTime();
  // A share with a kind of people the site has turned off gives nobody anything: it is not counted.
  const people = grants.filter((grant) => (grant.expiresAt === null || Date.parse(grant.expiresAt) > now) && peopleKindOn(ctx.config, grant.subjectKind));
  const working = links.filter((link) => link.enabled && roleAtLeast(ctx.config.linkMaxRole, link.role));
  return {
    shared: open || people.length > 0,
    changes: {
      access: collection.generalAccess,
      ...(people.length > 0 ? { grants: people.map((grant) => ({ subjectKind: grant.subjectKind, subject: grant.subject, role: grant.role })) } : {}),
      ...(working.length > 0 ? { links: working.map((link) => ({ role: link.role, enabled: true })) } : {}),
    },
  };
}

/**
 * The plugins' questions before a change lets a collection's sharing reach artifacts (nothing is asked without
 * plugins). `collection.share` first, with every artifact the collection holds once the change is made
 * (`detail.artifacts`); then, so that a plugin written for artifacts refuses through a collection what it refuses on
 * the artifact itself, the `share.change` guard once for each artifact reached (`reach.ids`), with the detail an
 * artifact's own sharing change gives it (`reach.changes`, `via`) and the collection's id. The first refusal stops it
 * (403 `not_granted`, the plugin's sentence, the artifact it is about in `fix`); nothing has been written then.
 */
export async function guardCollectionSharing(
  ctx: Pick<CollectionCtx, 'catalog' | 'plugins'>,
  by: CollectionActor,
  collection: Pick<CollectionRow, 'id'>,
  detail: { changes: ShareChanges; artifacts: readonly string[]; added?: readonly string[]; restore?: boolean },
  reach: { ids: readonly string[]; changes: ShareChanges },
): Promise<void> {
  if (!ctx.plugins) return;
  await guards.collectionShare(ctx, by.principal, {
    collection: collection.id,
    changes: detail.changes,
    artifacts: [...detail.artifacts],
    ...(detail.added && detail.added.length > 0 ? { added: [...detail.added] } : {}),
    ...(detail.restore ? { restore: true as const } : {}),
    via: by.via,
  });
  if (reach.ids.length === 0) return;
  const rows = await ctx.catalog.getArtifacts(reach.ids);
  for (const id of reach.ids) {
    const row = rows.get(id);
    if (!row) continue;
    try {
      await guards.share(ctx, by.principal, row, { changes: reach.changes, via: by.via, collection: collection.id });
    } catch (error) {
      if (error instanceof OpenArtifactsError && error.code === 'not_granted' && error.fix === undefined) {
        throw httpError('not_granted', error.message, {
          status: 403,
          fix: `This is about "${row.title}" (${row.id}) in the collection: take it out of the collection, or share the collection differently.`,
        });
      }
      throw error;
    }
  }
}

/** The plugins' `collection.create` guard, as the route asks it (the details worked out from the checked body). */
export type CollectionCreateGuard = (detail: { collection: string; title: string; artifacts: string[] }) => Promise<void>;

/**
 * Makes a collection for `by`'s person from a {@link SiteCollectionCreate}-shaped body (`options.id`, when given, the
 * caller has checked is free), once everything is checked and `guard` (the `collection.create` guard) let it. It is
 * shared with nobody yet.
 */
export async function createCollection(ctx: CollectionCtx, by: CollectionActor, body: Record<string, unknown>, guard: CollectionCreateGuard, options: { id?: string } = {}): Promise<CollectionRow> {
  const id = options.id ?? newCollectionId();
  const { person, audit } = actorOf(by);
  const title = cleanCollectionTitle(body.title);
  const description = body.description === undefined || body.description === null ? '' : cleanCollectionDescription(body.description);
  const sections = body.sections === undefined ? [] : cleanSections(body.sections);
  const items = body.items === undefined ? [] : await checkItems(ctx, person.id, body.items, sections);
  const cover = body.cover === undefined ? null : checkCover(body.cover, new Set(items.map((item) => item.artifactId)));
  const artifacts = items.map((item) => item.artifactId);
  await guard({ collection: id, title, artifacts });
  const collection = await ctx.catalog.createCollection({ id, ownerUser: person.id, title, description, sections, coverArtifactId: cover, items });
  await ctx.catalog.appendAudit({ actorKind: audit.actorKind, actorId: audit.actorId, action: 'collection.create', detail: { collection: id, title, items: artifacts.length, ...audit.via } });
  return collection;
}

/**
 * A collection's title, description, sections or cover (`body` as {@link SiteCollectionUpdate}), checked, as the
 * change to write; nothing is written. `members` is the list the cover is checked against (the current one when
 * absent).
 */
export async function checkCollectionPatch(ctx: Pick<CollectionCtx, 'catalog'>, collection: CollectionRow, body: Record<string, unknown>, members?: ReadonlySet<string>): Promise<CollectionPatch> {
  const patch: { title?: string; description?: string; sections?: string[]; coverArtifactId?: string | null } = {};
  if (body.title !== undefined) patch.title = cleanCollectionTitle(body.title);
  if (body.description !== undefined) patch.description = body.description === null ? '' : cleanCollectionDescription(body.description);
  if (body.sections !== undefined) patch.sections = cleanSections(body.sections);
  if (body.cover !== undefined) patch.coverArtifactId = checkCover(body.cover, members ?? new Set(await memberIds(ctx, collection.id)));
  return patch;
}

/** A checked change to an existing collection: its new list, out of the trash, its fields. */
export interface CollectionChange {
  items?: ReadonlyArray<{ artifactId: string; section: string | null }>;
  restore?: boolean;
  patch?: CollectionPatch;
}

/**
 * Makes a checked change to an existing collection, whole or not at all: the plugins are asked first (when artifacts
 * are added to it while it is shared, or it leaves the trash while shared: {@link guardCollectionSharing}), then
 * everything is written in one transaction (`Catalog.changeCollection`); then the audit entries (`collection.items`,
 * `collection.restore`, `collection.update`) and the re-check of the open pages of every artifact whose access
 * changed. A list that is the same (order and sections), a restore of one not in the trash and an empty patch change
 * nothing, not even the cache stamps.
 */
export async function changeCollection(ctx: CollectionCtx, by: CollectionActor, collection: CollectionRow, change: CollectionChange): Promise<CollectionRow> {
  const { audit } = actorOf(by);
  const restoring = change.restore === true && collection.trashedAt !== null;
  const current = change.items !== undefined || restoring ? (await ctx.catalog.listCollectionItems(collection.id)).map(({ item }) => item) : [];
  const items = change.items;
  const itemsChanged =
    items !== undefined && !(current.length === items.length && current.every((item, i) => item.artifactId === items[i]!.artifactId && item.section === items[i]!.section));
  const patch = change.patch ?? {};
  const changed = Object.keys(patch);
  if (!itemsChanged && !restoring && changed.length === 0) return collection;

  const before = current.map((item) => item.artifactId);
  const after = itemsChanged ? items!.map((item) => item.artifactId) : before;
  const added = itemsChanged ? after.filter((id) => !before.includes(id)) : [];
  const removed = itemsChanged ? before.filter((id) => !after.includes(id)) : [];
  if (ctx.plugins && (added.length > 0 || restoring)) {
    const sharing = await sharingOf(ctx, collection);
    if (sharing.shared) {
      await guardCollectionSharing(ctx, by, collection, { changes: {}, artifacts: after, added, restore: restoring }, { ids: restoring ? after : added, changes: sharing.changes });
    }
  }

  const updated =
    (await ctx.catalog.changeCollection(collection.id, {
      ...(itemsChanged ? { items: items! } : {}),
      ...(restoring ? { untrash: true } : {}),
      ...(changed.length > 0 ? { patch } : {}),
    })) ?? collection;
  if (itemsChanged) {
    await ctx.catalog.appendAudit({ actorKind: audit.actorKind, actorId: audit.actorId, action: 'collection.items', detail: { collection: collection.id, items: after.length, added, removed, ...audit.via } });
  }
  if (restoring) await ctx.catalog.appendAudit({ actorKind: audit.actorKind, actorId: audit.actorId, action: 'collection.restore', detail: { collection: collection.id, ...audit.via } });
  if (changed.length > 0) await ctx.catalog.appendAudit({ actorKind: audit.actorKind, actorId: audit.actorId, action: 'collection.update', detail: { collection: collection.id, changed, ...audit.via } });
  if (restoring) await refreshArtifacts(ctx, [...before, ...after]);
  else if (itemsChanged) await refreshArtifacts(ctx, [...removed, ...added]);
  return updated;
}

/**
 * Changes a collection's title, description, sections or cover (`body` as {@link SiteCollectionUpdate}). Who may
 * open it does not change.
 */
export async function updateCollection(ctx: CollectionCtx, by: CollectionActor, collection: CollectionRow, body: Record<string, unknown>): Promise<CollectionRow> {
  return changeCollection(ctx, by, collection, { patch: await checkCollectionPatch(ctx, collection, body) });
}

/**
 * Replaces a collection's items with a complete ordered list (idempotent). Artifacts added to a collection that is
 * shared are asked about first (`collection.share` with `added`, then `share.change` for each added artifact: see
 * {@link changeCollection}); the open pages of the artifacts that came or went are re-checked, and the Library streams
 * hear of them.
 */
export async function setCollectionItems(ctx: CollectionCtx, by: CollectionActor, collection: CollectionRow, rawItems: unknown): Promise<CollectionRow> {
  const items = await checkItems(ctx, collection.ownerUser, rawItems, collection.sections);
  return changeCollection(ctx, by, collection, { items });
}

/**
 * Moves a collection to the trash, or out of it: in the trash it gives nobody anything (re-checked at once). Out of
 * it, a shared collection reaches its artifacts again: the plugins are asked first ({@link changeCollection}).
 */
export async function trashCollection(ctx: CollectionCtx, by: CollectionActor, collection: CollectionRow, trashed: boolean): Promise<void> {
  if (!trashed) {
    await changeCollection(ctx, by, collection, { restore: true });
    return;
  }
  const { audit } = actorOf(by);
  if (!(await ctx.catalog.setCollectionTrashed(collection.id, true))) return;
  await ctx.catalog.appendAudit({ actorKind: audit.actorKind, actorId: audit.actorId, action: 'collection.trash', detail: { collection: collection.id, ...audit.via } });
  await refreshArtifacts(ctx, await memberIds(ctx, collection.id));
}

/** Deletes a collection for good, with its sharing (its artifacts stay); the open pages of its artifacts are re-checked. */
export async function deleteCollection(ctx: CollectionCtx, by: CollectionActor, collection: CollectionRow): Promise<void> {
  const { audit } = actorOf(by);
  const members = await memberIds(ctx, collection.id);
  await ctx.catalog.deleteCollection(collection.id);
  await ctx.catalog.appendAudit({ actorKind: audit.actorKind, actorId: audit.actorId, action: 'collection.delete', detail: { collection: collection.id, title: collection.title, ...audit.via } });
  await refreshArtifacts(ctx, members);
}

// ---- the app routes ------------------------------------------------------------------------------------------------

const route = (name: string): string => `/api/open-artifacts.${name}`;

/** The same answer for "no such collection" and "not yours to see": nothing is revealed either way. */
function noCollection(principal: Principal): Error {
  if (principal.kind === 'anonymous') return httpError('unauthorized', 'Sign in to open this collection.', { status: 401 });
  return httpError('not_found', 'No such collection, or it is not shared with you.', { status: 404 });
}

/**
 * Who asks about a collection: the request's person, else the collection's guest by its cookie (while the site lets
 * guests in, `OA_GUESTS`), else anonymous. A Bearer token never reaches here (the app handler refuses it on every app route).
 */
async function askerOf(request: Request, ctx: AppCtx, collectionId: string): Promise<Principal> {
  const auth = await authenticate(request, ctx);
  if (auth.invalid.includes('bearer')) throw httpError('unauthorized', 'The access token is expired, revoked or unknown.', { status: 401 });
  if (auth.principal.kind !== 'anonymous' || !COLLECTION_ID.test(collectionId) || !guestsOn(ctx.config)) return auth.principal;
  const secret = parseCookies(request.headers.get('cookie'))[collectionGuestCookie(ctx.config, collectionId).name];
  const guest = secret ? await ctx.catalog.findGuestBySecret(secret) : undefined;
  if (!guest || guest.artifactId !== collectionId) return auth.principal;
  if (!guest.seenAt || ctx.now().getTime() - Date.parse(guest.seenAt) >= SESSION_TOUCH_MS) await ctx.catalog.seeGuest(guest.id);
  return guestPrincipal(guest);
}

/** The collection `id` names and the asker's role on it, or the {@link noCollection} error. */
async function reachCollection(request: Request, ctx: AppCtx, id: string): Promise<{ principal: Principal; collection: CollectionRow; role: ArtifactRole }> {
  const principal = await askerOf(request, ctx, id);
  const collection = COLLECTION_ID.test(id) ? await ctx.catalog.getCollection(id) : undefined;
  const role = collection ? await roleOnCollection(ctx, principal, collection) : null;
  if (!collection || !role) throw noCollection(principal);
  return { principal, collection, role };
}

/** A collection as someone may see it now: the collection, their role on it, and what of it they see. */
export interface SeenCollection {
  collection: CollectionRow;
  role: ArtifactRole;
  view: SiteCollection;
}

/**
 * Who asks, and the collection `id` names as they may see it, or `seen: null` when it is answered as if it were not
 * there: unknown, collections off (`OA_COLLECTIONS=false`), no role on it, in the trash for anyone but those who manage
 * it, or (for anyone but them) nothing in it they can open once the plugins' `authz.role` had its say while it holds
 * something. What `GET site.collection` answers, and the collection page (`collection-page.ts`) shows.
 */
export async function collectionAsSeen(request: Request, ctx: AppCtx, id: string): Promise<{ principal: Principal; seen: SeenCollection | null }> {
  const principal = await askerOf(request, ctx, id);
  if (ctx.config.collections === false) return { principal, seen: null };
  const collection = COLLECTION_ID.test(id) ? await ctx.catalog.getCollection(id) : undefined;
  const role = collection ? await roleOnCollection(ctx, principal, collection) : null;
  if (!collection || !role) return { principal, seen: null };
  // Only its owner (and the site's admins) see a collection in the trash.
  if (collection.trashedAt !== null && role !== 'owner') return { principal, seen: null };
  const { view, held } = await viewOf(ctx, collection, principal, role);
  // Anyone else sees it only while they can open something in it (a plugin's `authz.role` may say they cannot).
  if (!seesCollection(role, held, view.items.length)) return { principal, seen: null };
  return { principal, seen: { collection, role, view } };
}

/** The collection `id` names, for a change by its owner or a site admin signed in as a person; else 403 or the {@link noCollection} error. */
async function managedCollection(request: Request, ctx: AppCtx, id: unknown): Promise<{ person: UserPrincipal; collection: CollectionRow }> {
  if (typeof id !== 'string' || !id) throw invalid('The body is {id, …}.');
  const { principal, collection, role } = await reachCollection(request, ctx, id);
  if (principal.kind !== 'user' || role !== 'owner') throw httpError('not_granted', 'Only its owner changes a collection.', { status: 403 });
  return { person: principal, collection };
}

async function bodyOf(request: Request, maxBytes = COLLECTION_BODY_BYTES): Promise<Record<string, unknown>> {
  const body = await readJson<unknown>(request, maxBytes);
  if (!isRecord(body)) throw invalid('The body is a JSON object.');
  return body;
}

/** A signed-in person (not a guest, not anonymous), or a 401. */
async function signedInPerson(request: Request, ctx: AppCtx): Promise<{ person: UserPrincipal; principal: Principal }> {
  const auth = await authenticate(request, ctx);
  if (auth.invalid.includes('bearer')) throw httpError('unauthorized', 'The access token is expired, revoked or unknown.', { status: 401 });
  const person = personOf(auth.principal);
  if (!person || auth.principal.kind !== 'user') throw httpError('unauthorized', 'Sign in first.', { status: 401 });
  return { person, principal: auth.principal };
}

/** The view after a change, as the person who made it sees it. */
async function viewAfter(ctx: AppCtx, person: UserPrincipal, id: string): Promise<SiteCollection> {
  const collection = await ctx.catalog.getCollection(id);
  const role = collection ? await roleOnCollection(ctx, person, collection) : null;
  if (!collection || !role) throw httpError('not_found', 'The collection is gone.', { status: 404 });
  return collectionView(ctx, collection, person, role);
}

/** Registers the collection routes of the app origin ({@link SITE_COLLECTION_ROUTES}). */
export function collectionRoutes(router: Router<AppCtx>): void {
  const R = SITE_COLLECTION_ROUTES;

  router.get(route(R.list), async (request, ctx) => {
    collectionsOn(ctx.config);
    const { person, principal } = await signedInPerson(request, ctx);
    const trashed = new URL(request.url).searchParams.get('trashed') === '1';
    return json({ collections: await collectionsListOf(ctx, person, principal, { trashed }) });
  });

  router.get(route(R.get), async (request, ctx) => {
    collectionsOn(ctx.config);
    const id = new URL(request.url).searchParams.get('id') ?? '';
    const { principal, seen } = await collectionAsSeen(request, ctx, id);
    if (!seen) throw noCollection(principal);
    return json({ collection: seen.view });
  });

  router.post(route(R.create), async (request, ctx) => {
    collectionsOn(ctx.config);
    const { person } = await signedInPerson(request, ctx);
    const body = await bodyOf(request);
    const collection = await createCollection(ctx, { via: 'site', principal: person }, body, (detail) => guards.collectionCreate(ctx, person, { ...detail, via: 'site' }));
    return json({ collection: await collectionView(ctx, collection, person, 'owner') }, { status: 201 });
  });

  router.post(route(R.update), async (request, ctx) => {
    collectionsOn(ctx.config);
    const body = await bodyOf(request);
    const { person, collection } = await managedCollection(request, ctx, body.id);
    await updateCollection(ctx, { via: 'site', principal: person }, collection, body);
    return json({ collection: await viewAfter(ctx, person, collection.id) });
  });

  router.post(route(R.items), async (request, ctx) => {
    collectionsOn(ctx.config);
    const body = await bodyOf(request);
    const { person, collection } = await managedCollection(request, ctx, body.id);
    await setCollectionItems(ctx, { via: 'site', principal: person }, collection, body.items);
    return json({ collection: await viewAfter(ctx, person, collection.id) });
  });

  router.post(route(R.trash), async (request, ctx) => {
    collectionsOn(ctx.config);
    const body = await bodyOf(request);
    const { person, collection } = await managedCollection(request, ctx, body.id);
    await trashCollection(ctx, { via: 'site', principal: person }, collection, true);
    return json({});
  });

  router.post(route(R.restore), async (request, ctx) => {
    collectionsOn(ctx.config);
    const body = await bodyOf(request);
    const { person, collection } = await managedCollection(request, ctx, body.id);
    await trashCollection(ctx, { via: 'site', principal: person }, collection, false);
    return json({ collection: await viewAfter(ctx, person, collection.id) });
  });

  router.post(route(R.delete), async (request, ctx) => {
    collectionsOn(ctx.config);
    const body = await bodyOf(request);
    const { person, collection } = await managedCollection(request, ctx, body.id);
    await deleteCollection(ctx, { via: 'site', principal: person }, collection);
    return json({});
  });

  router.get(route(R.share), async (request, ctx) => {
    collectionsOn(ctx.config);
    const id = new URL(request.url).searchParams.get('id') ?? '';
    const { principal, collection, role } = await reachCollection(request, ctx, id);
    // A collection's sharing (its owner's and invitees' addresses, its guests) is for those who manage it only: anyone
    // else is answered as for a collection that is not there.
    if (principal.kind !== 'user' || role !== 'owner') throw noCollection(principal);
    return json(await collectionShareViewOf(ctx, collection, { role, manager: true }));
  });

  router.post(route(R.share), async (request, ctx) => {
    collectionsOn(ctx.config);
    const body = await bodyOf(request, SHARE_BODY_BYTES);
    const { person, collection } = await managedCollection(request, ctx, body.id);
    const by = { via: 'site', principal: person } as const;
    await changeCollectionShare(ctx, collection, by, body, (changes, artifacts) => guardCollectionSharing(ctx, by, collection, { changes, artifacts }, { ids: artifacts, changes }));
    const after = await ctx.catalog.getCollection(collection.id);
    if (!after) throw httpError('not_found', 'The collection is gone.', { status: 404 });
    return json(await collectionShareViewOf(ctx, after, { role: 'owner', manager: true }));
  });
}
