/**
 * Sharing a library folder on the site: `GET`/`POST /api/open-artifacts.folder.share` (as an artifact's Share panel
 * reads and changes `artifact.share`), and what a folder's link does at `/s/<token>`.
 *
 * Whatever is in a folder, at any depth, follows its sharing (`authz/folders.ts`). Every role on the folder may read
 * the view; only a manager (the tree's owner or a site admin, signed in as a person) changes it, and a change is
 * checked whole before any of it is applied. A folder's link lets in signed-in people only: an anonymous visitor
 * signs in first and comes back to the link.
 */

import {
  FOLDER_ERRORS,
  LIBRARY_ROUTES,
  type CloudMember,
  type FolderGeneralAccess,
  type FolderShareInherited,
  type FolderShareRequest,
  type FolderShareView,
  type ShareRole,
  type ShareView,
} from '@openartifactsai/protocol';
import type { ShareChanges } from '@openartifactsai/host-plugin';
import { folderRoles } from '../authz/folders.ts';
import { capRole, peopleKindOf, peopleKindOn, roleAtLeast } from '../authz/roles.ts';
import type { FolderFacts, FolderLinkRecord, FolderRow } from '../catalog/folders.ts';
import { escapeHtml, htmlPage, type PageLanguage } from '../auth/pages.ts';
import { redirect } from '../auth/flow.ts';
import { authenticate } from '../auth/session.ts';
import { fetchSite, httpError, isTopLevelNavigation, json, readJson, type Router } from '../http.ts';
import { guards } from '../plugins/hooks.ts';
import type { ArtifactRole, GrantSubjectKind, UserRecord } from '../types.ts';
import { accessChanged, folderAsker, folderRoleOf, libraryPath, sharedHere, type FolderAsker } from './folders.ts';
import { signInRedirect } from './pages.ts';
import type { AppCtx } from './services.ts';
import { goneLink, isShareRole, linkRoles, linkUrl, memberOf, MAX_MEMBER_CHANGES, peopleKindOff, SHARE_BODY_BYTES, subjectOf } from './share.ts';
import { personOf, sitePeople } from './views.ts';

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const invalid = (message: string): Error => httpError('invalid_argument', message, { status: 400 });
const noFolder = (): Error => httpError(FOLDER_ERRORS.notFound, 'No such folder, or it is not shared with you.', { status: 404 });

/** A folder's page on the site. */
export function folderPagePath(id: string): string {
  return `/f/${id}`;
}

/** Whether the asker may change the folder's sharing: its owner or a site admin, signed in as a person (not through an agent). */
function mayManageFolder(asker: Pick<FolderAsker, 'principal'>, role: ArtifactRole | null): boolean {
  return asker.principal.kind === 'user' && role === 'owner';
}

/**
 * The folder's links by role; a manager's first look makes the missing ones, on (as an artifact's, decision 23): the
 * general access is the switch, so with `link` they work at once and with `restricted` they let nobody in.
 */
async function folderLinksOf(ctx: AppCtx, folder: FolderRow, create: boolean): Promise<Map<ShareRole, FolderLinkRecord>> {
  const byRole = new Map<ShareRole, FolderLinkRecord>();
  for (const link of await ctx.catalog.listFolderLinks(folder.id)) byRole.set(link.role, link);
  if (create) {
    let made = false;
    for (const role of linkRoles(ctx)) {
      if (byRole.has(role)) continue;
      try {
        byRole.set(role, (await ctx.catalog.createFolderLink(folder.id, role)).link);
        made = true;
      } catch {
        // Made by a request running at the same time: read it.
        const found = (await ctx.catalog.listFolderLinks(folder.id)).find((link) => link.role === role);
        if (found) byRole.set(role, found);
      }
    }
    // A new link lets nobody in until someone opens it, but an open link makes a `link` folder "shared" in lists.
    if (made && folder.generalAccess === 'link') ctx.events.emit('folders-changed', { id: folder.id });
  }
  return byRole;
}

/**
 * The folder's sharing as this asker may see it (`facts`: its chain, as `folderChainsAccess([id])` reads it). A
 * manager sees every link (made on first look); anyone else sees the address of a link only while it works and only up
 * to their own role. The shared folders above it are listed only where the asker has a role. `people` is the kinds of
 * people the site lets it be shared with by name, said only when the site leaves one out.
 */
