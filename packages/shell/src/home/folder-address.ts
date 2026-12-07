/**
 * The library folder on screen, kept in the page's address: the daemon's own page names it in the hash
 * (`#folder/<id>`, library/page.ts), a site's home page in the path (`/f/<id>`). Both keep the page's store and the
 * address in step the same way ({@link syncFolderAddress}); only how an address names a folder differs
 * ({@link FolderAddress}). Nothing here touches the DOM when imported, so the tests run it in Node.
 */

/** The part of the page's store {@link syncFolderAddress} keeps in step (`@openartifactsai/library-page`'s). */
export interface FolderStore {
  getState(): { folder: string | null; settings: string | null; folders: readonly { id: string }[]; openFolder(id: string | null): void };
  subscribe(listener: (state: { folder: string | null }, previous: { folder: string | null }) => void): () => void;
}

/** The page's address as far as the folder on screen goes. */
export interface FolderAddress {
  /** The folder the address names (null: the library's top level); undefined: an address that is not the library's, left alone. */
  read(): string | null | undefined;
  /** Adds a history entry at the folder (null: the top level). */
  push(folder: string | null): void;
  /** Changes this entry to the folder (null: the top level). */
  replace(folder: string | null): void;
  /** Calls `changed` when the address moves without the page (Back, Forward, a typed or linked address); returns a stop. */
  listen(changed: () => void): () => void;
}

/**
 * Keeps the folder on screen and the address in step, both ways: an address that names a folder opens that folder's
 * page, and opening a folder (or going back to the top level) adds a history entry, so the browser's Back returns to
 * where the person was. A folder that is gone gives way to where the page went in the same entry. While the settings
 * are on screen, and on an address that is not the library's, nothing is done. Returns a stop.
 */
export function syncFolderAddress(store: FolderStore, address: FolderAddress): () => void {
  let applying = false;
  const toAddress = () => {
    if (applying) return;
    const { folder, settings, folders } = store.getState();
    if (settings !== null) return;
    const shown = address.read();
    if (shown === undefined || shown === folder) return;
    // The folder the address names is gone: this entry shows where the page went instead.
    if (shown !== null && !folders.some((f) => f.id === shown)) address.replace(folder);
    else address.push(folder);
  };
  const fromAddress = () => {
    const asked = address.read();
    if (asked === undefined || asked === store.getState().folder) return;
    applying = true;
    try {
      store.getState().openFolder(asked);
    } finally {
      applying = false;
    }
  };
  const unsubscribe = store.subscribe((state, previous) => {
    if (state.folder !== previous.folder) toAddress();
  });
  const unlisten = address.listen(fromAddress);
  fromAddress();
  return () => {
    unsubscribe();
    unlisten();
  };
}

const FOLDER_PATH = /^\/f\/([^/?#]+)\/?$/;

/** The folder a site's path names (`/f/<id>`), null for the home page (`/`), undefined for any other path. */
export function folderOfPath(pathname: string): string | null | undefined {
  if (pathname === '/' || pathname === '') return null;
  const match = FOLDER_PATH.exec(pathname);
  if (!match) return undefined;
  try {
    return decodeURIComponent(match[1]!) || undefined;
  } catch {
    return undefined;
  }
}

/** A site's path for a folder's page (`/f/<id>`), or the home page (`/`) for the top level. */
export const pathOfFolder = (id: string | null): string => (id === null ? '/' : `/f/${encodeURIComponent(id)}`);

/**
 * A site's address as {@link FolderAddress}: the path (`/` and `/f/<id>`), with entries in `history`. A new entry drops
 * the hash (a home page tab's, `#trash`) and keeps nothing else of the address before it.
 */
export function pathFolderAddress(win: Pick<Window, 'location' | 'history' | 'addEventListener' | 'removeEventListener'>): FolderAddress {
  return {
    read: () => folderOfPath(win.location.pathname),
    push: (folder) => win.history.pushState(null, '', pathOfFolder(folder)),
    replace: (folder) => win.history.replaceState(win.history.state, '', pathOfFolder(folder)),
    listen: (changed) => {
      win.addEventListener('popstate', changed);
      return () => win.removeEventListener('popstate', changed);
    },
  };
}
