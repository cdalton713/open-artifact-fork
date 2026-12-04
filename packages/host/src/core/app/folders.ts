/**
 * The site's library folders (this fork, FORK.md): one {@link FolderOpRequest} handler that the Library routes, the
 * Link API (`link.folders`) and the Artifact tool's `folder` action all call. Folders are site-wide and flat; any
 * signed-in person (or their agent) manages them; moving an artifact needs its owner or an editor, which the caller
 * checks through `reachEditor`. Every change goes to the audit log.
 */

import { FOLDER_OPS, MAX_FOLDER_NAME, type FolderOpRequest, type FolderOpResult, type LibraryFolder } from '@open-artifact/protocol';
import { httpError } from '../http.ts';
import type { ArtifactRow } from '../types.ts';
import type { AppCtx } from './services.ts';

/** Who asks: a person, or an agent acting for them. */
export interface FolderActor {
  kind: 'user' | 'agent';
  /** The user id, or the agent token's id. */
  id: string;
  /** The person (an agent's user). */
  userId: string;
}

const invalid = (message: string): Error => httpError('invalid_argument', message, { status: 400 });

/** The same answer for "no such folder" by id or by name. */
export const noFolder = (): Error => httpError('not_found', 'No such folder.', { status: 404 });

/** A folder name: trimmed, inner spaces folded, not empty, at most {@link MAX_FOLDER_NAME} characters. */
export function folderName(value: unknown): string {
  if (typeof value !== 'string') throw invalid('name is a string.');
  const name = value.trim().replace(/\s+/g, ' ');
  if (!name) throw invalid('The folder name is empty.');
  if (name.length > MAX_FOLDER_NAME) throw invalid(`A folder name has at most ${MAX_FOLDER_NAME} characters.`);
  return name;
}

/** A folder by its id, else by its exact name; a 404 when neither. */
export async function findFolder(ctx: Pick<AppCtx, 'catalog'>, ref: unknown): Promise<LibraryFolder> {
  if (typeof ref !== 'string' || !ref.trim()) throw invalid('folder is a folder id or name.');
  const folder = (await ctx.catalog.getFolder(ref)) ?? (await ctx.catalog.folderNamed(ref.trim().replace(/\s+/g, ' ')));
  if (!folder) throw noFolder();
  return folder;
}

/** Runs one folder operation. `reachEditor` answers the artifact when the actor is its owner or an editor, else throws. */
export async function folderOp(
  ctx: Pick<AppCtx, 'catalog' | 'events'>,
  actor: FolderActor,
  request: unknown,
  reachEditor: (artifactId: string) => Promise<ArtifactRow>,
): Promise<FolderOpResult> {
  if (!request || typeof request !== 'object') throw invalid('The body is {op, …}.');
  const body = request as Partial<FolderOpRequest>;
  if (!FOLDER_OPS.includes(body.op as FolderOpRequest['op'])) throw invalid(`op is one of ${FOLDER_OPS.join(', ')}.`);
  const audit = (action: string, detail: unknown, artifactId?: string): Promise<unknown> =>
    ctx.catalog.appendAudit({ actorKind: actor.kind, actorId: actor.id, ...(artifactId ? { artifactId } : {}), action, detail });
  switch (body.op) {
    case 'list':
      return { folders: await ctx.catalog.listFolders() };
    case 'create': {
      const folder = await ctx.catalog.createFolder(folderName(body.name), actor.userId);
      await audit('folder.create', { folder: folder.id, name: folder.name });
      return { folder };
    }
    case 'rename': {
      const folder = await findFolder(ctx, body.folder);
      const name = folderName(body.name);
      if (name !== folder.name) {
        await ctx.catalog.renameFolder(folder.id, name);
        await audit('folder.rename', { folder: folder.id, from: folder.name, name });
      }
      return { folder: { ...folder, name } };
    }
    case 'delete': {
      const folder = await findFolder(ctx, body.folder);
      // Its artifacts stay where they are, in no folder.
      await ctx.catalog.deleteFolder(folder.id);
      await audit('folder.delete', { folder: folder.id, name: folder.name });
      return { deleted: folder.id };
    }
    case 'move': {
      if (typeof body.id !== 'string' || !body.id) throw invalid('id is the artifact to move.');
      const artifact = await reachEditor(body.id);
      let folder: LibraryFolder | null = null;
      if (body.folder !== null && body.folder !== undefined && body.folder !== '') {
        folder = await findFolder(ctx, body.folder).catch(async (error: unknown) => {
          // `create`: a name not on the site yet is made first.
          if (!body.create || typeof body.folder !== 'string' || (await ctx.catalog.getFolder(body.folder))) throw error;
          const made = await ctx.catalog.createFolder(folderName(body.folder), actor.userId);
          await audit('folder.create', { folder: made.id, name: made.name });
          return made;
        });
      } else if (body.folder === undefined) throw invalid('folder is a folder id or name, or null for none.');
      await ctx.catalog.setFolder(artifact.id, folder?.id ?? null);
      await audit('artifact.folder', { folder: folder?.id ?? null }, artifact.id);
      ctx.events.emit('artifact-changed', { id: artifact.id });
      return { id: artifact.id, folder: folder ? { id: folder.id, name: folder.name } : null };
    }
  }
  throw invalid(`op is one of ${FOLDER_OPS.join(', ')}.`);
}
