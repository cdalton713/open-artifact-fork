/** What the site library's folder controls do (this fork, FORK.md): folder API calls, results in the store, failures as toasts. */

import type { ArtifactView, LibraryFolder } from '@open-artifact/protocol';
import { toast } from '@open-artifact/ui';
import { api, errorText } from '../lib/api.ts';
import { t } from '../lib/i18n.ts';
import { byName } from './folders.ts';
import { replaceArtifact } from './model.ts';
import { useHome } from './store.ts';

const notify = (title: string): void => {
  toast.add({ title });
};

/** Loads the person's folders; a host that keeps none leaves them `null` (no folder controls). */
export async function loadFolders(): Promise<void> {
  try {
    useHome.getState().setFolders(await api.folders());
  } catch {
    useHome.getState().setFolders(null);
  }
}

/** Puts an artifact in a folder, or in none with `null`. */
export async function moveToFolder(artifact: ArtifactView, folder: string | null): Promise<void> {
  if ((artifact.folder?.id ?? null) === folder) return;
  try {
    const next = await api.update({ id: artifact.id, folder });
    const list = useHome.getState().artifacts;
    if (list) useHome.getState().setArtifacts(replaceArtifact(list, next));
  } catch (error) {
    notify(t('couldNotMoveToFolder', { error: errorText(error) }));
  }
}

/** Makes a folder (and moves `artifact` into it): the failure to show in the dialog, or null. */
export async function createFolder(name: string, artifact?: ArtifactView): Promise<string | null> {
  try {
    const folder = await api.createFolder(name.trim());
    const folders = useHome.getState().folders ?? [];
    useHome.getState().setFolders(byName([...folders, folder]));
    if (artifact) await moveToFolder(artifact, folder.id);
    return null;
  } catch (error) {
    return t('couldNotSaveFolder', { error: errorText(error) });
  }
}

/** Renames a folder, and the cards that name it: the failure to show in the dialog, or null. */
export async function renameFolder(folder: LibraryFolder, name: string): Promise<string | null> {
  if (name.trim() === folder.name) return null;
  try {
    const next = await api.renameFolder(folder.id, name.trim());
    const state = useHome.getState();
    state.setFolders(byName((state.folders ?? []).map((f) => (f.id === next.id ? next : f))));
    if (state.artifacts) state.setArtifacts(state.artifacts.map((a) => (a.folder?.id === next.id ? { ...a, folder: { id: next.id, name: next.name } } : a)));
    return null;
  } catch (error) {
    return t('couldNotSaveFolder', { error: errorText(error) });
  }
}

/** Deletes a folder; its artifacts stay, in no folder. */
export async function deleteFolder(folder: LibraryFolder): Promise<void> {
  try {
    await api.deleteFolder(folder.id);
    const state = useHome.getState();
    state.setFolders((state.folders ?? []).filter((f) => f.id !== folder.id));
    if (state.folder === folder.id) state.setFolder(null);
    // Its artifacts are in none now: no need to read the list again.
    if (state.artifacts) state.setArtifacts(state.artifacts.map((a) => (a.folder?.id === folder.id ? { ...a, folder: null } : a)));
  } catch (error) {
    notify(t('couldNotDeleteFolder', { error: errorText(error) }));
  }
}