export async function folderShareView(ctx: AppCtx, asker: Pick<FolderAsker, 'principal'>, folder: FolderRow, role: ArtifactRole, facts: FolderFacts): Promise<FolderShareView> {
  const manager = mayManageFolder(asker, role);
  const linkMap = await folderLinksOf(ctx, folder, manager);
  const linksOn = folder.generalAccess === 'link';
  const links: ShareView['links'] = {};
  for (const linkRole of linkRoles(ctx)) {
    const link = linkMap.get(linkRole);
    if (!link) continue;
    const showUrl = manager || (link.enabled && linksOn && roleAtLeast(role, linkRole));
    const token = showUrl ? await ctx.catalog.folderLinkToken(link.id) : null;
    links[linkRole] = { on: link.enabled, ...(token ? { url: linkUrl(ctx, token) } : {}) };
  }

  const resolve = folderRoles(asker.principal, facts, ctx.config, ctx.now());
  // The chain comes from the folder up: the nearest folder above it first.
  const above = facts.folders.filter((row) => row.id !== folder.id && sharedHere(facts, row) && resolve(row.id).role);
  const grants = await ctx.catalog.listFolderGrants(folder.id);
  const inheritedGrants = facts.grants.filter((grant) => above.some((row) => row.id === grant.folderId));
  const userIds = [folder.ownerUser, ...[...grants, ...inheritedGrants].filter((grant) => grant.subjectKind === 'user').map((grant) => grant.subject)];
  const users: Map<string, UserRecord> = await ctx.catalog.getUsers([...new Set(userIds)]);
  const membersOf = (list: typeof grants): CloudMember[] => list.map((grant) => memberOf(grant, users, manager)).filter((member): member is CloudMember => member !== null);
  const inherited: FolderShareInherited[] = above.map((row) => ({ id: row.id, name: row.name, access: row.generalAccess, members: membersOf(inheritedGrants.filter((grant) => grant.folderId === row.id)) }));
  const owner = users.get(folder.ownerUser);
  return {
    id: folder.id,
    name: folder.name,
    links,
    cloud: {
      url: ctx.config.appOrigin + folderPagePath(folder.id),
      access: folder.generalAccess,
      owner: {
        id: folder.ownerUser,
        name: owner?.name ?? 'Owner',
        ...(owner?.email ? { email: owner.email } : {}),
        ...(owner?.avatar ? { avatar: owner.avatar } : {}),
      },
      members: membersOf(grants),
      canManage: manager,
    },
    inherited,
    // A member of a kind the site has turned off stays listed but gives nothing: the dialog shows them without access.
    ...sitePeople(ctx.config.sharePeople),
  };
}

/** One checked step of a folder share change. */
type Step =
  | { kind: 'access'; access: FolderGeneralAccess }
  | { kind: 'grant'; subjectKind: GrantSubjectKind; subject: string; role: ShareRole }
  | { kind: 'ungrant'; subjectKind: GrantSubjectKind; subject: string }
  | { kind: 'link'; role: ShareRole; on: boolean }
  | { kind: 'reset'; role: ShareRole };

/** Checks a whole change of a folder's sharing and turns it into steps; throws before anything changes. */
async function checkChange(ctx: AppCtx, folder: FolderRow, body: Record<string, unknown>): Promise<Step[]> {
  const steps: Step[] = [];
  if (body.lan !== undefined && body.lan !== false) throw httpError('unsupported', 'A folder has no local network sharing.', { status: 400 });
  if (body.settings !== undefined) throw invalid('A folder has no sharing settings: they are each artifact\'s own.');
  if (body.guests !== undefined) throw invalid('A folder\'s link lets in signed-in people only: there are no guests to change.');
  if (body.access !== undefined) {
    if (body.access !== 'restricted' && body.access !== 'link') throw invalid("A folder's access is restricted or link.");
    steps.push({ kind: 'access', access: body.access });
  }
  if (body.members !== undefined) {
    if (!isRecord(body.members)) throw invalid('members is {<member id>: role or null}.');
    const entries = Object.entries(body.members);
    if (entries.length > MAX_MEMBER_CHANGES) throw invalid(`At most ${MAX_MEMBER_CHANGES} members per change.`);
    for (const [id, role] of entries) {
      if (role !== null && !isShareRole(role)) throw invalid('A member role is editor, commenter or viewer (null removes them).');
      const subject = await subjectOf(ctx, { ownerUser: folder.ownerUser }, id, role !== null);
      // A kind of people the site has turned off (`OA_SHARE_PEOPLE`) cannot be added or given another role; it can be removed.
      if (role !== null && !peopleKindOn(ctx.config, subject.subjectKind)) throw peopleKindOff(peopleKindOf(subject.subjectKind), 'folders');
      steps.push(role === null ? { kind: 'ungrant', ...subject } : { kind: 'grant', ...subject, role });
    }
  }
  if (body.links !== undefined) {
    if (!isRecord(body.links)) throw invalid('links is {editor|commenter|viewer: boolean}.');
    for (const [role, on] of Object.entries(body.links)) {
      if (!isShareRole(role) || typeof on !== 'boolean') throw invalid('links is {editor|commenter|viewer: boolean}.');
      if (on && !roleAtLeast(ctx.config.linkMaxRole, role)) throw httpError('not_granted', `Links on this host give at most ${ctx.config.linkMaxRole}.`, { status: 403 });
      steps.push({ kind: 'link', role, on });
    }
  }
  if (body.reset !== undefined) {
    const roles: unknown[] = Array.isArray(body.reset) ? body.reset : [body.reset];
    for (const role of roles) {
      if (!isShareRole(role)) throw invalid('reset lists editor, commenter or viewer.');
      steps.push({ kind: 'reset', role });
    }
  }
  return steps;
}

