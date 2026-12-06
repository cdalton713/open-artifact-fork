/**
 * The Link routes of library folders put on the site from a computer (`LINK_FOLDER_ROUTES`, `protocol/src/link.ts`):
 * `link.folders` (put), `link.folders.stop`, and `link.folder.share` (read and change a folder's sharing). Each needs
 * the token's `share` scope as well as `link` (403 `scope_missing` without it).
 *
 * `link.folders` is idempotent by the owner and the computer's key for the folder. It makes the folder (at the top of
 * the person's own tree) or brings it up to date: its subfolders (each known by its own key, `folders.link_key`), its
 * name, description and home page, and where the person's own artifacts named in the request are. It changes only
 * what it put there: folders whose key it names, and the artifacts it names; whatever else is in the folder stays as
 * it is. A subfolder it put there before and does not name now is deleted as the site deletes a folder (what it holds
 * moves up a level). `access` is applied only when the call makes the folder. Its moves need no preview (the
 * computer's person asked for them), and those that change who may open an artifact ask the guard `folder.move` and
 * are audited, as on the site. The guard `folder.publish` is asked first. `remove` names artifacts the computer filed
 * there before and took out since: each that is still the person's own and still in the folder's subtree (in the
 * trash or not, so a restore does not bring the folder's access back) goes to the top level of their library by the
 * same path; any other id is skipped without a word, so the answer tells nothing of artifacts that are not theirs.
 *
 * `link.folders.stop` makes the folder its owner's alone (`restricted`, every share removed, every link off) and
 * forgets the keys of it and its subfolders; the folders and the artifacts stay in the person's library.
 *
 * `link.folder.share` reads and changes a folder of the person's own tree as the site's Share panel does
 * (`app/folder-share.ts`: the same view with its guests, checks, guard `folder.share` with `via: 'link'`, audit entry
 * and events). Another person's folder is 404 `not_found`.
 */

import {
  ARTIFACT_ID,
  FOLDER_ERRORS,
  FOLDER_ID,
  FOLDER_LIMITS,
  folderDescription,
  LINK_API_PREFIX,
  LINK_FOLDER_ROUTES,
  type LinkFolderPutResult,
  type ShareRole,
} from '@openartifactsai/protocol';
import type { ShareChanges } from '@openartifactsai/host-plugin';
import { movePreview } from '../authz/folders.ts';
import type { FolderRow } from '../catalog/folders.ts';
import { httpError, json, readJson, type BaseCtx, type Router } from '../http.ts';
import { guards } from '../plugins/hooks.ts';
import type { AgentPrincipal, ArtifactRow } from '../types.ts';
import { changeFolderShare, folderPagePath, folderRef, folderShareView } from '../app/folder-share.ts';
import { accessChanged, folderRoleOf, type FolderCtx } from '../app/folders.ts';
import { isShareRole, linkRoles, SHARE_BODY_BYTES } from '../app/share.ts';
import { LINK_JSON_BYTES } from './services.ts';

/** A key a computer names a folder by (its own folder id). */
const KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const invalid = (message: string): Error => httpError('invalid_argument', message, { status: 400 });
const noFolder = (): Error => httpError(FOLDER_ERRORS.notFound, 'No such folder of yours on this site.', { status: 404 });

type AgentRoute<C extends BaseCtx> = (handler: (request: Request, ctx: C & { params: Record<string, string> }, agent: AgentPrincipal) => Promise<Response>) => (request: Request, ctx: C & { params: Record<string, string> }) => Promise<Response>;

/** A checked `link.folders` request. */
interface FolderPut {
  key: string;
  name: string;
  description: string | null | undefined;
  home: string | null;
  folders: Array<{ key: string; name: string; parent: string | null }>;
  items: Array<{ artifact: string; folder: string | null }>;
  remove: string[];
  access?: { general: 'restricted' | 'link'; role: ShareRole };
}

