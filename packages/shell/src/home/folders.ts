/**
 * Library folders on a cloud host (this fork, FORK.md): the person's own flat folders, as the site library filters
 * by them. Pure functions of the artifacts, the folders and what the person picked. No DOM.
 */

import type { ArtifactView, LibraryFolder } from '@open-artifact/protocol';

/** The filter value of the artifacts in no folder. `null` is all of them; any other string is a folder's id. */
export const UNFILED = '';

/** One choice of the folder filter: a folder (its id) or {@link UNFILED}, with how many artifacts it holds. */
export interface FolderChoice {
  folder: string;
  /** The folder's name; empty for {@link UNFILED}. */
  label: string;
  count: number;
}

/** Folders in name order (the order the host lists them and the menus show them). */
export function byName(folders: readonly LibraryFolder[], locale?: string): LibraryFolder[] {
  return [...folders].sort((a, b) => a.name.localeCompare(b.name, locale) || a.id.localeCompare(b.id));
}

/**
 * The folder an artifact is in ({@link UNFILED} for none). With `known` (the folders' ids), a folder not among them
 * (deleted since the list was read) is none too.
 */
export function folderOf(artifact: Pick<ArtifactView, 'folder'>, known?: ReadonlySet<string>): string {
  const id = artifact.folder?.id ?? UNFILED;
  return known && !known.has(id) ? UNFILED : id;
}

/**
 * The folder filter's choices: each folder in name order (empty ones too, so a new folder shows), then the
 * artifacts in none when there are any. A folder an artifact names that the list of folders lacks (deleted
 * meanwhile) counts as none.
 */
export function folderChoices(list: readonly Pick<ArtifactView, 'folder'>[], folders: readonly LibraryFolder[], locale?: string): FolderChoice[] {
  const known = new Set(folders.map((f) => f.id));
  const counts = new Map<string, number>();
  for (const artifact of list) {
    const id = folderOf(artifact, known);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const choices = byName(folders, locale).map((f) => ({ folder: f.id, label: f.name, count: counts.get(f.id) ?? 0 }));
  const none = counts.get(UNFILED);
  return none ? [...choices, { folder: UNFILED, label: '', count: none }] : choices;
}

/** The folder the list shows: the one picked while it is still a choice; otherwise all (`null`). */
export function shownFolder(choices: readonly FolderChoice[], picked: string | null): string | null {
  return picked !== null && choices.some((c) => c.folder === picked) ? picked : null;
}

/** The artifacts in one of `folders` ({@link UNFILED}: those in none of them); all of them for `null`. */
export function inFolder<T extends Pick<ArtifactView, 'folder'>>(list: readonly T[], folders: readonly LibraryFolder[], folder: string | null): T[] {
  if (folder === null) return [...list];
  const known = new Set(folders.map((f) => f.id));
  return list.filter((a) => folderOf(a, known) === folder);
}
