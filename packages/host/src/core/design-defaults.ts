/**
 * Default design systems on the site (the protocol's `design-systems.ts`): the one a library folder names (inherited
 * by the folders in it), each person's own, and the site's, asked in that order.
 *
 * Nothing here is kept besides what people named (`folders.design_system`, `default_design_systems`, the site value
 * `design.default`): whether a named system still applies is worked out each time it is read. A folder's applies while
 * it is a design system outside the trash, filed in the folder that names it or a folder above that one, and one the
 * person asking can open; a person's while it is a design system they can open; the site's while everyone on the site
 * can open it ({@link openToEveryone}).
 */

import { DESIGN_SYSTEM_TYPE, inheritedDesignSystem, type DesignSystemDefault, type FolderDesignSystem, type FolderView } from '@openartifactsai/protocol';
import type { Catalog } from './catalog/catalog.ts';
import type { FolderRow } from './catalog/folders.ts';
import type { ArtifactRow, HostConfig } from './types.ts';

/** Whether someone may open an artifact (by its id): the caller's own check, with the person's role. */
export type CanOpen = (artifactId: string) => Promise<boolean>;

/** The default design system that applies, and where it comes from (a folder's names the folder that set it). */
export interface DesignDefaultPick {
  row: ArtifactRow;
  level: DesignSystemDefault;
  from?: string;
}

/** A design system outside the trash. */
export function isDesignSystem(row: Pick<ArtifactRow, 'type' | 'trashedAt'> | undefined | null): row is ArtifactRow {
  return !!row && row.trashedAt === null && row.type === DESIGN_SYSTEM_TYPE;
}

/**
 * Everyone on the site can open it, so it may be the site's default: anyone may view it (general access `public`), on
 * a site that lets artifacts be public.
 */
export function openToEveryone(row: Pick<ArtifactRow, 'generalAccess' | 'trashedAt'>, config: Pick<HostConfig, 'publicAccess'>): boolean {
  return row.trashedAt === null && row.generalAccess === 'public' && config.publicAccess;
}

/**
 * The design system a folder's chain names that applies, and the folder that named it: `chain` holds the folder and
 * (as far as the caller loaded them) the folders above it. The systems are read once, and `canOpen` asked once each.
 */
export async function folderDesignSystem(catalog: Catalog, chain: readonly FolderRow[], folderId: string, canOpen: CanOpen): Promise<{ row: ArtifactRow; from: string } | null> {
  const picks = await folderDesignSystems(catalog, chain, [folderId], canOpen);
  return picks.get(folderId) ?? null;
}

/**
 * {@link folderDesignSystem} for many folders of the same loaded tree at once (a list of folders): by folder id, the
 * ones where a system applies.
 */
export async function folderDesignSystems(catalog: Catalog, folders: readonly FolderRow[], ids: readonly string[], canOpen: CanOpen): Promise<Map<string, { row: ArtifactRow; from: string }>> {
  const byId = new Map<string, FolderRow>();
  for (const folder of folders) if (!byId.has(folder.id)) byId.set(folder.id, folder);
  const named = [...new Set([...byId.values()].map((folder) => folder.designSystem).filter((id): id is string => !!id))];
  const out = new Map<string, { row: ArtifactRow; from: string }>();
  if (named.length === 0) return out;
  const rows = await catalog.getArtifactsFiled(named);
  const open = new Map<string, boolean>();
  for (const id of named) {
    const row = rows.get(id);
    open.set(id, isDesignSystem(row) && !!row.folderId && (await canOpen(id)));
  }
  for (const id of ids) {
    const pick = inheritedDesignSystem(byId, id, (system, chain) => {
      const row = rows.get(system);
      return !!row && open.get(system) === true && chain.includes(row.folderId!);
    });
    if (pick) out.set(id, { row: rows.get(pick.system)!, from: pick.from });
  }
  return out;
}

/** {@link FolderView.designSystem} of each view whose folder has one that applies (the views are changed in place). */
export async function withFolderDesignSystems<T extends FolderView>(catalog: Catalog, folders: readonly FolderRow[], views: T[], canOpen: CanOpen): Promise<T[]> {
  const picks = await folderDesignSystems(catalog, folders, views.map((view) => view.id), canOpen);
  for (const view of views) {
    const pick = picks.get(view.id);
    if (pick) view.designSystem = { id: pick.row.id, title: pick.row.title, from: pick.from } satisfies FolderDesignSystem;
  }
  return views;
}

/** A person's own default design system, while it applies (a design system they can open). */
export async function personalDesignSystem(catalog: Catalog, userId: string, canOpen: CanOpen): Promise<ArtifactRow | null> {
  const id = await catalog.personalDesignSystem(userId);
  if (!id) return null;
  const row = await catalog.getArtifact(id);
  return isDesignSystem(row) && (await canOpen(id)) ? row : null;
}

/** The site's default design system, while it applies (a design system everyone on the site can open). */
export async function siteDesignSystem(catalog: Catalog, config: Pick<HostConfig, 'publicAccess'>): Promise<ArtifactRow | null> {
  const id = await catalog.siteDesignSystem();
  if (!id) return null;
  const row = await catalog.getArtifact(id);
  return isDesignSystem(row) && openToEveryone(row, config) ? row : null;
}

/**
 * The default design system for a new artifact that goes into `folderId` (`null`: none, or the top level): the
 * folder's (when the person has a role on it: `inFolder`), else the person's own, else the site's. `null`: none.
 */
export async function designDefaultFor(
  input: { catalog: Catalog; config: Pick<HostConfig, 'publicAccess'> },
  who: { userId: string; folderId: string | null; inFolder: boolean; canOpen: CanOpen },
): Promise<DesignDefaultPick | null> {
  if (who.folderId && who.inFolder) {
    const chain = await input.catalog.folderChain(who.folderId);
    const folder = await folderDesignSystem(input.catalog, chain, who.folderId, who.canOpen);
    if (folder) return { row: folder.row, level: 'folder', from: folder.from };
  }
  const mine = await personalDesignSystem(input.catalog, who.userId, who.canOpen);
  if (mine) return { row: mine, level: 'you' };
  const site = await siteDesignSystem(input.catalog, input.config);
  return site ? { row: site, level: 'site' } : null;
}

/**
 * Whether a folder may name this design system: one outside the trash filed in the folder or a folder above it
 * (`chain`, the folder's chain from {@link Catalog.folderChain}).
 */
export async function folderMayName(catalog: Catalog, chain: readonly FolderRow[], artifactId: string): Promise<ArtifactRow | null> {
  const row = (await catalog.getArtifactsFiled([artifactId])).get(artifactId);
  if (!isDesignSystem(row) || !row.folderId) return null;
  return chain.some((folder) => folder.id === row.folderId) ? row : null;
}