/** Checks a `link.folders` body's shape (who owns what is checked against the catalog next). */
function putOf(body: unknown): FolderPut {
  if (!isRecord(body)) throw invalid('The body is a LinkFolderPut.');
  if (typeof body.key !== 'string' || !KEY.test(body.key)) throw invalid("key is the computer's folder id.");
  if (typeof body.name !== 'string') throw invalid('name is the folder\'s name.');
  let description: string | null | undefined;
  if (body.description !== undefined) {
    if (typeof body.description !== 'string') throw httpError(FOLDER_ERRORS.descriptionInvalid, 'description is plain text.', { status: 400 });
    const checked = folderDescription(body.description);
    if ('problem' in checked) throw httpError(FOLDER_ERRORS.descriptionInvalid, checked.problem === 'too_long' ? 'The description is too long.' : 'The description holds a character plain text cannot.', { status: 400 });
    description = checked.description || null;
  } else description = null;
  if (body.home !== undefined && body.home !== null && (typeof body.home !== 'string' || !ARTIFACT_ID.test(body.home))) throw httpError(FOLDER_ERRORS.homeInvalid, "home is an artifact's id or null.", { status: 400 });
  if (!Array.isArray(body.folders)) throw invalid('folders is the list of its subfolders, [] for none.');
  if (body.folders.length >= FOLDER_LIMITS.folders) throw httpError(FOLDER_ERRORS.limit, `A library holds ${FOLDER_LIMITS.folders} folders at most.`, { status: 409 });
  const keys = new Set<string>([body.key]);
  const folders: FolderPut['folders'] = [];
  for (const [index, sub] of body.folders.entries()) {
    if (!isRecord(sub) || typeof sub.key !== 'string' || !KEY.test(sub.key)) throw invalid(`folders[${index}].key is the computer's folder id.`);
    if (typeof sub.name !== 'string') throw invalid(`folders[${index}].name is the folder's name.`);
    if (sub.parent !== null && typeof sub.parent !== 'string') throw invalid(`folders[${index}].parent is its parent's key, or null.`);
    if (keys.has(sub.key)) throw invalid(`The key ${sub.key} is sent twice.`);
    keys.add(sub.key);
    folders.push({ key: sub.key, name: sub.name, parent: sub.parent === body.key ? null : (sub.parent as string | null) });
  }
  for (const sub of folders) if (sub.parent !== null && !keys.has(sub.parent)) throw invalid(`folders: ${sub.key}'s parent ${sub.parent} is not sent.`);
  // Every subfolder reaches the folder: no cycle among them.
  const parentOf = new Map(folders.map((sub) => [sub.key, sub.parent]));
  for (const sub of folders) {
    const walked = new Set<string>();
    for (let at: string | null = sub.key; at !== null; at = parentOf.get(at) ?? null) {
      if (walked.has(at)) throw invalid(`folders: ${sub.key} is inside itself.`);
      walked.add(at);
    }
  }
  if (!Array.isArray(body.items)) throw invalid('items is the list of its artifacts, [] for none.');
  if (body.items.length > FOLDER_LIMITS.children * 10) throw httpError('too_large', 'Too many items in one call.', { status: 413 });
  const items: FolderPut['items'] = [];
  const named = new Set<string>();
  for (const [index, item] of body.items.entries()) {
    if (!isRecord(item) || typeof item.artifact !== 'string' || !ARTIFACT_ID.test(item.artifact)) throw invalid(`items[${index}].artifact is an artifact's id.`);
    const folder = item.folder === undefined || item.folder === null || item.folder === body.key ? null : item.folder;
    if (folder !== null && (typeof folder !== 'string' || !keys.has(folder))) throw invalid(`items[${index}].folder is a subfolder's key, or null.`);
    if (named.has(item.artifact)) throw invalid(`The artifact ${item.artifact} is sent twice.`);
    named.add(item.artifact);
    items.push({ artifact: item.artifact, folder: folder as string | null });
  }
  const remove: string[] = [];
  if (body.remove !== undefined) {
    if (!Array.isArray(body.remove)) throw invalid("remove is a list of artifacts' ids.");
    if (body.remove.length > FOLDER_LIMITS.children * 10) throw httpError('too_large', 'Too many artifacts to remove in one call.', { status: 413 });
    const listed = new Set<string>();
    for (const [index, id] of body.remove.entries()) {
      if (typeof id !== 'string' || !ARTIFACT_ID.test(id)) throw invalid(`remove[${index}] is an artifact's id.`);
      if (named.has(id)) throw invalid(`The artifact ${id} is both in items and in remove.`);
      if (listed.has(id)) continue;
      listed.add(id);
      remove.push(id);
    }
  }
  const home = typeof body.home === 'string' ? body.home : null;
  if (home !== null && !items.some((item) => item.artifact === home && item.folder === null)) {
    throw httpError(FOLDER_ERRORS.homeInvalid, 'The home page is one of the items directly in the folder.', { status: 400 });
  }
  let access: FolderPut['access'];
  if (body.access !== undefined) {
    if (!isRecord(body.access) || (body.access.general !== 'restricted' && body.access.general !== 'link') || !isShareRole(body.access.role)) {
      throw invalid("access is {general: 'restricted' | 'link', role: 'viewer' | 'commenter' | 'editor'}.");
    }
    access = { general: body.access.general, role: body.access.role };
  }
  return { key: body.key, name: body.name, description, home, folders, items, remove, ...(access ? { access } : {}) };
}