/** A checked change as the plugins see it (the guard `folder.share`). */
function changesOf(steps: readonly Step[]): ShareChanges {
  const changes: ShareChanges = {};
  for (const step of steps) {
    if (step.kind === 'access') changes.access = step.access;
    else if (step.kind === 'grant' || step.kind === 'ungrant') (changes.grants ??= []).push({ subjectKind: step.subjectKind, subject: step.subject, role: step.kind === 'grant' ? step.role : null });
    else if (step.kind === 'link') (changes.links ??= []).push({ role: step.role, enabled: step.on });
    else (changes.links ??= []).push({ role: step.role, reset: true });
  }
  return changes;
}

/** Applies checked steps in order; the ids of every artifact whose access they changed. */
async function applyChange(ctx: AppCtx, folder: FolderRow, steps: readonly Step[], by: string): Promise<string[]> {
  const { catalog } = ctx;
  const affected = new Set<string>();
  const add = (change: { affected: string[] } | undefined): void => {
    for (const id of change?.affected ?? []) affected.add(id);
  };
  for (const step of steps) {
    switch (step.kind) {
      case 'access':
        add(await catalog.setFolderGeneralAccess(folder.id, step.access));
        break;
      case 'grant':
        add(await catalog.upsertFolderGrant({ folderId: folder.id, subjectKind: step.subjectKind, subject: step.subject, role: step.role, createdBy: by }));
        break;
      case 'ungrant':
        add(await catalog.removeFolderGrant(folder.id, step.subjectKind, step.subject));
        break;
      case 'link': {
        const link = (await folderLinksOf(ctx, folder, true)).get(step.role);
        if (link) add(await catalog.setFolderLinkEnabled(link.id, step.on));
        break;
      }
      case 'reset': {
        const link = (await catalog.listFolderLinks(folder.id)).find((l) => l.role === step.role);
        if (link) add(await catalog.resetFolderLink(link.id));
        break;
      }
    }
  }
  return [...affected];
}

/** What an audit entry keeps of a change (no link tokens: there are none in a request). */
function auditDetail(folder: FolderRow, body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { folder: folder.id, owner: folder.ownerUser };
  for (const key of ['access', 'members', 'links', 'reset']) if (body[key] !== undefined) out[key] = body[key];
  return out;
}

