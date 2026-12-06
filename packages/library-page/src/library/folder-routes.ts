/**
 * The daemon's Library API routes for what a folder of this computer's library does besides being made, renamed,
 * pinned, moved and deleted: the artifacts suggested for it, and sharing it to a site (`folder-shares.ts` in the
 * protocol). A host forwards such a call only when its name is here ({@link folderRouteOf}), with the method the table
 * gives: the table is the whole of what the page may ask for. A site's library has none of them. No DOM, so a host's
 * server side uses it too.
 */

/** Each route (`/api/open-artifacts.<name>`), and its method. */
export const FOLDER_ROUTES = Object.freeze({
  'folders.suggestions': 'GET',
  'folders.suggestions.dismiss': 'POST',
  'folders.share.facts': 'GET',
  'folders.share.status': 'GET',
  'folders.share': 'POST',
  'folders.share.settings': 'POST',
  'folders.share.stop': 'POST',
  'folders.share.exclude': 'POST',
} as const);

/** A route of the table. */
export type FolderRoute = keyof typeof FOLDER_ROUTES;

/** The route a name is, when it is one of the table's (checked before a host forwards it); else null. */
export function folderRouteOf(name: unknown): FolderRoute | null {
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(FOLDER_ROUTES, name) ? (name as FolderRoute) : null;
}
