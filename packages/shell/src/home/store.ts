/** The home page's store: the library, the types, the host and the open dialogs. */

import { create } from 'zustand';
import type { ArtifactView, LibraryFolder, TypeView, TypesResponse, TypesSitesResponse } from '@open-artifact/protocol';
import type { HomeHost } from './host.ts';
import { NO_LIST_FILTERS, type ListFilters } from './model.ts';
import type { TrashedView } from './trash.ts';
import type { UploadEvent, UploadState } from './upload.ts';
import { uploadStep } from './upload.ts';

/** The home page's tabs. */
export type HomeTab = 'artifacts' | 'types' | 'settings';

/** The cloud home page's tabs. */
export type CloudTab = 'artifacts' | 'types' | 'trash' | 'models';

/**
 * The tab the cloud home page opens on: the Trash for `/#trash` (where a trashed artifact's address sends its owner),
 * the site's types for `/#types` (where a type's page links back to).
 */
export function initialCloudTab(hash: string = typeof location === 'undefined' ? '' : location.hash): CloudTab {
  return hash === '#trash' ? 'trash' : hash === '#types' ? 'types' : hash === '#models' ? 'models' : 'artifacts';
}

/** State of the home page. */
export interface HomeState {
  tab: HomeTab;
  /** Every artifact; `null` until loaded. */
  artifacts: ArtifactView[] | null;
  /** The project whose artifacts the list shows (its folder; `''` for the artifacts of none); `null`: all. */
  project: string | null;
  /** A site's library: the search box's text and the filter menu's picks. Kept on this page only. */
  listFilters: ListFilters;
  /** The types and their roots; `null` until loaded. */
  types: TypesResponse | null;
  /** The last load failure. */
  error: string | null;
  /** The embedding host, once it said hello. */
  host: HomeHost | null;
  /** The type the create dialog makes, while it is open. */
  creating: TypeView | null;
  /** The "New type" dialog is open. */
  makingType: boolean;
  /**
   * The "Install type" dialog, while it is open: `update` names the installed type it updates; `url` is a site type's
   * page it reads at once (`auto`) or fills in for the person (`as`: the id to install it under).
   */
  installing: { update?: string; url?: string; as?: string; auto?: boolean } | null;
  /** The types on the connected sites (`types.sites`), read when the Types tab opens; `null` while the first read runs. */
  sites: TypesSitesResponse | null;
  /** The remote whose types are being read again (its Retry), or `*` for all of them. */
  sitesLoading: string | null;
  /** The read of the sites' types failed as a whole (the daemon did not answer), before any site was listed. */
  sitesError: string | null;
  /** The artifact the rename dialog renames, while it is open. */
  renaming: ArtifactView | null;
  /**
   * The artifact just deleted, while its undo shows (`trash`: on a cloud host, moved to the trash; `webShared`: its
   * web link stays live).
   */
  undo: { id: string; title: string; trash?: boolean; webShared?: boolean } | null;
  /** The cloud home page's tab. */
  cloudTab: CloudTab;
  /** The cloud home page's trash; `null` until loaded. */
  trash: TrashedView[] | null;
  /** The host said it cannot delete for good (501): "Delete forever" is not offered any more. */
  purgeUnsupported: boolean;
  /** The trashed artifact the "Delete forever" confirmation is about, while it is open. */
  purging: { id: string; title: string } | null;
  /** The upload of a zip (cloud home page). */
  upload: UploadState;
  /** A cloud host (this fork): the site's library folders; `null` until loaded, or where the host keeps none. */
  folders: LibraryFolder[] | null;
  /** The folder whose artifacts the list shows (its id; `''` for those in none); `null`: all. */
  folder: string | null;
  /** The folder dialog, while it is open: making one (and moving `artifact` into it), or renaming `folder`. */
  folderDialog: { folder?: LibraryFolder; artifact?: ArtifactView } | null;
  /** The folder the delete confirmation is about, while it is open. */
  deletingFolder: LibraryFolder | null;
}

