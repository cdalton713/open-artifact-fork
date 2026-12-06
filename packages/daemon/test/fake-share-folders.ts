/**
 * The fake share service (`e2e/lib/fake-share-server.mjs`) with shared folders, for the daemon's folder tests: the fake
 * with `folders` on (the folder calls of `docs/spec/share-service.md`, each share's `visibility`, the folder limit in
 * `/me`, folder pages) and a discovery document that says whether the site takes folders.
 */

import { startFakeShareServer, type FakeShareFolder, type FakeShareServer } from '../../../e2e/lib/fake-share-server.mjs';

export interface FoldersShareServer {
  /** The site's address. */
  origin: string;
  fake: FakeShareServer;
  folders: Map<string, FakeShareFolder>;
  visibility: Map<string, 'link' | 'folder'>;
  /** Every folder call, in order. */
  calls: Array<{ method: string; path: string; body: unknown }>;
  /** A share's own page: 404 for one with no page of its own. */
  page(shareId: string): Promise<number>;
  /** A shared folder's page. */
  folderPage(folderId: string): Promise<number>;
  close(): Promise<void>;
}

/** Starts the fake with folders (`folders: false`: a site that does not take them, its discovery says none). */
export async function startFoldersShareServer(options: { name?: string; folders?: boolean; maxFolders?: number } = {}): Promise<FoldersShareServer> {
  const withFolders = options.folders !== false;
  const maxFolders = options.maxFolders ?? 50;
  const name = options.name ?? 'Team Share';
  const fake = await startFakeShareServer({
    ...(withFolders ? { folders: { max: maxFolders } } : {}),
    discovery: (origin: string) => ({
      open_artifacts: 1,
      site: { name, account_url: `${origin}/account` },
      snapshot: { protocol: 1, api: `${origin}/api/v1`, access: ['link'], roles: ['viewer'], copy: true, ...(withFolders ? { folders: { max: maxFolders } } : {}) },
    }),
  });
  return {
    origin: fake.origin,
    fake,
    folders: fake.folders,
    visibility: fake.visibility,
    calls: fake.folderCalls,
    page: async (shareId) => (await fetch(`${fake.origin}/a/${shareId}`)).status,
    folderPage: async (folderId) => (await fetch(`${fake.origin}/f/${folderId}`)).status,
    close: () => fake.close(),
  };
}
