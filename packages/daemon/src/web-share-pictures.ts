/**
 * The pictures a snapshot carries beside the artifact's own files, at `_pictures/<key>.png`: the artifact's charts,
 * diagrams, SVG uploads and cropped pictures as bitmaps, so that a reader can copy the page into an editor of another
 * service, which takes neither SVG nor a crop. They are made on this computer before a revision goes up, by the type's
 * own `export` action (`format: "article"`), and kept by key, so one that did not change is not made again.
 *
 * They follow from the artifact's content alone. So they are no change of it (`listingDigest` does not count them), and
 * a copy of the snapshot leaves them out (`copyPlan`). A share never waits long for them or fails for want of them.
 */

import { readdirSync, rmSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { TYPE_SERVER_ROUTES, type ArtifactRecord } from '@openartifactsai/protocol';
import { openArtifactsHome } from './paths.ts';
import type { TypeServers } from './servers.ts';
import type { ArtifactStore } from './store.ts';
import type { TypeInfo } from './types.ts';
import { sharedPicture, type SharedFile } from './web-share-files.ts';

/** How long a share waits for its pictures before it goes without them. */
const PICTURES_MS = 60_000;

/** A kept picture no share used for this long is removed. */
const KEPT_MS = 30 * 24 * 60 * 60_000;

const KEPT_NAME = /^[0-9a-f]{32}(?:\.[0-9a-f]+)?\.(?:png|tmp)$/;

export interface SharePicturesServices {
  store: Pick<ArtifactStore, 'authorizedRoot'>;
  servers: Pick<TypeServers, 'actions' | 'call'>;
  typeOf: (record: ArtifactRecord) => TypeInfo | null;
  /** Opens the artifact on its type server, as every action on it needs. */
  openPage: (record: ArtifactRecord) => Promise<unknown>;
  log: (line: string) => void;
}

/**
 * Where the pictures are kept: `<home>/cache/pictures`, or the artifact's own `_agent/pictures` when its type server
 * may write nowhere but its workspace. Neither is ever shared.
 */
export function pictureFolder(record: Pick<ArtifactRecord, 'workspaceDirectory'>, root: string): string {
  return record.workspaceDirectory ? join(root, '_agent', 'pictures') : join(openArtifactsHome(), 'cache', 'pictures');
}

/** Removes the pictures no share has used for a month. */
export function prunePictures(folder: string, now = Date.now()): void {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return;
  }
  for (const name of names) {
    if (!KEPT_NAME.test(name)) continue;
    try {
      if (now - statSync(join(folder, name)).mtimeMs > KEPT_MS) rmSync(join(folder, name), { force: true });
    } catch {
      // Gone meanwhile, or in use: the next share looks again.
    }
  }
}

/** The pictures to add to a revision of `record`. Empty when it has none, its type makes none, or making them failed. */
export async function sharePictures(record: ArtifactRecord, services: SharePicturesServices): Promise<SharedFile[]> {
  const { store, servers, typeOf, openPage, log } = services;
  const type = typeOf(record);
  // A page's pictures are files a reader's page loads as they are.
  if (!type || type.runtime === 'frame') return [];
  try {
    const action = (await servers.actions(type))?.find((each) => each.name === 'export');
    const formats = (action?.schema as { properties?: { format?: { enum?: unknown } } } | undefined)?.properties?.format?.enum;
    if (!Array.isArray(formats) || !formats.includes('article')) return [];
    await openPage(record);
    const root = store.authorizedRoot(record);
    const folder = pictureFolder(record, root);
    const args = { format: 'article', pictures: { types: ['image/png'], made: folder } };
    const answer = await servers.call<{ pictures?: unknown }>(type, 'POST', `${TYPE_SERVER_ROUTES.actions}export`, { id: record.id, root, args }, undefined, PICTURES_MS);
    const files = new Map<string, SharedFile>();
    const now = new Date();
    for (const { key } of Array.isArray(answer?.pictures) ? (answer.pictures as Array<{ key?: unknown }>) : []) {
      const shared = typeof key === 'string' ? sharedPicture(folder, key) : null;
      if (!shared) continue;
      utimesSync(shared.file, now, now);
      files.set(shared.path, shared);
    }
    prunePictures(folder);
    return [...files.values()];
  } catch (error) {
    log(`share: ${record.id} goes up without pictures of its charts (${(error as Error)?.message ?? error})`);
    return [];
  }
}