/** Changes to the home page's state. */
export interface HomeActions {
  setTab(tab: HomeTab): void;
  setArtifacts(artifacts: ArtifactView[]): void;
  setProject(project: string | null): void;
  setListFilters(filters: ListFilters): void;
  setTypes(types: TypesResponse): void;
  setError(error: string | null): void;
  setHost(host: HomeHost | null): void;
  setCreating(type: TypeView | null): void;
  setMakingType(open: boolean): void;
  setInstalling(installing: HomeState['installing']): void;
  setSites(sites: TypesSitesResponse | null, loading?: string | null, error?: string | null): void;
  setSitesLoading(loading: string | null): void;
  setRenaming(artifact: ArtifactView | null): void;
  setUndo(undo: HomeState['undo']): void;
  setCloudTab(tab: CloudTab): void;
  setTrash(trash: TrashedView[] | null): void;
  setPurgeUnsupported(): void;
  setPurging(purging: HomeState['purging']): void;
  uploadEvent(event: UploadEvent): void;
  setFolders(folders: LibraryFolder[] | null): void;
  setFolder(folder: string | null): void;
  setFolderDialog(dialog: HomeState['folderDialog']): void;
  setDeletingFolder(folder: LibraryFolder | null): void;
}

const TAB_KEY = 'open-artifact.tab';

/** The tab an address asks for: `/#models` and `/#settings` (where the Shell's AI models panel links) open Settings. */
export function tabOfHash(hash: string): HomeTab | null {
  return hash === '#models' || hash === '#settings' ? 'settings' : null;
}

function savedTab(): HomeTab {
  const asked = typeof location === 'undefined' ? null : tabOfHash(location.hash);
  if (asked) return asked;
  try {
    const saved = localStorage.getItem(TAB_KEY);
    return saved === 'types' || saved === 'settings' ? saved : 'artifacts';
  } catch {
    return 'artifacts';
  }
}

/** The home page's store. */
export const useHome = create<HomeState & HomeActions>()((set) => ({
  tab: savedTab(),
  artifacts: null,
  project: null,
  listFilters: NO_LIST_FILTERS,
  types: null,
  error: null,
  host: null,
  creating: null,
  makingType: false,
  installing: null,
  sites: null,
  sitesLoading: null,
  sitesError: null,
  renaming: null,
  undo: null,
  cloudTab: initialCloudTab(),
  trash: null,
  purgeUnsupported: false,
  purging: null,
  upload: { kind: 'idle' },
  folders: null,
  folder: null,
  folderDialog: null,
  deletingFolder: null,

  setTab: (tab) => {
    try {
      localStorage.setItem(TAB_KEY, tab);
    } catch {
      // Not remembered; fine.
    }
    set({ tab });
  },
  setArtifacts: (artifacts) => set({ artifacts }),
  setProject: (project) => set({ project }),
  setListFilters: (listFilters) => set({ listFilters }),
  setTypes: (types) => set({ types }),
  setError: (error) => set({ error }),
  setHost: (host) => set({ host }),
  setCreating: (creating) => set({ creating }),
  setMakingType: (makingType) => set({ makingType }),
  setInstalling: (installing) => set({ installing }),
  setSites: (sites, loading = null, error = null) => set({ sites, sitesLoading: loading, sitesError: error }),
  setSitesLoading: (sitesLoading) => set({ sitesLoading }),
  setRenaming: (renaming) => set({ renaming }),
  setUndo: (undo) => set({ undo }),
  setCloudTab: (cloudTab) => set({ cloudTab }),
  setTrash: (trash) => set({ trash }),
  setPurgeUnsupported: () => set({ purgeUnsupported: true }),
  setPurging: (purging) => set({ purging }),
  uploadEvent: (event) => set((state) => ({ upload: uploadStep(state.upload, event) })),
  setFolders: (folders) => set({ folders }),
  setFolder: (folder) => set({ folder }),
  setFolderDialog: (folderDialog) => set({ folderDialog }),
  setDeletingFolder: (deletingFolder) => set({ deletingFolder }),
}));