/** The subfolders in an order that has each parent before its children. */
function parentsFirst(folders: FolderPut['folders']): FolderPut['folders'] {
  const out: FolderPut['folders'] = [];
  const placed = new Set<string>();
  let left = [...folders];
  while (left.length > 0) {
    const ready = left.filter((sub) => sub.parent === null || placed.has(sub.parent));
    for (const sub of ready) placed.add(sub.key);
    out.push(...ready);
    left = left.filter((sub) => !placed.has(sub.key));
    if (ready.length === 0) break; // a cycle: refused by putOf already
  }
  return out;
}

/** Registers the folder routes of the Link (inside the `share` block of `linkApiRoutes`). */
export function linkFolderRoutes<C extends BaseCtx>(router: Router<C>, withAgent: AgentRoute<C>, folderCtx: (ctx: BaseCtx) => FolderCtx, needShareScope: (agent: AgentPrincipal) => void): void {
  const route = (name: string): string => `${LINK_API_PREFIX}${name}`;

  /** A folder of the token user's own tree, by its id on the site. */
  const ownFolder = async (ctx: BaseCtx, agent: AgentPrincipal, id: unknown): Promise<FolderRow> => {
    if (typeof id !== 'string' || !FOLDER_ID.test(id)) throw invalid("id is a folder's id on this site.");
    const folder = await ctx.catalog.getFolder(id);
    if (!folder || folder.ownerUser !== agent.user.id) throw noFolder();
    return folder;
  };
  const actor = (agent: AgentPrincipal) => ({ via: 'link' as const, principal: agent, actor: { kind: 'agent' as const, id: agent.id }, userId: agent.user.id });

  router.post(
    route(LINK_FOLDER_ROUTES.folders),
    withAgent(async (request, ctx, agent) => {
      needShareScope(agent);
      const put = putOf(await readJson<unknown>(request, LINK_JSON_BYTES));
      const context = folderCtx(ctx);
      const userId = agent.user.id;
      // Only the person's own artifacts, outside the trash: anything else is one that does not exist.
      const rows = await ctx.catalog.getArtifacts(put.items.map((item) => item.artifact));
      for (const item of put.items) {
        const row = rows.get(item.artifact);
        if (!row || row.ownerUser !== userId || row.trashedAt !== null) throw httpError('not_found', `No artifact ${item.artifact} of yours on this site.`, { status: 404 });
      }
      const tree = await ctx.catalog.listFoldersOf(userId);
      let root = tree.find((row) => row.linkKey === put.key);
      await guards.folderPublish(ctx, agent, {
        key: put.key,
        name: put.name,
        artifacts: put.items.map((item) => item.artifact),
        remove: put.remove,
        replaces: !!root,
        ...(root ? { folder: { id: root.id, name: root.name, owner: root.ownerUser } } : {}),
      });

      const affected = new Set<string>();
      const add = (change: { affected: string[] } | undefined): void => {
        for (const id of change?.affected ?? []) affected.add(id);
      };
      const created = !root;
      if (!root) {
        root = await ctx.catalog.createFolder({ name: put.name, parentId: null, createdBy: userId, description: put.description ?? null, linkKey: put.key });
        if (put.access) {
          // Made with the access asked for: its general access, and for `link` the one link that gives the role.
          const links = Object.fromEntries(linkRoles(context).map((role) => [role, role === put.access!.role]));
          const made = root;
          await changeFolderShare(context, made, actor(agent), { access: put.access.general, ...(put.access.general === 'link' ? { links } : {}) }, (changes) =>
            guards.folderShare(ctx, agent, { folder: folderRef(made), changes, via: 'link' }),
          );
        }
      } else {
        root = await ctx.catalog.updateFolder(root.id, { name: put.name, description: put.description ?? null });
      }

      // The subfolders: those it put there before are known by their keys, in this folder's subtree only.
      const subtree = new Map((await ctx.catalog.folderSubtree(root.id)).map((row) => [row.id, row]));
      const byKey = new Map<string, FolderRow>();
      for (const row of tree) {
        if (row.linkKey === null || row.id === root.id) continue;
        if (!subtree.has(row.id)) {
          if (put.folders.some((sub) => sub.key === row.linkKey)) throw httpError('conflict', `The key ${row.linkKey} names a folder elsewhere in your library on this site.`, { status: 409 });
          continue;
        }
        byKey.set(row.linkKey, row);
      }
      const ids: Record<string, string> = {};
      for (const sub of parentsFirst(put.folders)) {
        const parentId = sub.parent === null ? root.id : ids[sub.parent]!;
        const kept = byKey.get(sub.key);
        if (!kept) {
          const made = await ctx.catalog.createFolder({ name: sub.name, parentId, createdBy: userId, linkKey: sub.key });
          ids[sub.key] = made.id;
          continue;
        }
        ids[sub.key] = kept.id;
        if (kept.name !== sub.name) await ctx.catalog.updateFolder(kept.id, { name: sub.name });
        if (kept.parentId !== parentId) add(await ctx.catalog.moveFolder(kept.id, parentId));
      }
      // A subfolder it put there before and does not name now goes as the site deletes one: what it holds moves up.
      const wanted = new Set(put.folders.map((sub) => sub.key));
      for (const [key, row] of byKey) {
        if (wanted.has(key)) continue;
        const gone = await ctx.catalog.deleteFolder(row.id, { contents: 'up' });
        add(gone);
        await ctx.catalog.appendAudit({ actorKind: 'agent', actorId: agent.id, action: 'folder.delete', detail: { folder: row.id, name: row.name, owner: row.ownerUser, moved: gone.moved, artifacts: gone.affected.length, via: 'link' } });
      }

      // The artifacts it names, each where the request says. A move that changes who may open it asks the guard and
      // is audited; it needs no preview here.
      const file = async (artifact: ArtifactRow, current: string | null, to: string | null): Promise<void> => {
        const facts = await ctx.catalog.folderChainsAccess([current, to].filter((id): id is string => id !== null));
        const { preview, changes } = await movePreview(facts, { kind: 'artifact', id: artifact.id, owner: artifact.ownerUser, from: current, to }, ctx.now(), ctx.config);
        if (changes) await guards.folderMove(ctx, agent, artifact, { kind: 'artifact', id: artifact.id, from: current, to, gains: preview.gains, loses: preview.loses, via: 'link' });
        add(await ctx.catalog.moveArtifactToFolder(artifact.id, to));
        if (changes) {
          await ctx.catalog.appendAudit({ actorKind: 'agent', actorId: agent.id, artifactId: artifact.id, action: 'folder.move', detail: { kind: 'artifact', id: artifact.id, from: current, to, gains: preview.gains, loses: preview.loses, via: 'link' } });
        }
        context.events.emit('artifact-changed', { id: artifact.id });
      };
      for (const item of put.items) {
        const to = item.folder === null ? root.id : ids[item.folder]!;
        const current = (await ctx.catalog.artifactFolderId(item.artifact)) ?? null;
        if (current !== to) await file(rows.get(item.artifact)!, current, to);
      }
      // The artifacts it took out: to the top level, each only while it is the person's own and still in this subtree.
      let removed = 0;
      if (put.remove.length > 0) {
        const inTree = new Set((await ctx.catalog.folderSubtree(root.id)).map((row) => row.id));
        const removing = await ctx.catalog.getArtifacts(put.remove);
        for (const id of put.remove) {
          const artifact = removing.get(id);
          if (!artifact || artifact.ownerUser !== userId) continue;
          const current = (await ctx.catalog.artifactFolderId(id)) ?? null;
          if (current === null || !inTree.has(current)) continue;
          await file(artifact, current, null);
          removed += 1;
        }
      }
      // Read again: a move out of the folder clears its home page.
      root = (await ctx.catalog.getFolder(root.id)) ?? root;
      if (root.homeArtifact !== put.home) root = await ctx.catalog.updateFolder(root.id, { home: put.home });

      await ctx.catalog.appendAudit({
        actorKind: 'agent',
        actorId: agent.id,
        action: 'link.folders',
        detail: { key: put.key, folder: root.id, created, folders: put.folders.length, items: put.items.length, removed, user: userId },
      });
      context.events.emit('folders-changed', { id: root.id });
      await accessChanged(context, [...affected]);
      const answer: LinkFolderPutResult = { folder: { id: root.id, url: `${ctx.config.appOrigin}${folderPagePath(root.id)}` }, folders: ids, created };
      return json(answer, created ? { status: 201 } : {});
    }),
  );

  router.post(
    route(LINK_FOLDER_ROUTES.foldersStop),
    withAgent(async (request, ctx, agent) => {
      needShareScope(agent);
      const body = await readJson<unknown>(request, LINK_JSON_BYTES);
      if (!isRecord(body) || typeof body.key !== 'string' || !KEY.test(body.key)) throw invalid("The body is {key}: the computer's folder id.");
      const root = await ctx.catalog.findFolderByLinkKey(agent.user.id, body.key);
      if (!root) throw noFolder();
      const context = folderCtx(ctx);
      const [grants, links] = await Promise.all([ctx.catalog.listFolderGrants(root.id), ctx.catalog.listFolderLinks(root.id)]);
      const changes: ShareChanges = {
        access: 'restricted',
        ...(grants.length ? { grants: grants.map((grant) => ({ subjectKind: grant.subjectKind, subject: grant.subject, role: null })) } : {}),
        ...(links.some((link) => link.enabled) ? { links: links.filter((link) => link.enabled).map((link) => ({ role: link.role, enabled: false })) } : {}),
      };
      await guards.folderShare(ctx, agent, { folder: folderRef(root), changes, via: 'link' });
      const affected = new Set<string>();
      const add = (change: { affected: string[] } | undefined): void => {
        for (const id of change?.affected ?? []) affected.add(id);
      };
      add(await ctx.catalog.setFolderGeneralAccess(root.id, 'restricted'));
      for (const grant of grants) add(await ctx.catalog.removeFolderGrant(root.id, grant.subjectKind, grant.subject));
      for (const link of links) if (link.enabled) add(await ctx.catalog.setFolderLinkEnabled(link.id, false));
      // No longer the computer's: neither it nor its subfolders answer to a key.
      for (const row of await ctx.catalog.folderSubtree(root.id)) if (row.linkKey !== null) await ctx.catalog.setFolderLinkKey(row.id, null);
      await ctx.catalog.appendAudit({ actorKind: 'agent', actorId: agent.id, action: 'link.folders.stop', detail: { key: body.key, folder: root.id, user: agent.user.id, grants: grants.length } });
      context.events.emit('folders-changed', { id: root.id });
      await accessChanged(context, [...affected]);
      return json({});
    }),
  );

  router.get(
    route(LINK_FOLDER_ROUTES.folderShare),
    withAgent(async (request, ctx, agent) => {
      needShareScope(agent);
      const folder = await ownFolder(ctx, agent, new URL(request.url).searchParams.get('id'));
      const { facts } = await folderRoleOf(ctx, agent, folder.id);
      return json(await folderShareView(folderCtx(ctx), { principal: agent, manager: true }, folder, 'owner', facts));
    }),
  );

  router.post(
    route(LINK_FOLDER_ROUTES.folderShare),
    withAgent(async (request, ctx, agent) => {
      needShareScope(agent);
      const body = await readJson<unknown>(request, SHARE_BODY_BYTES);
      if (!isRecord(body) || typeof body.id !== 'string') throw invalid('The body is {id, …changes} (a FolderShareRequest).');
      const folder = await ownFolder(ctx, agent, body.id);
      const context = folderCtx(ctx);
      await changeFolderShare(context, folder, actor(agent), body, (changes) => guards.folderShare(ctx, agent, { folder: folderRef(folder), changes, via: 'link' }));
      const after = await ownFolder(ctx, agent, folder.id);
      const { facts } = await folderRoleOf(ctx, agent, after.id);
      return json(await folderShareView(context, { principal: agent, manager: true }, after, 'owner', facts));
    }),
  );
}