/** Registers `GET`/`POST /api/open-artifacts.folder.share`. */
export function folderShareRoutes(router: Router<AppCtx>): void {
  router.get(libraryPath(LIBRARY_ROUTES.folderShare), async (request, ctx) => {
    const id = new URL(request.url).searchParams.get('id') ?? '';
    const asker = await folderAsker(request, ctx);
    const { folder, role, facts } = await folderRoleOf(ctx, asker.principal, id);
    if (!folder || !role) throw noFolder();
    return json(await folderShareView(ctx, asker, folder, role, facts));
  });

  router.post(libraryPath(LIBRARY_ROUTES.folderShare), async (request, ctx) => {
    const body = await readJson<unknown>(request, SHARE_BODY_BYTES);
    if (!isRecord(body) || typeof body.id !== 'string') throw invalid('The body is {id, …changes}.');
    const asker = await folderAsker(request, ctx);
    const { folder, role } = await folderRoleOf(ctx, asker.principal, body.id);
    if (!folder || !role) throw noFolder();
    if (!mayManageFolder(asker, role)) throw httpError('not_granted', 'Only its owner changes who may open this folder.', { status: 403 });
    const steps = await checkChange(ctx, folder, body as Record<string, unknown> & Partial<FolderShareRequest>);
    if (steps.length > 0) {
      await guards.folderShare(ctx, asker.principal, { folder: { id: folder.id, name: folder.name, owner: folder.ownerUser }, changes: changesOf(steps) });
      const affected = await applyChange(ctx, folder, steps, asker.person.id);
      await ctx.catalog.appendAudit({ actorKind: 'user', actorId: asker.person.id, action: 'folder.share', detail: auditDetail(folder, body) });
      ctx.events.emit('folders-changed', { id: folder.id });
      await accessChanged(ctx, affected);
    }
    const after = await folderRoleOf(ctx, asker.principal, folder.id);
    if (!after.folder || !after.role) throw noFolder();
    return json(await folderShareView(ctx, asker, after.folder, after.role, after.facts));
  });
}

// ---- /s/<token> of a folder's link ------------------------------------------------------------------------------

const WORDS = {
  en: {
    invited: (what: string) => `You were invited to ${what} what is in this folder.`,
    confirm: (who: string) => `Open it as ${who}? Your account joins this folder through the link.`,
    open: 'Open it',
    roles: { editor: 'edit', commenter: 'comment on', viewer: 'view' } as Record<ShareRole, string>,
  },
  zh: {
    invited: (what: string) => `你被邀请${what}这个文件夹里的内容。`,
    confirm: (who: string) => `以 ${who} 的身份打开？你的账号会通过这个链接加入这个文件夹。`,
    open: '打开',
    roles: { editor: '编辑', commenter: '评论', viewer: '查看' } as Record<ShareRole, string>,
  },
} satisfies Record<PageLanguage, unknown>;

/**
 * `/s/<token>` for a folder's link. While it works (on, at most the host's link role, its folder there with general
 * access `link`), a signed-in person joins (a `folder_guests` row; nothing when they already have at least its role)
 * and goes to the folder's page; anyone else signs in first and comes back here. A link that does not work answers
 * as an artifact's that does not.
 */
export async function folderLinkVisit(request: Request, ctx: AppCtx, link: FolderLinkRecord, lang: PageLanguage): Promise<Response> {
  const folder = link.enabled && roleAtLeast(ctx.config.linkMaxRole, link.role) ? await ctx.catalog.getFolder(link.folderId) : undefined;
  if (!folder || folder.generalAccess !== 'link') return goneLink(lang);
  const auth = await authenticate(request, ctx);
  const person = personOf(auth.principal);
  const here = new URL(request.url);
  if (!person || auth.principal.kind !== 'user') return signInRedirect(here.pathname);
  const to = folderPagePath(folder.id);
  const role = capRole(link.role, ctx.config.linkMaxRole);
  const asker = await folderAsker(request, ctx);
  const now = (await folderRoleOf(ctx, asker.principal, folder.id)).role;
  if (now && roleAtLeast(now, role)) return redirect(to);
  // A GET joins only when it is the person's own visit (a top-level navigation not started by a sibling host of the
  // same site); anything else gets a page that asks, whose button posts back here (a write: same-origin only).
  if (request.method !== 'POST' && (!isTopLevelNavigation(request) || fetchSite(request) === 'same-site')) {
    const w = WORDS[lang];
    return htmlPage({
      title: folder.name,
      lang,
      body:
        `<h1>${escapeHtml(folder.name)}</h1><p>${escapeHtml(w.invited(w.roles[role]))}</p>` +
        `<p>${escapeHtml(w.confirm(person.name))}</p><form method="post"><button type="submit">${escapeHtml(w.open)}</button></form>`,
    });
  }
  const joined = await ctx.catalog.joinFolderGuest(link.id, person.id);
  await ctx.catalog.appendAudit({ actorKind: 'user', actorId: person.id, action: 'folder.join', detail: { folder: folder.id, role, via: 'link' } });
  ctx.events.emit('folders-changed', { id: folder.id });
  await accessChanged(ctx, joined.affected);
  return redirect(to);
}
